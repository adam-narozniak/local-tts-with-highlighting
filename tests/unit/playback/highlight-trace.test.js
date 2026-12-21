const assert = require("node:assert/strict");
const test = require("node:test");

test("developer traces expose mapping disagreements and timings without retaining source words", async t => {
  const { traceTimeline } = await import("../../../extension/highlight-trace.mjs");
  const log = t.mock.method(console, "debug", () => {});
  const entry = {
    duration: 0.5,
    metadata: { device: "wasm", wordTimings: [{ word: "private", start: 0.1, end: 0.4 }] },
    wordTimeline: [{ wordIndex: 0, start: 0.1, end: 0.4 }]
  };
  traceTimeline({ chunk: 0 }, entry, () => 7, false, [{ text: "different" }]);
  const message = log.mock.calls[0].arguments[0];
  assert.doesNotMatch(message, /private|different/);
  const record = JSON.parse(message.slice("[local-tts-highlight] ".length));
  assert.deepEqual(record.generated, [[100, 400]]);
  assert.deepEqual(record.words, [[7, 100, 400]]);
  assert.deepEqual(record.labelMismatches, [0]);
});

test("the journal records audio advancing across a frame gap and resets on pause or seek", async t => {
  const { PasteHighlightRecording } = await import("../../../extension/highlight-trace.mjs");
  let wallMs = 0;
  t.mock.method(performance, "now", () => wallMs);
  const journal = new PasteHighlightRecording("one", { words: 1 }, {}, ["one"]);
  const audio = Object.assign(new EventTarget(), { currentTime: 0, playbackRate: 1, src: "data:audio/wav;base64,AA==" });
  journal.attach(audio, 0);
  function frame(wall, media) {
    wallMs = wall;
    audio.currentTime = media / 1000;
    journal.observeFrame(audio, media);
  }
  frame(10, 0);
  frame(26, 16);
  frame(440, 430);
  audio.dispatchEvent(new Event("pause"));
  frame(650, 431);
  audio.dispatchEvent(new Event("seeking"));
  frame(1200, 800);
  journal.end("stopped");
  const trace = await journal.snapshot();
  assert.equal(trace.frameGapThresholdMs, 100);
  const gaps = trace.events.filter(e => e.event === "frameGap");
  assert.equal(gaps.length, 1);
  assert.deepEqual([gaps[0].fromAtMs, gaps[0].atMs, gaps[0].fromMediaMs, gaps[0].mediaMs], [26, 440, 16, 430]);
});
