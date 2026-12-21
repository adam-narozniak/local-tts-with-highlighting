const assert = require("node:assert/strict");
const test = require("node:test");

const { prepareSpeechText } = require("../../../extension/core/speech-preparation");

test("prepares arrow chains as separate spoken sentences", () => {
  assert.equal(prepareSpeechText("Alpha -> Beta -> Gamma"), "Alpha.\nBeta.\nGamma");
  assert.equal(prepareSpeechText("items.map(item => item.id)"), "items dot map(item => item dot id)");
});

test("speaks dotted filenames with explicit dots and extension names", () => {
  assert.equal(
    prepareSpeechText("Open package.json before running server.js"),
    "Open package dot json before running server dot J S"
  );
  assert.equal(
    prepareSpeechText("Use .env and archive.tar.gz"),
    "Use dot env and archive dot tar dot G Z"
  );
});

test("does not treat contact or web addresses as filenames", () => {
  assert.equal(
    prepareSpeechText("Email adam@example.com and visit https://example.com/app.js"),
    "Email adam@example.com and visit https://example.com/app.js"
  );
});

test("keeps versions, abbreviations, and initialisms in source language", () => {
  assert.equal(
    prepareSpeechText("Use Node v20.1.0 at 9 a.m. with U.S.A. examples."),
    "Use Node v20.1.0 at 9 a.m. with U.S.A. examples."
  );
});

test("speaks both ends and the connector in printed page ranges", () => {
  assert.equal(prepareSpeechText("Printed pages 233–270."), "Printed pages 233 to 270.");
  assert.equal(prepareSpeechText("Interview — Kevin, a one-legged man."), "Interview — Kevin, a one-legged man.");
});
