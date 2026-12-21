import fs from "node:fs/promises";
import { scoreOpeningFrames } from "./highlight-opening.mjs";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const round = n => Math.round(n * 1000) / 1000;
function percentile(values, fraction) {
  if (!values.length) return null;
  return round([...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]);
}

// All intervals are half-open in milliseconds on one media element's clock.
// Each playing/resume boundary starts a new epoch, even on the same WAV.
function appendInterval(list, span) {
  const last = list.at(-1);
  if (last && last.endMs === span.startMs && last.epoch === span.epoch && last.word === span.word
    && last.activation === span.activation && last.rate === span.rate && last.lagSettingMs === span.lagSettingMs) {
    last.endMs = span.endMs;
  } else {
    list.push(span);
  }
}

function validatePlan(plan, count, issue) {
  const detail = {run: plan.run, audio: plan.audio, chunk: plan.chunk};
  const withinAudio = (start, end) => Number.isFinite(start) && Number.isFinite(end)
    && start >= 0 && end >= start && end <= plan.durationMs + 1;
  if (!Number.isInteger(plan.startWord) || !Number.isInteger(plan.endWord) || !Number.isInteger(plan.fromWord) ||
    plan.startWord < 0 || plan.endWord > count || plan.fromWord < plan.startWord || plan.fromWord >= plan.endWord ||
    plan.endWord <= plan.startWord || !Number.isFinite(plan.durationMs) || plan.durationMs <= 0) {
    issue("invalidChunk", detail);
    return false;
  }
  if (!Array.isArray(plan.words) || !Array.isArray(plan.generated)) {
    issue("missingTimeline", detail);
    return false;
  }
  if (plan.words.length !== plan.endWord - plan.startWord) issue("incompleteMappedTimeline", detail);
  if (plan.generated.length !== plan.endWord - plan.startWord) issue("incompleteGeneratedTimeline", detail);
  if (plan.labelMismatches?.length) issue("generatedWordMismatch", {...detail, localIndexes: plan.labelMismatches});
  let valid = true;
  for (const [i, entry] of plan.words.entries()) {
    const [word, start, end] = Array.isArray(entry) ? entry : [];
    if (word !== plan.startWord + i || word >= plan.endWord || !withinAudio(start, end) || (i && start < plan.words[i - 1]?.[1])) {
      issue("invalidMappedWord", {...detail, word, start, end});
      valid = false;
    }
  }
  for (const [i, entry] of plan.generated.entries()) {
    const [start, end] = Array.isArray(entry) ? entry : [];
    if (!withinAudio(start, end) || (i && start < plan.generated[i - 1]?.[0])) {
      issue("invalidGeneratedWord", {...detail, i, start, end});
      valid = false;
    }
  }
  return valid;
}

