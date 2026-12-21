const assert = require("node:assert/strict");
const test = require("node:test");

const tokenization = require("../../../extension/core/tokenization");
const timing = require("../../../extension/core/timing");

test("buildEstimatedTimeline distributes speech duration contiguously with punctuation and length weights", () => {
  const text = "Go! Implementation, now.";
  const item = { text, timingWords: tokenization.wordRangesFromText(text) };
  const timeline = timing.buildEstimatedTimeline(item, 4, 0.5, 3.5, { wordIndexOffset: 10 });

  assert.deepEqual(timeline.map(entry => entry.wordIndex), [10, 11, 12]);
  assert.equal(timeline[0].start, 0.5);
  assert.ok(Math.abs(timeline[2].end - 3.5) < 1e-9);
  for (let i = 0; i < timeline.length; i++) {
    assert.ok(timeline[i].end > timeline[i].start);
    if (i > 0) assert.equal(timeline[i].start, timeline[i - 1].end);
  }
  const [goDuration, implDuration, nowDuration] = timeline.map(entry => entry.end - entry.start);
  assert.ok(implDuration > goDuration, "longer word receives more time than a short word");
  assert.ok(implDuration > nowDuration);

  assert.deepEqual(timing.buildEstimatedTimeline({ text: "", timingWords: [] }, 2), []);
  assert.deepEqual(timing.buildEstimatedTimeline(item, 0), []);
});

test("normalizeAlignedTimings rescales millisecond timestamps, clamps bounds, and drops invalid rows", () => {
  const normalized = timing.normalizeAlignedTimings([
    { word: "hello", start: 500, end: 100 },
    { word: "world", start: 500, end: 2500 },
    { word: "bad", start: NaN, end: 1000 },
    { word: "", start: 0, end: 100 }
  ], 2);

  assert.deepEqual(normalized, [
    { word: "hello", start: 0.1, end: 0.5 },
    { word: "world", start: 0.5, end: 2 }
  ]);
  assert.deepEqual(timing.normalizeAlignedTimings([], 2), []);
});

test("both readers seek to the acoustic start and highlight at the visual onset", async () => {
  require("../../../extension/config.js");
  const { default: PlaybackPositionController } = await import("../../../extension/playback-position-controller.mjs");
  const { wordIndexAtChunkTime, chunkOffsetSeconds } = await import("../../../extension/paste-reader-playback.mjs");
  const text = "ask a human";
  const item = { text, timingWords: tokenization.wordRangesFromText(text) };
  const wordTimeline = timing.timelineFromAlignedWords(item, [
    { word: "ask", start: 0.2, highlightStart: 0.2, end: 0.45 },
    { word: "a", start: 0.48, highlightStart: 0.48, end: 0.55 },
    { word: "human", start: 0.56, highlightStart: 0.6, end: 0.9 }
  ], 1.2);
  assert.equal(wordTimeline[2].start, 0.56);
  assert.equal(wordTimeline[2].highlightStart, 0.6);

  const entry = { duration: 1.2, wordTimeline };
  const chunk = { wordStartIndex: 0, wordEndIndex: 3 };
  // Click-to-seek lands on acoustic start (0.56), while visual highlight waits until highlightStart (0.60)
  assert.equal(chunkOffsetSeconds(entry, chunk, 2), 0.56);
  assert.equal(wordIndexAtChunkTime(entry, chunk, 0.58), 1);
  assert.equal(wordIndexAtChunkTime(entry, chunk, 0.60), 2);
  // Clicking word 2 holds word 2 highlighted from 0.56 without flickering back to word 1
  assert.equal(wordIndexAtChunkTime(entry, chunk, 0.56, { minWordIndex: 2 }), 2);

  const site = new PlaybackPositionController({ state: { options: { wordHighlightLagMs: 0 } } });
  assert.equal(site.secondsForWord(wordTimeline, 2), 0.56);
  assert.equal(site.wordIndexAtTime(wordTimeline, 0.58), 1);
  assert.equal(site.wordIndexAtTime(wordTimeline, 0.60), 2);
  assert.equal(site.wordIndexAtTime(wordTimeline, 0.56, { minWordIndex: 2 }), 2);
});
