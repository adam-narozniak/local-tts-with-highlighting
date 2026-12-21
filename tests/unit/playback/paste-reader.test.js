const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { withDom, freshImport, flushPromises } = require("../../helpers/env");

async function openPasteReader(t, text) {
  require("../../../extension/config.js");
  require("../../../extension/core/reader-core");
  let onChanged;
  const chrome = {
    storage: { onChanged: { addListener(listener) { onChanged = listener; } } },
    runtime: { sendMessage(message, respond) { respond({ ok: true }); } }
  };
  const html = fs.readFileSync(path.join(__dirname, "../../../extension/reader.html"), "utf8");
  const { document, window } = withDom(t, html, { extraGlobals: { chrome } });
  await freshImport(__dirname, "../../../extension/reader.mjs");
  await flushPromises();

  const input = document.querySelector("#textInput");
  input.value = text;
  input.dispatchEvent(new window.Event("input"));
  return {
    document,
    reader: document.querySelector("#reader"),
    change: options => onChanged({ options: { newValue: options } }, "sync")
  };
}

for (const [action, selector] of [["play", '[data-action="pause"]'], ["export", "#exportButton"]]) {
  test(`Paste Reader points to settings on ${action} when the catalog is empty`, async t => {
    const { document } = await openPasteReader(t, "A short passage.");
    const button = document.querySelector(selector);
    button.click();
    await flushPromises();
    assert.match(document.querySelector(".local-tts-status").textContent, /voice model in extension settings/);
    assert.equal(button.disabled, false);
  });
}

test("Paste Reader updates row announcements without losing numeric cells or changing lists", async t => {
  const { reader, change } = await openPasteReader(t,
    "1. Assign tickets\n\n| ID | Owner |\n| --- | --- |\n| 42 | Ada |\n| 73 | |\n2. Review");
  const plain = "Assign tickets.\n\nColumns: ID, Owner.\n42. Ada.\n73. blank.\nReview.";
  assert.equal(reader.textContent, plain);

  change({ announceTableRowNumbers: true });
  assert.equal(reader.textContent, "Assign tickets.\n\nColumns: ID, Owner.\nRow 1. 42. Ada.\nRow 2. 73. blank.\nReview.");
  change({ announceTableRowNumbers: false });
  assert.equal(reader.textContent, plain);
});

test("Markdown tables restart numbering and keep prose between horizontal rules", async t => {
  const { reader, change } = await openPasteReader(t, [
    "---\ntitle: Triage\n---",
    "ID | Owner\n--- | ---\n42 | Ada",
    "---\n\nRead the notes before closing.\n\n---",
    "ID | Owner\n--- | ---\n73 | Ben"
  ].join("\n\n"));
  change({ announceTableRowNumbers: true });
  assert.equal(reader.textContent, [
    "Columns: ID, Owner.\nRow 1. 42. Ada.",
    "---\n\nRead the notes before closing.\n\n---",
    "Columns: ID, Owner.\nRow 1. 73. Ben."
  ].join("\n\n"));
});

test("paste reader retains measured progress after audio eviction and resets it with the speech scope", async () => {
  const { RetainedAudioCache } = await import("../../../extension/retained-audio-cache.mjs");
  const {
    createPasteAudioController,
    rawElapsedDurationSeconds
  } = await import("../../../extension/paste-reader-playback.mjs");

  const state = {
    chunks: Array.from({ length: 3 }, (_, index) => ({
      index,
      text: `Sentence ${index}.`,
      wordStartIndex: index * 2,
      wordEndIndex: (index + 1) * 2
    })),
    words: Array.from({ length: 6 }, (_, index) => ({ text: `w${index}` })),
    options: {},
    preparedText: "Three sentences.",
    chunkDurations: [],
    audioScopeKey: "",
    activeChunkIndex: 2,
    currentWordIndex: -1,
    currentAudio: { currentTime: 1 },
    audioCache: new RetainedAudioCache({ limit: 1, sizeOf: () => 100, dispose: entry => { entry.stale = true; } })
  };

  const audio = createPasteAudioController({
    state,
    selectedModel: () => ({ id: "kokoro-browser", baseWpm: 175 }),
    selectedVoice: () => ({ id: "af_heart" }),
    timelineFromAlignedWords: () => [],
    sendMessage: async () => ({ audioBase64: "AQID", metadata: { durationMs: 5000 } })
  });

  audio.refreshAudioScope();
  for (let index = 0; index < 3; index++) await audio.ensureAudioChunk(index);
  assert.equal(state.audioCache.get(audio.cacheKeyForChunk(0)), undefined);
  assert.equal(rawElapsedDurationSeconds(state, 175), 11);

  state.audioCache.clear();
  assert.equal(rawElapsedDurationSeconds(state, 175), 11);

  audio.refreshAudioScope("Different document.");
  assert.equal(state.chunkDurations.length, 0);
  assert.ok(rawElapsedDurationSeconds(state, 175) < 5);
});

