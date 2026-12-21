import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { analyzeTimeline, wordTimelineCsv } from "./highlight-timeline.mjs";

const rounded = n => Math.round(n * 1000) / 1000;

// Intersect the independently labeled speech window with every committed
// highlight interval. Silence during pause, buffering and generation contributes
// no media time. Shift by the delay in force in each interval for the second score.
export function overlapWithWord(intervals, word, start, end, adjustLag) {
  let targetMs = 0, wrongMs = 0, coveredMs = 0, coveredUntil = start;
  const assignments = [];
  for (const span of intervals) {
    const lag = adjustLag ? span.lagSettingMs * span.rate : 0;
    const lo = Math.max(start + lag, span.startMs), hi = Math.min(end + lag, span.endMs);
    if (hi <= lo) continue;
    if (span.word === word) targetMs += hi - lo;
    else wrongMs += hi - lo;
    assignments.push({word: span.word, startMs: lo, endMs: hi, lagMs: lag});
  }
  // A rate change can move a lag-adjusted boundary across an earlier one.
  // Compute coverage from the union, separately from time actually attributed.
  const covered = assignments.map(a => [a.startMs - a.lagMs, a.endMs - a.lagMs]).sort((a,b) => a[0] - b[0]);
  for (const [lo, hi] of covered) {
    coveredMs += Math.max(0, hi - Math.max(lo, coveredUntil));
    coveredUntil = Math.max(coveredUntil, hi);
  }
  const uncoveredMs = rounded(Math.max(0, end - start - coveredMs));
  const status = uncoveredMs > 0.001 ? "partialPlayback" : !targetMs ? "noOverlap" : wrongMs ? "mixed" : "aligned";
  return {status, targetMs: rounded(targetMs), wrongMs: rounded(wrongMs), uncoveredMs, assignments};
}

function summarize(rows) {
  const result = {words: rows.length};
  for (const key of ["asHeard", "withConfiguredLag"]) {
    const total = rows.reduce((n, r) => n + r[key].targetMs + r[key].wrongMs, 0);
    const targetMs = rows.reduce((n, r) => n + r[key].targetMs, 0);
    result[key] = {durationAgreementPct: total ? rounded(100 * targetMs / total) : null};
    for (const status of ["aligned", "mixed", "noOverlap", "partialPlayback"])
      result[key][status] = rows.filter(r => r[key].status === status).length;
  }
  return result;
}