function replayEvents(trace, issue) {
  const clips = new Map(), transitions = [], runs = [], operations = [];
  let word = -1, sentence = -1, activation = null, lagSettingMs = trace.lagMs;
  let previousWord = null, beforePrevious = null, lastAt = -Infinity;
  for (const [i, e] of trace.events.entries()) {
    if (e.seq !== i || !Number.isFinite(e.atMs) || e.atMs < lastAt) issue("eventOrder", {position: i, seq: e.seq});
    lastAt = e.atMs;
    let clip;
    if (e.audio != null) {
      if (!clips.has(e.audio)) clips.set(e.audio, {audio: e.audio, run: e.run, chunk: e.chunk,
        playing: false, epoch: 0, rate: e.rate, at: null, intervals: [], playbackEvents: []});
      clip = clips.get(e.audio);
      if (clip.chunk !== e.chunk || clip.run !== e.run) issue("audioIdentityChanged", {seq: i, audio: e.audio});
      const time = e.mediaMs;
      if (!Number.isFinite(time) || time < 0 || !Number.isFinite(e.rate) || e.rate <= 0)
        issue("invalidMediaClock", {seq: i, audio: e.audio, time, rate: e.rate});
      if (clip.playing && e.action !== "seeking") {
        if (time < clip.at) issue("clockReversed", {seq: i, audio: e.audio, fromMs: clip.at, toMs: time});
        if (time > clip.at) appendInterval(clip.intervals, {
          epoch: clip.epoch, word, sentence, activation, startMs: clip.at, endMs: time, rate: clip.rate, lagSettingMs
        });
      }
      clip.at = time;
      clip.rate = e.rate;
    }
    if (e.event === "run") {
      runs.push({run: e.run, fromWord: e.fromWord});
      // A requested jump starts a different traversal of the document.
      previousWord = beforePrevious = null;
      lagSettingMs = e.lagSettingMs;
    } else if (e.event === "settings") {
      lagSettingMs = e.lagSettingMs;
    } else if (e.event === "timeline" && clip) {
      if (clip.plan) issue("duplicatePlan", {audio: e.audio});
      clip.plan = e;
    } else if (e.event === "media" && clip) {
      clip.playbackEvents.push({action: e.action, atMs: e.atMs, mediaMs: e.mediaMs, rate: e.rate});
      if (e.action === "playing" && !clip.playing) {
        clip.playing = true;
        clip.epoch++;
      } else if (["pause", "ended", "waiting", "seeking", "detach", "error"].includes(e.action)) {
        if (e.action === "seeking" && clip.epoch) previousWord = beforePrevious = null;
        clip.playing = false;
      }
    } else if (e.event === "word") {
      const detail = {seq: i, run: e.run, audio: e.audio, chunk: e.chunk, atMs: e.atMs, mediaMs: e.mediaMs,
        cause: e.cause, from: word, to: e.word};
      if (e.previous !== word) issue("brokenTransitionChain", detail);
      if (e.activeCount !== (e.word === -1 ? 0 : 1) || e.word !== e.requested ||
        !Number.isInteger(e.word) || e.word < -1 || e.word >= trace.document.words)
        issue("wrongAppliedWord", {...detail, requested: e.requested, activeCount: e.activeCount});
      if ((e.word >= 0 ? trace.document.ranges[e.word]?.[2] : -1) !== e.sentence)
        issue("wrongSentence", {...detail, sentence: e.sentence});
      if (clip?.playing && e.word === -1) issue("clearDuringPlayback", detail);
      if (word >= 0 && word !== e.word) operations.push([word, false]);
      if (e.word >= 0 && word !== e.word) operations.push([e.word, true]);
      word = e.word;
      sentence = e.sentence;
      activation = i;
      transitions.push(detail);
      if (word < 0 || previousWord === word) continue;
      if (previousWord !== null && word < previousWord) issue("backward", detail);
      if (beforePrevious === word) issue("bounce", detail);
      if (previousWord !== null && word > previousWord + 1) issue("skip", {...detail, firstSkipped: previousWord + 1, lastSkipped: word - 1});
      beforePrevious = previousWord;
      previousWord = word;
    }
  }
  for (const [i, change] of transitions.entries()) {
    change.wallDwellThroughCaptureMs = round((transitions[i + 1]?.atMs ?? lastAt) - change.atMs);
  }
  return {clips, transitions, runs, operations};
}