test("paste reader highlights a short word once when the media clock crosses its start twice", async () => {
  const { createPastePlaybackClock } = await import("../../../extension/paste-reader-playback.mjs");
  const seen = [];
  const callbacks = new Map();
  let nextId = 0;
  const state = {
    currentAudio: { currentTime: 0, paused: false, playbackRate: 1 },
    chunks: [{ wordStartIndex: 0 }],
    currentAudioEntry: {
      wordTimeline: [
        { wordIndex: 0, start: 0 },
        { wordIndex: 1, start: 0.025 },
        { wordIndex: 2, start: 0.055 }
      ]
    },
    options: { wordHighlightLagMs: 0 },
    activeChunkIndex: 0,
    highlightMediaSeconds: 0,
    currentWordIndex: 0,
    highlightWordIndex: 0,
    playbackStartWordIndex: 0,
    timerId: null
  };

  const clock = createPastePlaybackClock({
    state,
    normalizeWordHighlightLagMs: Number,
    requestAnimationFrame(fn) {
      callbacks.set(++nextId, fn);
      return nextId;
    },
    cancelAnimationFrame(id) {
      callbacks.delete(id);
    },
    setActiveByWord(cursor, cause, word) {
      state.currentWordIndex = cursor;
      state.highlightWordIndex = word;
      seen.push(word);
    }
  });

  clock.startTimer();
  for (const ms of [16, 27, 24, 32, 48, 64, 80]) {
    state.currentAudio.currentTime = ms / 1000;
    const fn = callbacks.get(state.timerId);
    callbacks.delete(state.timerId);
    fn();
  }
  clock.stopTimer();
  assert.deepEqual(seen, [1, 2]);
  assert.equal(callbacks.size, 0);
});

test("escaped paste yields the same readable source while ordinary backslashes survive", async () => {
  const { unwrapMarkdownPaste } = await import("../../../extension/paste-reader-playback.mjs");
  const fixture = name => fs.readFileSync(path.join(__dirname, "../../../evals/fixtures", name), "utf8");
  assert.equal(unwrapMarkdownPaste(fixture("lantern-trail-escaped.md")), fixture("lantern-trail.md"));
  const ordinary = "# Heading\n\nOpen C:\\docs\\notes.txt and write \\*.";
  assert.equal(unwrapMarkdownPaste(ordinary), ordinary);
});

test("paste reader click-to-seek offset resolves exact words, clamps end bounds, and avoids jumping to zero on mid-sentence gaps", async () => {
  const { chunkOffsetSeconds, wordIndexAtChunkTime } = await import("../../../extension/paste-reader-playback.mjs");
  const chunk = { index: 1, wordStartIndex: 10, wordEndIndex: 14 };
  const entry = {
    duration: 2.0,
    wordTimeline: [
      { wordIndex: 11, start: 0.3, end: 0.6 },
      { wordIndex: 13, start: 1.98, end: 2.0 }
    ]
  };
  assert.equal(chunkOffsetSeconds(entry, chunk, 10), 0);
  assert.equal(chunkOffsetSeconds(entry, chunk, 11), 0.3);
  assert.equal(chunkOffsetSeconds(entry, chunk, 12), 1.95);
  assert.equal(chunkOffsetSeconds(entry, chunk, 13), 1.95);
  assert.equal(chunkOffsetSeconds({ duration: 0.02, wordTimeline: [{ wordIndex: 0, start: 0.01 }] }, chunk, 0), 0);

  // Mid-sentence seeks hold the clicked word until lagged media reaches the next onset.
  const fullEntry = {
    duration: 2.0,
    wordTimeline: [
      { wordIndex: 10, start: 0.25, end: 0.45 },
      { wordIndex: 11, start: 0.5, end: 0.8 },
      { wordIndex: 12, start: 0.85, end: 1.2 }
    ]
  };
  assert.equal(wordIndexAtChunkTime(fullEntry, chunk, 0.5, { lagSeconds: 0.1, beforeFirstWordIndex: -1, minWordIndex: 11 }), 11);
  assert.equal(wordIndexAtChunkTime(fullEntry, chunk, 0.9, { lagSeconds: 0.1, beforeFirstWordIndex: -1, minWordIndex: 11 }), 11);
  assert.equal(wordIndexAtChunkTime(fullEntry, chunk, 0.96, { lagSeconds: 0.1, beforeFirstWordIndex: -1, minWordIndex: 11 }), 12);

  // Negative highlight offset leads visual transitions earlier without moving click-to-seek
  // or skipping a clicked/starting word before audio begins advancing.
  assert.equal(chunkOffsetSeconds(fullEntry, chunk, 11), 0.5);
  assert.equal(wordIndexAtChunkTime(fullEntry, chunk, 0.44, { lagSeconds: -0.05, beforeFirstWordIndex: -1, minWordIndex: 10 }), 10);
  assert.equal(wordIndexAtChunkTime(fullEntry, chunk, 0.45, { lagSeconds: -0.05, beforeFirstWordIndex: -1, minWordIndex: 10 }), 11);
  assert.equal(wordIndexAtChunkTime(fullEntry, chunk, 0.5, { lagSeconds: -0.5, beforeFirstWordIndex: -1, minWordIndex: 11 }), 11);
});