export async function scoreListeningLabels(run, labels, {csvPath} = {}) {
  const read = async name => JSON.parse(await fs.readFile(path.join(run, name), "utf8"));
  const trace = await read("trace.json"), benchmark = await read("benchmark.json");
  const report = analyzeTimeline(trace, benchmark);
  if (!trace.completed || report.summary.sourceReference !== "checked")
    throw new Error("Listening labels require completed playback and a matching source reference.");
  const invalidCapture = report.issues.find(i => ["eventOrder", "incompleteJournal", "brokenTransitionChain",
    "unrecordedDomMutation", "invalidMediaClock", "clockReversed", "audioIdentityChanged", "recordingDigestMismatch",
    "inconsistentCompletion", "missingCompletion"].includes(i.kind));
  if (invalidCapture) throw new Error(`Unreliable highlight recording: ${invalidCapture.kind}.`);
  if (labels.sourceSha256 !== trace.sha256 || !Array.isArray(labels.intervals) || (!labels.model && !labels.intervals.length))
    throw new Error("Labels must identify this pasted source and contain speech intervals.");
  const words = (await read("reference.json")).sentences.flatMap(s => s.split(" "));
  const wordsHash = createHash("sha256").update(JSON.stringify(words)).digest("hex");
  if (words.length !== trace.document.words || wordsHash !== benchmark.document.wordsSha256)
    throw new Error("The source transcription differs from the display words captured during playback.");
  const checkedAudio = new Map();
  async function score(rows) {
    const results = [];
    for (const row of rows) {
      const {word, text, chunk, wavSha256, startMs, endMs} = row;
      const clip = report.clips.find(c => c.audio === (row.audio ?? chunk) && c.chunk === chunk);
      const scheduled = clip?.words.find(w => w.index === word);
      if (!scheduled || !Number.isInteger(word) || !text || words[word] !== text)
        throw new Error("The labeled recording or reference word is invalid.");
      if (!checkedAudio.has(clip.audio)) {
        const bytes = await fs.readFile(path.join(run, "audio", clip.audio + ".wav"));
        checkedAudio.set(clip.audio, createHash("sha256").update(bytes).digest("hex"));
      }
      if (trace.audioSha256 && trace.audioSha256[clip.audio] !== wavSha256) throw new Error("WAV digest differs from the reader journal.");
      if (checkedAudio.get(clip.audio) !== wavSha256) throw new Error("The labeled WAV differs from playback.");
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs || endMs > clip.durationMs + 1)
        throw new Error("The speech interval must be inside the labeled WAV.");
      const first = scheduled?.actual[0];
      results.push({word, text, audio: clip.audio, chunk, referenceStartMs: startMs, referenceEndMs: endMs,
        generatedStartMs: scheduled?.generatedStartMs ?? null, generatedEndMs: scheduled?.generatedEndMs ?? null,
        mappedStartMs: scheduled?.mappedStartMs ?? null, mappedEndMs: scheduled?.mappedEndMs ?? null,
        firstActiveMs: first?.startMs ?? null, actualIntervals: scheduled?.actual.map(s => [s.startMs, s.endMs]) ?? [],
        generatedMinusReferenceMs: scheduled?.generatedStartMs != null ? rounded(scheduled.generatedStartMs - startMs) : null,
        firstActiveMinusReferenceMs: first ? rounded(first.startMs - startMs) : null,
        asHeard: overlapWithWord(clip.intervals, word, startMs, endMs, false),
        withConfiguredLag: overlapWithWord(clip.intervals, word, startMs, endMs, true)});
    }
    return results;
  }
  const rows = await score(labels.intervals);
  const summary = {reference: labels.model || "listening labels", documentWords: words.length, ...summarize(rows)};
  const result = {summary, words: rows};
  if (labels.consensus) {
    result.consensus = await score(labels.consensus);
    summary.consensus = {models: [labels.model, labels.ctcModel], ...summarize(result.consensus)};
  }
  if (labels.words) {
    summary.recognition = {};
    for (const row of labels.words) summary.recognition[row.status] = (summary.recognition[row.status] || 0) + 1;
    summary.extraRecognizedTokens = labels.extra?.length ?? 0;
  }
  const referenceRows = result.consensus ?? rows;
  const partial = referenceRows.filter(r => r.asHeard.status === "partialPlayback").length;
  summary.referenceWordsScored = referenceRows.length - partial;
  const misses = referenceRows.filter(r => r.asHeard.status === "noOverlap");
  result.noSpeechOverlap = misses.map(r => ({audio: r.audio, word: r.word, text: r.text,
    startMs: r.referenceStartMs, endMs: r.referenceEndMs, active: r.asHeard.assignments}));
  if (labels.model) {
    summary.status = !summary.referenceWordsScored ? "unscored" : misses.length || partial ? "review" : "overlap on scored words";
  } else {
    summary.status = rows.some(r => r.asHeard.status !== "aligned") ? "disagreement" : "aligned";
  }
  if (csvPath) {
    await fs.writeFile(csvPath, wordTimelineCsv(report, words.map(text => ({text})), {report: result, labels}));
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [run, file, option, csvPath] = process.argv.slice(2);
  if (option && (option !== "--csv" || !csvPath)) throw new Error("Usage: score-listening-labels.mjs RUN LABELS [--csv PATH]");
  const labels = JSON.parse(await fs.readFile(file, "utf8"));
  const report = await scoreListeningLabels(run, labels, {csvPath});
  console.log(JSON.stringify(report, null, 2));
  if (report.summary.status === "disagreement") process.exitCode = 1;
  if (["review", "unscored"].includes(report.summary.status)) process.exitCode = 2;
}