function scoreClip(clip, trace, issue, requestedDevice) {
  const {plan, intervals, playbackEvents, audio, run, chunk} = clip;
  const result = {audio, run, chunk, intervals, playbackEvents, words: [], mismatches: [], longestMismatchMs: 0};
  if (!plan || !validatePlan(plan, trace.document.words, issue)) {
    if (!plan) issue("missingPlan", {audio, run, chunk});
    return result;
  }
  if (requestedDevice && plan.device !== (requestedDevice === "gpu" ? "webgpu" : "wasm"))
    issue("unexpectedDevice", {audio, device: plan.device});
  Object.assign(result, {device: plan.device, voice: plan.voice, fromWord: plan.fromWord, durationMs: plan.durationMs,
    generatedTimings: plan.generated.length, mappedTimings: plan.words.length,
    estimated: plan.estimated || plan.estimatedParts > 0, generationMs: plan.generationMs, alignmentMs: plan.alignmentMs,
    mappingMs: plan.mappingMs, requestMs: plan.requestMs});
  for (const [local, [index, mappedStartMs, mappedEndMs]] of plan.words.entries()) {
    const [generatedStartMs = null, generatedEndMs = null] = plan.generated[local] || [];
    const [startChar, endChar, sentence] = Array.isArray(trace.document.ranges[index]) ? trace.document.ranges[index] : [];
    const text = trace.document.displayedWords?.[index];
    result.words.push({index, sentence, startChar, endChar, text, generatedStartMs, generatedEndMs, mappedStartMs, mappedEndMs, expected: [], actual: [],
      dwellMs: 0, expectedDwellMs: 0, correctMs: 0});
  }
  const eligible = result.words.filter(row => row.index >= plan.fromWord);
  let lastMismatchEnd, lastEpoch, streak = 0;
  for (const span of intervals) {
    const actual = result.words[span.word - plan.startWord];
    if (!actual) issue(span.word < 0 ? "blankWhilePlaying" : "wordOutsideChunk", {audio, ...span});
    else {
      actual.actual.push(span);
      actual.dwellMs += (span.endMs - span.startMs) / span.rate;
    }
    // The first requested word is active immediately. Later words take over
    // at their mapped onsets plus the configured delay, including across pauses.
    const lag = span.lagSettingMs * span.rate;
    let low = 0, high = eligible.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (eligible[mid].mappedStartMs + lag <= span.startMs) low = mid;
      else high = mid - 1;
    }
    for (let i = low; i < eligible.length; i++) {
      const expected = eligible[i], next = eligible[i + 1];
      const startMs = i === 0 ? span.startMs : Math.max(span.startMs, expected.mappedStartMs + lag);
      if (startMs >= span.endMs) break;
      const endMs = next ? Math.min(span.endMs, next.mappedStartMs + lag) : span.endMs;
      if (endMs <= startMs) continue;
      const ms = (endMs - startMs) / span.rate;
      expected.expectedDwellMs += ms;
      appendInterval(expected.expected, {epoch: span.epoch, word: expected.index, startMs, endMs, rate: span.rate, lagSettingMs: span.lagSettingMs});
      if (span.word === expected.index) {
        expected.correctMs += ms;
      } else {
        streak = lastEpoch === span.epoch && startMs === lastMismatchEnd ? streak + ms : ms;
        lastMismatchEnd = endMs;
        lastEpoch = span.epoch;
        result.longestMismatchMs = Math.max(streak, result.longestMismatchMs);
        result.mismatches.push({startMs, endMs, expected: expected.index, actual: span.word, activation: span.activation});
      }
    }
  }
  for (const row of result.words) {
    const first = row.actual[0], scheduled = row.expected[0];
    row.onsetErrorMs = first && scheduled && first.epoch === scheduled.epoch && first.rate === scheduled.rate
      ? round((first.startMs - scheduled.startMs) / first.rate) : null;
    row.visits = new Set(row.actual.map(span => span.activation)).size;
    if (row.expectedDwellMs > 0 && !row.dwellMs) issue("neverActive", {audio, word: row.index});
    else if (row.expectedDwellMs > 0 && !row.correctMs) issue("missedWordWindow", {audio, word: row.index});
    for (const key of ["dwellMs", "expectedDwellMs", "correctMs"]) row[key] = round(row[key]);
  }
  if (result.longestMismatchMs > 100) issue("sustainedScheduleError", {audio, ms: round(result.longestMismatchMs)});
  return result;
}

