const assert = require("node:assert/strict");
const test = require("node:test");
const { withGlobals } = require("../../helpers/env");

require("../../../extension/config.js");

test("extension upgrades replace the old default lag and preserve custom timing on subsequent saves", () => {
  const {DEFAULT_OPTIONS, readStoredOptions, normalizeWordHighlightLagMs} = globalThis.LocalTtsConfig;
  assert.equal(DEFAULT_OPTIONS.wordHighlightLagMs, 0);
  assert.equal(readStoredOptions().wordHighlightLagMs, 0);
  const upgraded = readStoredOptions({wordHighlightLagMs: 100, useGpu: true});
  assert.equal(upgraded.wordHighlightLagMs, 0);
  assert.equal(upgraded.useGpu, true);
  assert.equal(readStoredOptions({wordHighlightLagMs: 75}).wordHighlightLagMs, 75);
  assert.equal(readStoredOptions({...upgraded, wordHighlightLagMs: 100}).wordHighlightLagMs, 100);
  assert.equal(readStoredOptions({...upgraded, wordHighlightLagMs: -50}).wordHighlightLagMs, -50);
  assert.equal(normalizeWordHighlightLagMs(-400), -250);
  assert.equal(normalizeWordHighlightLagMs(900), 500);
  assert.equal(Object.is(normalizeWordHighlightLagMs(-0.2), 0), true);
});

test("page controls become available while the saved browser model warms", async () => {
  const { default: OptionsCatalogService } = await import("../../../extension/options-catalog-service.mjs");
  const { CATALOG } = await import("../../../extension/kokoro-assets.mjs");
  const calls = [], state = {};
  let finishWarm;
  const warming = new Promise(resolve => { finishWarm = resolve; });
  const service = new OptionsCatalogService({
    state,
    sendMessage: async message => {
      calls.push(message.type);
      if (message.type === "getOptions") return { options: {} };
      if (message.type === "models") return { catalog: CATALOG };
      if (message.type === "warm") return warming;
      throw new Error(`Unexpected request: ${message.type}`);
    },
    renderDeveloperInfo() {}, renderModelControls() {}
  });
  try {
    await service.loadOptionsAndCatalog();
    assert.equal(state.optionsReady, true);
    assert.equal(state.catalog, CATALOG);
    assert.deepEqual(calls, ["getOptions", "models", "warm"]);
  } finally { finishWarm({ ready: true }); }
});

test("unavailable models do not trigger preparation", async () => {
  const { default: OptionsCatalogService } = await import("../../../extension/options-catalog-service.mjs");
  const calls = [];
  const service = new OptionsCatalogService({
    state: { options: {}, catalog: { models: [{ id: "missing", engine: "browser", available: false }] } },
    sendMessage: async message => { calls.push(message); }
  });
  await service.warmSelectedVoice();
  assert.deepEqual(calls, []);
});

test("website default speed changes wait for the next queue while a queue is open", async t => {
  const { default: OptionsCatalogService } = await import("../../../extension/options-catalog-service.mjs");
  let onChanged;
  withGlobals(t, { chrome: { storage: { onChanged: { addListener: listener => { onChanged = listener; } } } } });

  const state = {
    options: { ...globalThis.LocalTtsConfig.DEFAULT_OPTIONS },
    catalog: { models: [] },
    queue: [],
    playbackSpeed: 1
  };
  const service = new OptionsCatalogService({ state, renderModelControls() {} });
  service.bindOptionUpdates();
  const changeSpeed = speed => onChanged({ options: { newValue: { ...state.options, speed } } }, "sync");

  changeSpeed(1.25);
  assert.equal(state.playbackSpeed, 1.25);

  // The queue is open during setup and between clips, even without an audio player.
  state.queue.push({ type: "speech" });
  changeSpeed(1.5);
  changeSpeed(1.75);
  assert.equal(state.options.speed, 1.75);
  assert.equal(state.playbackSpeed, 1.25);
  assert.equal(state.pendingDefaultSpeed, 1.75);
});
