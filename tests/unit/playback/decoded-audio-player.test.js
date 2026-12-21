const assert = require("node:assert/strict");
const test = require("node:test");

function fakeAudioContext() {
  const sources = [];
  let now = 10;
  let resumeGate = null;
  const context = {
    destination: { kind: "destination" },
    get currentTime() { return now; },
    advance(seconds) { now += seconds; },
    holdResume() {
      let release;
      resumeGate = new Promise(resolve => { release = resolve; });
      return () => { resumeGate = null; release(); };
    },
    async resume() {
      if (resumeGate) await resumeGate;
    },
    async decodeAudioData(buffer) {
      return { duration: 4, byteLength: buffer.byteLength };
    },
    createBufferSource() {
      const source = {
        buffer: null,
        playbackRate: { value: 1 },
        connected: false,
        startedAt: null,
        stopped: false,
        onended: null,
        connect() { this.connected = true; },
        disconnect() { this.connected = false; },
        start(_, offset) { this.startedAt = offset; },
        stop() { this.stopped = true; },
        finish() { this.onended?.(); }
      };
      sources.push(source);
      return source;
    }
  };
  return { context, sources };
}

test("createDecodedAudioPlayer caches decoded buffers and rejects stale entries", async () => {
  const { createDecodedAudioPlayer } = await import("../../../extension/audio-player.mjs");
  let decodes = 0;
  const { context } = fakeAudioContext();
  const baseDecode = context.decodeAudioData;
  context.decodeAudioData = async buffer => { decodes++; return baseDecode(buffer); };

  const entry = { audioBytes: new Uint8Array([1, 2, 3, 4]), stale: false };
  const first = await createDecodedAudioPlayer(entry, context);
  const second = await createDecodedAudioPlayer(entry, context);
  assert.equal(decodes, 1);
  assert.equal(first.duration, 4);
  assert.equal(second.duration, 4);

  await assert.rejects(createDecodedAudioPlayer({ audioBytes: new Uint8Array([1]), stale: true }, context), { name: "AbortError" });

  let finishDecode;
  context.decodeAudioData = () => new Promise(resolve => { finishDecode = resolve; });
  const staleDuringDecode = { audioBytes: new Uint8Array([1, 2]), stale: false };
  const pending = createDecodedAudioPlayer(staleDuringDecode, context);
  staleDuringDecode.stale = true;
  finishDecode({ duration: 2 });
  await assert.rejects(pending, { name: "AbortError" });
});

test("DecodedAudioPlayer tracks time across speed changes, seeks, pause/resume, and completion", async () => {
  const { DecodedAudioPlayer } = await import("../../../extension/audio-player.mjs");
  const { context, sources } = fakeAudioContext();
  const player = new DecodedAudioPlayer(context, { duration: 4 });
  const events = [];
  player.onplaying = () => events.push("playing");
  player.onpause = () => events.push("pause");
  player.onended = () => events.push("ended");

  await player.play();
  assert.equal(player.paused, false);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].startedAt, 0);

  context.advance(0.5);
  assert.equal(player.currentTime, 0.5);

  // Changing speed preserves elapsed position and scales future progress.
  player.playbackRate = 2;
  assert.equal(sources[0].playbackRate.value, 2);
  context.advance(0.5);
  assert.equal(player.currentTime, 1.5);

  // Seeking while playing swaps to a fresh BufferSource at the new offset.
  const firstSource = sources[0];
  player.currentTime = 0.75;
  assert.equal(firstSource.stopped, true);
  assert.equal(sources.length, 2);
  assert.equal(sources[1].startedAt, 0.75);
  firstSource.finish(); // Stale source callbacks must not end playback.
  assert.equal(player.ended, false);

  player.pause();
  assert.equal(player.paused, true);
  context.advance(2);
  assert.equal(player.currentTime, 0.75);

  await player.play();
  assert.equal(sources.at(-1).startedAt, 0.75);
  sources.at(-1).finish();
  assert.equal(player.ended, true);
  assert.equal(player.paused, true);
  assert.equal(player.currentTime, 4);

  // Playing again after ending restarts from 0.
  await player.play();
  assert.equal(sources.at(-1).startedAt, 0);
  assert.deepEqual(events, ["playing", "pause", "playing", "ended", "playing"]);
});

test("DecodedAudioPlayer cancels pending play if paused or disposed before resume completes", async () => {
  const { DecodedAudioPlayer } = await import("../../../extension/audio-player.mjs");
  const { context, sources } = fakeAudioContext();
  const player = new DecodedAudioPlayer(context, { duration: 4 });

  const releasePause = context.holdResume();
  const playWhilePaused = player.play();
  player.pause();
  releasePause();
  await playWhilePaused;
  assert.equal(sources.length, 0);
  assert.equal(player.paused, true);

  const releaseDispose = context.holdResume();
  const playWhileDisposed = player.play();
  player.dispose();
  releaseDispose();
  await playWhileDisposed;
  assert.equal(sources.length, 0);
});