export function analyzeTimeline(trace, benchmark) {
  if (trace?.version !== 3 || trace.surface !== "paste" || !Array.isArray(trace.events) || !Array.isArray(trace.document?.ranges))
    throw new Error("Expected a Paste Reader highlight timeline exported by the current extension (version 3).");
  const issues = [];
  const issue = (kind, details = {}) => issues.push({kind, ...details});
  if (trace.eventCount !== trace.events.length || !trace.eventCount) issue("incompleteJournal");
  const {ranges, words} = trace.document;
  if (!Number.isInteger(words) || words <= 0 || ranges.length !== words || ranges.some((range, i) => {
    if (!Array.isArray(range) || range.length !== 3) return true;
    const [start, end, sentence] = range;
    return !Number.isInteger(start) || !Number.isInteger(end) || end <= start || start < (ranges[i - 1]?.[1] ?? 0)
      || !Number.isInteger(sentence) || sentence < 0 || sentence >= trace.document.sentences;
  })) issue("invalidSourceRanges");
  if (trace.document.displayedWords && (!Array.isArray(trace.document.displayedWords) || trace.document.displayedWords.length !== words ||
    trace.document.displayedWords.some((word, i) => typeof word !== "string" || word.length !== ranges[i]?.[1] - ranges[i]?.[0])))
    issue("invalidDisplayedWords");
  const replay = replayEvents(trace, issue);
  if (trace.completed !== (trace.status === "finished")) issue("inconsistentCompletion");
  if (trace.completed && (trace.events.at(-1)?.event !== "end" || trace.events.at(-1)?.status !== "finished"))
    issue("missingCompletion");
  if (trace.status === "error") issue("playbackError");
  let witness = "not collected";
  if (benchmark) {
    if (benchmark.runError || benchmark.pageErrors?.length) issue("browserError", {error: benchmark.runError, pageErrors: benchmark.pageErrors});
    if (benchmark.sha256 !== trace.sha256 || benchmark.document?.sourceMismatch || benchmark.document?.words !== words ||
        benchmark.document?.indexes?.some((n, i) => n !== i) || benchmark.document?.sentenceByWord?.some((n, i) => n !== ranges[i]?.[2]))
      issue("sourceMismatch", {details: benchmark.document?.sourceMismatch});
    if (benchmark.document?.ranges && JSON.stringify(benchmark.document.ranges) !== JSON.stringify(ranges))
      issue("sourceRangeMismatch");
    if (trace.document.displayedWords && benchmark.document?.wordsSha256 &&
      createHash("sha256").update(JSON.stringify(trace.document.displayedWords)).digest("hex") !== benchmark.document.wordsSha256)
      issue("sourceMismatch", {details: "Exported display words differ from the independent DOM transcription."});
    if (benchmark.audioSha256 && JSON.stringify(benchmark.audioSha256) !== JSON.stringify(trace.audioSha256))
      issue("recordingDigestMismatch");
    if (benchmark.rate !== trace.rate || benchmark.lagMs !== trace.lagMs || benchmark.requestedDevice !== trace.requestedDevice)
      issue("settingsMismatch");
    const observed = benchmark.operations || [];
    const at = replay.operations.findIndex(([w, add], i) => observed[i]?.[0] !== w || observed[i]?.[1] !== add);
    witness = at < 0 && replay.operations.length === observed.length ? "matched" : "mismatch";
    if (witness !== "matched") issue("unrecordedDomMutation", {at: at < 0 ? replay.operations.length : at,
      journalOperations: replay.operations.length, domOperations: observed.length});
  }
  const full = trace.completed && replay.runs.length === 1 && replay.runs[0].fromWord === 0;
  const clips = [...replay.clips.values()].map(c => scoreClip(c, trace, issue, benchmark?.requestedDevice));
  const rows = clips.flatMap(c => c.words);
  const active = new Set(rows.filter(r => r.dwellMs > 0).map(r => r.index));
  const neverActive = ranges.flatMap((_, index) => active.has(index) ? [] : [index]);
  if (full) {
    if (rows.length !== words || rows.some((r, i) => r.index !== i)) issue("incompleteDocumentPlan");
    if (neverActive.length) issue("incompletePlaybackCoverage", {words: neverActive});
    for (const c of clips) if (!c.playbackEvents.some(e => e.action === "ended")) issue("incompletePlayback", {audio: c.audio});
  }
  const scheduledMs = rows.reduce((sum, r) => sum + r.expectedDwellMs, 0);
  const correctMs = rows.reduce((sum, r) => sum + r.correctMs, 0);
  const onsets = clips.flatMap(c => c.words.filter(r => r.index !== c.fromWord && r.onsetErrorMs != null).map(r => r.onsetErrorMs));
  const count = kind => issues.filter(i => i.kind === kind).length;
  const firstPlay = clips[0]?.playbackEvents.find(e => e.action === "playing");
  const recordedChunkCosts = {};
  for (const field of ["requestMs", "generationMs", "alignmentMs", "mappingMs"]) {
    const times = clips.map(c => c[field]).filter(Number.isFinite);
    recordedChunkCosts[field] = {samples: times.length, median: percentile(times, 0.5), p95: percentile(times, 0.95)};
  }
  const frameGaps = trace.events.filter(e => e.event === "frameGap");
  const passed = full && !issues.length;
  const report = {passed, summary: {status: issues.length ? "failed" : full ? "passed" : "partial", scope: "runtime timeline", sourceWords: words,
    sourceReference: benchmark?.document?.expected ? (issues.some(x => ["sourceMismatch","sourceRangeMismatch","invalidSourceRanges","invalidDisplayedWords"].includes(x.kind)) ? "mismatch" : "checked") : "not supplied", chunks: clips.length,
    generatedTimings: clips.reduce((n,c) => n + (c.generatedTimings ?? 0), 0),
    mappedTimings: rows.length, estimatedChunks: clips.filter(c => c.estimated).length,
    frameGaps: trace.frameGapThresholdMs == null ? null : {thresholdMs: trace.frameGapThresholdMs, count: frameGaps.length,
      longestMs: round(frameGaps.reduce((max, e) => Math.max(max, e.atMs - e.fromAtMs), 0))},
    journalEvents: trace.events.length, committedChanges: replay.transitions.length, independentDomWrites: witness,
    wordsActiveWhilePlaying: active.size, skips: count("skip"), backwards: count("backward"), bounces: count("bounce"),
    wrongSentences: count("wrongSentence"), scheduleAgreementPct: scheduledMs ? round(correctMs * 100 / scheduledMs) : null,
    p95AbsoluteOnsetErrorMs: percentile(onsets.map(Math.abs), 0.95),
    briefWordsUnder100ms: rows.filter(r => r.dwellMs > 0 && r.dwellMs < 100).length,
    preparationMs: trace.document.preparationMs ?? null, renderMs: trace.document.renderMs ?? null, recordedChunkCosts,
    clickToAudioMs: benchmark?.playClickMs != null && firstPlay ? round(firstPlay.atMs - benchmark.playClickMs) : null},
    runs: replay.runs, issues, neverActive, transitions: replay.transitions, clips};
  if (benchmark?.openingReference) {
    const opening = scoreOpeningFrames(benchmark.openingReference, trace, report, benchmark.openingFrames);
    if (benchmark.playbackScope === "opening") {
      report.summary.scope = "opening with full document loaded";
      report.neverActive = neverActive.filter(index => index < opening.expectedWords);
      report.passed = issues.length === 0;
    }
    issues.push(...opening.issues);
    report.passed &&= opening.passed;
    report.summary.status = report.passed ? "passed" : "failed";
    report.summary.opening = {expectedWords: opening.expectedWords, wordsWithVisibleFrames: opening.wordsWithVisibleFrames,
      wordsVisibleOnSchedule: opening.wordsVisibleOnSchedule, targets: opening.targets.map(({text, status, matchingFrames}) => ({text, status, matchingFrames}))};
    report.opening = opening;
  }
  return report;
}

