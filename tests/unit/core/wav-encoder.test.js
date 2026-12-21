const assert = require("node:assert/strict");
const test = require("node:test");

test("encodeWav produces a valid 16-bit mono PCM WAV header and clamps samples", async () => {
  const { encodeWav } = await import("../../../extension/wav-encoder.mjs");
  const samples = Float32Array.from([-2, -1, 0, 0.5, 1, 2]);
  const buffer = encodeWav(samples, 24000);
  const view = new DataView(buffer);
  const ascii = (offset, length) => String.fromCharCode(...new Uint8Array(buffer, offset, length));

  assert.equal(buffer.byteLength, 44 + samples.length * 2);
  assert.equal(ascii(0, 4), "RIFF");
  assert.equal(view.getUint32(4, true), buffer.byteLength - 8);
  assert.equal(ascii(8, 4), "WAVE");
  assert.equal(ascii(12, 4), "fmt ");
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(ascii(36, 4), "data");
  assert.equal(view.getUint32(40, true), samples.length * 2);

  const pcm = Array.from({ length: samples.length }, (_, i) => view.getInt16(44 + i * 2, true));
  assert.deepEqual(pcm, [-32768, -32768, 0, 16384, 32767, 32767]);
});

test("encodeWav rejects non-finite audio samples before encoding", async () => {
  const { encodeWav } = await import("../../../extension/wav-encoder.mjs");
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => encodeWav(Float32Array.from([0, bad, 0]), 24000), /non-finite/);
  }
});
