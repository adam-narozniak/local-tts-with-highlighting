const assert = require("node:assert/strict");
const test = require("node:test");

test("an utterance that fits is synthesized once, including pauses at its own commas", async () => {
  const { generateKokoroUtterances } = await import("../../../extension/kokoro-utterances.mjs");
  const sentence = "Although the path was quiet, " + "we kept walking through the trees and ".repeat(7) + "eventually reached the lake.";
  const spoken = [];
  await generateKokoroUtterances(sentence, async part => spoken.push(part));
  assert.deepEqual(spoken, [sentence]);
});

test("token overflow retries at clause boundaries, preserving punctuation and order", async () => {
  const { generateKokoroUtterances, KokoroTokenLimitError } = await import("../../../extension/kokoro-utterances.mjs");
  const parts = ['She checked server.js and said “wait,”', "then counted 1,500 files;", "finally we continued."];
  const spoken = [];
  await generateKokoroUtterances(parts.join(" "), async part => {
    if (part.length > 40) throw new KokoroTokenLimitError();
    spoken.push(part);
  });
  assert.deepEqual(spoken, parts);
});

test("overflow without punctuation preserves words and bisects an oversized token on a code point", async () => {
  const { generateKokoroUtterances, KokoroTokenLimitError } = await import("../../../extension/kokoro-utterances.mjs");
  const spoken = [];
  await generateKokoroUtterances("abc😀def last word", async part => {
    if (part.length > 5) throw new KokoroTokenLimitError();
    spoken.push(part);
  });
  assert.equal(spoken.join(""), "abc😀deflastword");
  assert.ok(spoken.every(part => part.isWellFormed()));
  assert.deepEqual(spoken.slice(-2), ["last", "word"]);
});

test("inference failures propagate without splitting or retrying the sentence", async () => {
  const { generateKokoroUtterances } = await import("../../../extension/kokoro-utterances.mjs");
  const calls = [];
  const failure = new Error("GPU lost");
  await assert.rejects(generateKokoroUtterances("Keep my sentence.", part => {
    calls.push(part);
    throw failure;
  }), failure);
  assert.deepEqual(calls, ["Keep my sentence."]);
});