export function wordTimelineCsv(report, sourceWords = [], speech) {
  const lines = [["run","audio","chunk","sentence","wordIndex","text","startChar","endChar","generatedStartMs","generatedEndMs",
    "mappedStartMs","mappedEndMs","scheduledStartMs","activeStartMs","activeEndMs","dwellPlayingMs","onsetErrorMs","visits","activationSeq"]];
  const key = r => r.audio + "/" + r.word;
  const scored = new Map(speech?.report.words.map(r => [key(r),r]));
  const consensus = new Map(speech?.report.consensus?.map(r => [key(r),r]));
  if (speech) lines[0].push("recognitionStatus","speechStartMs","speechEndMs","overlapMs",
    "consensusStartMs","consensusEndMs","consensusOverlapMs","consensusOtherWordMs",
    "primaryConfidence","ctcStatus","ctcConfidence","ctcStartMs","ctcEndMs");
  for (const c of report.clips) for (const w of c.words) {
    for (const span of w.actual.length ? w.actual : [null]) {
      lines.push([c.run,c.audio,c.chunk,w.sentence,w.index,sourceWords[w.index]?.text ?? w.text,w.startChar,w.endChar,w.generatedStartMs,w.generatedEndMs,w.mappedStartMs,w.mappedEndMs,
        w.expected[0]?.startMs,span?.startMs,span?.endMs,span ? round((span.endMs - span.startMs) / span.rate) : 0,
        w.onsetErrorMs,w.visits,span?.activation]);
      if (speech) {
        const id = c.audio + "/" + w.index, a = scored.get(id), both = consensus.get(id);
        const primary = speech.labels.words?.[w.index], ctc = speech.labels.ctcWords?.[w.index];
        lines.at(-1).push(primary?.status, a?.referenceStartMs, a?.referenceEndMs, a?.asHeard.targetMs,
          both?.referenceStartMs, both?.referenceEndMs, both?.asHeard.targetMs, both?.asHeard.wrongMs,
          primary?.confidence, ctc?.status, ctc?.confidence, ctc?.referenceMs, ctc?.endMs);
      }
    }
  }
  return lines.map(row => row.map(v => '"' + String(v ?? "").replaceAll('"','""') + '"').join(",")).join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values, positionals: [file, witness]} = parseArgs({allowPositionals: true, options: {csv: {type: "string"}}});
  const read = async name => JSON.parse(await fs.readFile(name, "utf8"));
  const report = analyzeTimeline(await read(file), witness ? await read(witness) : undefined);
  if (values.csv) await fs.writeFile(values.csv, wordTimelineCsv(report));
  console.log(JSON.stringify(report, null, 2));
  if (report.summary.status === "failed") process.exitCode = 1;
}
