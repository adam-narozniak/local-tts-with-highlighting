import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
import extensionPaths from "./extension-paths.js";
import { installOpeningFrameProbe } from "./highlight-opening.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const defaultPaste = path.join(root, "evals/fixtures/lantern-trail-escaped.md");
const defaultReference = path.join(root, "evals/fixtures/lantern-trail.expected.json");
const { values } = parseArgs({
  options: {
    input: { type: "string" },
    "long-opening": { type: "boolean" },
    paste: { type: "string" },
    extension: { type: "string" },
    device: { type: "string", default: "cpu" },
    rate: { type: "string", default: "1" },
    "lag-ms": { type: "string" },
    "save-audio": { type: "boolean" },
    speech: { type: "boolean" },
    setup: { type: "boolean" },
    expected: { type: "string" },
    output: { type: "string" },
    chrome: { type: "string" },
    profile: { type: "string", default: path.join(root, "output/playwright/highlights/profile") }
  }
});
const rate = Number(values.rate),
  lagMs = values["lag-ms"] === undefined ? undefined : Number(values["lag-ms"]);
if (
  !["cpu", "gpu"].includes(values.device) ||
  !Number.isFinite(rate) ||
  rate < 0.05 ||
  rate > 9 ||
  (lagMs !== undefined && (!Number.isInteger(lagMs) || lagMs < -250 || lagMs > 500))
) {
  throw new Error("Expected cpu or gpu, a rate between 0.05 and 9, and a highlight offset between -250 and 500 ms.");
}
const longOpening = Boolean(values["long-opening"]);
const pasteMethod = values.paste || (longOpening ? "in-page" : "native");
if (!["native", "in-page"].includes(pasteMethod)) throw new Error("--paste accepts native or in-page.");
const input = values.input || defaultPaste;
const fixture = path.parse(input);
const isDefaultPaste = path.resolve(input) === defaultPaste;
const referenceFile = values.expected || (isDefaultPaste ? defaultReference : path.join(fixture.dir, fixture.name + ".expected.json"));
let expected;
try {
  expected = JSON.parse(await fs.readFile(referenceFile, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT" || longOpening || isDefaultPaste || values.expected || values.speech) throw error;
}
if (longOpening && !expected?.opening) throw new Error("The long opening replay requires an opening reference.");
if (values.speech && (longOpening || !expected?.sentences?.length))
  throw new Error("--speech transcribes a complete document and requires its full sentence reference.");
const inputText = await fs.readFile(input, "utf8");
// Repeat the original fixture to exercise a book-sized document layout.
const repetitions = longOpening && !values.input ? 50 : 1;
const source = repetitions === 1 ? inputText : Array(repetitions).fill(inputText.trimEnd()).join("\n\n");
const saveAudio = Boolean(values["save-audio"] || values.speech);
const base = path.join(root, "output/playwright/highlights");
const output = path.resolve(values.output || path.join(base, new Date().toISOString().replaceAll(":", "-")));
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.mkdir(output); // Each run owns its artifacts, including any audio.
const ext = path.resolve(values.extension || extensionPaths.developmentDir);
const browser = await chromium.launchPersistentContext(values.profile, {
  executablePath: values.chrome || process.env.CHROME_BIN || chromium.executablePath(),
  headless: true,
  ignoreDefaultArgs: ["--disable-extensions"],
  args: [
    "--mute-audio",
    ...(longOpening ? ["--force-renderer-accessibility"] : []),
    "--enable-extensions",
    "--enable-unsafe-extension-debugging",
    "--autoplay-policy=no-user-gesture-required",
    "--enable-unsafe-webgpu",
    ...(values.device === "gpu" && process.platform === "darwin" ? ["--use-angle=metal"] : [])
  ]
});
const benchmark = {
  fixture: path.basename(input),
  repetitions,
  playbackScope: longOpening ? "opening" : "document",
  openingReference: expected?.opening && {opening: expected.opening, sentences: expected.sentences.slice(0, expected.opening.sentenceCount)},
  forcedAccessibility: longOpening,
  inputMethod: pasteMethod === "native" ? "system clipboard" : "in-page plain-text paste",
  sha256: createHash("sha256").update(source).digest("hex"),
  browser: browser.browser()?.version(),
  requestedDevice: values.device,
  rate,
  lagMs,
  runError: null
};
let reader, recording, documentWords;
try {
  // A persistent profile retains its model and can also retain an older
  // compiled background worker. Explicitly install the build being measured.
  const session = await browser.browser().newBrowserCDPSession();
  const {id} = await session.send("Extensions.loadUnpacked", {path: ext});
  await session.detach();
  const extensionUrl = `chrome-extension://${id}/`;
  const settings = await browser.newPage();
  await settings.goto(new URL("options.html", extensionUrl).href);
  const send = (message) =>
    settings.evaluate(async (m) => {
      const response = await chrome.runtime.sendMessage(m);
      if (!response?.ok) throw new Error(response?.error || m.type);
      return response;
    }, message);
  const { options } = await send({ type: "getOptions" });
  const saved = await send({
    type: "saveOptions",
    options: {
      ...options,
      developerMode: true,
      preemptiveGeneration: true,
      autoFollow: true,
      useGpu: values.device === "gpu",
      speed: rate,
      wordHighlightLagMs: lagMs,
      language: "en-US",
      voiceId: "af_heart"
    }
  });
  benchmark.lagMs = lagMs ?? await settings.evaluate(() => globalThis.LocalTtsConfig.DEFAULT_OPTIONS.wordHighlightLagMs);
  if (saved.options.wordHighlightLagMs !== benchmark.lagMs)
    throw new Error(`Expected a ${benchmark.lagMs} ms highlight delay, but the background worker returned ${saved.options.wordHighlightLagMs} ms.`);
  const { state } = await send({ type: "voiceStatus" });
  if (state.phase === "missing" || (state.phase === "error" && values.setup)) {
    if (!values.setup) throw new Error("Run with --setup once to download the benchmark profile's model.");
    await send({ type: "voiceDownload" });
  }
  if (state.phase === "downloaded") await send({ type: "warm" });
  const deadline = Date.now() + 300000;
  for (;;) {
    const {state} = await send({ type: "voiceStatus" });
    if (state.phase === "ready") break;
    if (state.phase === "error") throw new Error(state.error);
    if (Date.now() >= deadline) throw new Error(`Voice engine stayed in ${state.phase} during benchmark setup.`);
    await wait(500);
  }
  await browser.addInitScript(installPlaybackProbe, saveAudio);
  if (expected?.opening) await browser.addInitScript(installOpeningFrameProbe, expected.opening.sentenceCount);
  const opened = browser.waitForEvent("page");
  await settings.getByRole("link", {name: "Open Paste Reader"}).click();
  reader = await opened;
  if (saveAudio) {
    await fs.mkdir(path.join(output, "audio"));
    await reader.exposeFunction("saveBenchmarkAudio", async (ordinal, url) => {
      const bytes = Buffer.from(url.split(",")[1], "base64");
      (benchmark.audioSha256 ||= [])[ordinal] = createHash("sha256").update(bytes).digest("hex");
      await fs.writeFile(path.join(output, "audio", ordinal + ".wav"), bytes);
    });
  }

  reader.on("pageerror", (error) => {
    (benchmark.pageErrors ||= []).push(error.message);
  });
  await reader.waitForURL(new URL("reader.html", extensionUrl).href);
  await reader.waitForFunction(() => document.querySelector(".local-tts-status")?.textContent === "Ready");
  const inputField = reader.locator("#textInput");
  await inputField.focus();
  if (pasteMethod === "native") {
    await browser.grantPermissions(["clipboard-read", "clipboard-write"]);
    await reader.evaluate(text => navigator.clipboard.writeText(text), source);
    await reader.keyboard.press(process.platform === "darwin" ? "Meta+v" : "Control+v");
  } else {
    await inputField.evaluate((field, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      if (!field.dispatchEvent(new ClipboardEvent("paste", {clipboardData, bubbles: true, cancelable: true}))) return;
      const edit = {inputType: "insertFromPaste", data: text, bubbles: true};
      if (!field.dispatchEvent(new InputEvent("beforeinput", {...edit, cancelable: true}))) return;
      field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
      field.dispatchEvent(new InputEvent("input", edit));
    }, source);
  }
  await reader.waitForFunction(text => document.querySelector("#textInput").value === text, source);
  documentWords = await reader.locator("#reader").evaluate(article => {
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    const words = [];
    let offset = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode, span = node.parentElement.closest(".local-tts-word");
      const end = offset + node.length;
      if (span) words.push({index: Number(span.dataset.wordIndex), text: node.data, start: offset, end,
        sentence: Number(span.parentElement.dataset.sentenceIndex)});
      offset = end;
    }
    return words;
  });
  benchmark.document = {
    words: documentWords.length,
    sentences: await reader.locator("#reader .local-tts-sentence").count(),
    wordsSha256: createHash("sha256")
      .update(JSON.stringify(documentWords.map((w) => w.text)))
      .digest("hex"),
    ranges: documentWords.map(w => [w.start, w.end, w.sentence]),
    indexes: documentWords.map((w) => w.index),
    sentenceByWord: documentWords.map((w) => w.sentence)
  };
  if (expected) {
    if (expected.sentences) {
      const sentences = longOpening ? expected.sentences.slice(0, expected.opening.sentenceCount) : expected.sentences;
      const checkedWords = longOpening ? documentWords.filter(w => w.sentence < sentences.length) : documentWords;
      const reference = sentences.flatMap((s, sentence) => s.split(" ").map(text => ({text, sentence})));
      benchmark.document.expected = { wordCount: reference.length, sentences: sentences.length };
      const mismatches = [];
      for (let index = 0; index < Math.max(reference.length, checkedWords.length); index++) {
        const word = checkedWords[index], wanted = reference[index];
        if (wanted?.text !== word?.text || wanted?.sentence !== word?.sentence)
          mismatches.push({index, expected: wanted, actual: word});
      }
      const articleText = await reader.locator("#reader").textContent();
      const rendered = longOpening ? articleText.slice(0, checkedWords.at(-1)?.end) : articleText;
      const excerpts = longOpening ? expected.opening.renderedExcerpts : expected.renderedExcerpts;
      const missingExcerpts = (excerpts || []).filter(s => !rendered.includes(s));
      const unexpectedText = (expected.forbiddenText || []).filter(s => rendered.includes(s));
      if (mismatches.length || missingExcerpts.length || unexpectedText.length)
        benchmark.document.sourceMismatch = {mismatches, missingExcerpts, unexpectedText};
      await fs.writeFile(path.join(output, "reference.json"), JSON.stringify(expected, null, 2));
    } else {
      benchmark.document.expected = { wordCount: expected.wordCount, wordsSha256: expected.wordsSha256 };
      if (expected.wordCount !== documentWords.length || expected.wordsSha256 !== benchmark.document.wordsSha256)
        benchmark.document.sourceMismatch = {actualWords: documentWords.length, expectedWords: expected.wordCount};
    }
  }
  if (!documentWords.length) throw new Error("Input yielded no display words.");
  if (saveAudio)
    await fs.writeFile(path.join(output, "audio/words.json"), JSON.stringify(documentWords));
  console.log(
    "Playing",
    benchmark.fixture,
    "with",
    documentWords.length,
    "display words on",
    values.device,
    "at",
    rate,
    "×"
  );
  await reader.locator('[data-action="pause"]').click();
  await reader.waitForFunction(
    openingClips => {
      const status = document.querySelector(".local-tts-status");
      if (status.closest("[data-state=error]")) throw new Error(status.textContent);
      return status.textContent === "Finished" || (openingClips && window.openingFrames.ended.length >= openingClips);
    },
    longOpening ? expected.opening.sentenceCount : 0,
    { timeout: Math.max(120000, ((longOpening ? benchmark.document.expected.wordCount : documentWords.length) * 2500) / rate), polling: 100 }
  );
  if (longOpening) await reader.locator('[data-action="close"]').click();
  benchmark.document.copyTextMatches = await reader.locator("#reader").evaluate(el => el.innerText === el.textContent);
  if (!benchmark.document.copyTextMatches) (benchmark.document.sourceMismatch ||= {}).lineBreaks = "Rendered copy text differs from the prepared text.";
  await reader.evaluate(() => Promise.all(window.benchmarkWrites));
} catch (error) {
  benchmark.runError = error.message;
  process.exitCode = 1;
  console.error(error.message);
} finally {
  try {
    if (reader && !reader.isClosed()) {
      Object.assign(benchmark, await reader.evaluate(() => ({...window.benchmarkCapture, openingFrames: window.openingFrames})).catch(() => ({})));
      const save = reader.getByRole("button", {name: "Save highlight timeline"});
      if (await save.count() && await save.isEnabled()) {
        const download = reader.waitForEvent("download");
        await save.click();
        const file = await download;
        await file.saveAs(path.join(output, "trace.json"));
        recording = JSON.parse(await fs.readFile(path.join(output, "trace.json"), "utf8"));
      }
    }
  } finally {
    await browser.close();
    await fs.writeFile(path.join(output, "benchmark.json"), JSON.stringify(benchmark));
  }
}
if (!recording) throw new Error("The reader did not produce a highlight recording.");
const { analyzeTimeline, wordTimelineCsv } = await import("./highlight-timeline.mjs");
const report = analyzeTimeline(recording, benchmark);
if (report.opening) await fs.writeFile(path.join(output, "opening.json"), JSON.stringify(report.opening, null, 2));
await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
await fs.writeFile(path.join(output, "words.csv"), wordTimelineCsv(report, documentWords));
console.log(output, JSON.stringify(report.summary, null, 2));
if (!report.passed) process.exitCode = 1;
if (values.speech && recording.completed) {
  const python = path.join(root, ".venv", "bin", "python");
  const result = spawnSync(python, [path.join(root, "scripts/benchmark-highlight-audio.py"), output,
    "--ctc-model", "facebook/wav2vec2-base-960h"], {stdio: "inherit"});
  if (result.error) throw new Error(`Could not start the speech benchmark with ${python}: ${result.error.message}`);
  if (result.status !== 0 && !process.exitCode) process.exitCode = result.status ?? 1;
}

// Independent witness of the write order. Mutation records preserve intermediate
// class values even when multiple word changes occur within a single JS task.
// The audio time of each commit comes from the reader's synchronous journal.
function installPlaybackProbe(saveAudio) {
  const operations = [];
  window.benchmarkCapture = {operations};
  window.benchmarkWrites = [];
  document.addEventListener("click", event => {
    if (event.target.closest?.('[data-action="pause"]')) window.benchmarkCapture.playClickMs ??= performance.now();
  }, true);
  const observer = new MutationObserver(records => {
    const later = new Map(), reversed = [];
    const activeAtMutation = node => later.get(node) ?? node.classList.contains("is-current");
    const collectActive = (nodes, added) => {
      for (const node of Array.from(nodes).reverse()) {
        const words = node.matches?.(".local-tts-word") ? [node] : node.querySelectorAll?.(".local-tts-word") || [];
        for (const word of Array.from(words).reverse())
          if (activeAtMutation(word)) reversed.push([Number(word.dataset.wordIndex), added]);
      }
    };
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i], node = r.target;
      if (r.type === "childList") {
        collectActive(r.addedNodes, true);
        collectActive(r.removedNodes, false);
        continue;
      }
      if (!node.matches(".local-tts-word")) continue;
      const after = activeAtMutation(node);
      const before = (r.oldValue || "").split(/\s+/).includes("is-current");
      if (after !== before) reversed.push([Number(node.dataset.wordIndex), after]);
      later.set(node, before);
    }
    operations.push(...reversed.reverse());
  });
  document.addEventListener("DOMContentLoaded", () => {
    const reader = document.querySelector("#reader");
    if (!reader) return;
    observer.observe(reader, {
      subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true, childList: true
    });
  }, {once: true});
  if (saveAudio) {
    let ordinal = 0;
    const NativeAudio = window.Audio;
    window.Audio = class extends NativeAudio {
      constructor(url) {
        super(url);
        window.benchmarkWrites.push(window.saveBenchmarkAudio(ordinal++, url));
      }
    };
  }
}
