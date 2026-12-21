const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { withDom, flushPromises } = require("../../helpers/env");

require("../../../extension/config.js");

const OPTIONS_HTML = fs.readFileSync(path.join(__dirname, "../../../extension/options.html"), "utf8");

async function setupOptions(t, { storedOptions = {}, voiceState = { phase: "ready", device: "wasm", useGpu: false } } = {}) {
  const { createBackgroundRouter } = await import("../../../extension/background-router.mjs");
  const { createOptionsController } = await import("../../../extension/options-controller.mjs");

  const { document, window } = withDom(t, OPTIONS_HTML);
  // Linkedom's HTMLSelectElement exposes only a getter for .value; add a browser-compatible setter.
  const selectProto = document.querySelector("#codeBehavior").constructor.prototype;
  const origValueDesc = Object.getOwnPropertyDescriptor(selectProto, "value");
  Object.defineProperty(selectProto, "value", {
    configurable: true,
    get() {
      const selected = [...this.querySelectorAll("option")].find(o => o.selected);
      return selected ? selected.value : (origValueDesc?.get ? origValueDesc.get.call(this) : "");
    },
    set(next) {
      const value = String(next ?? "");
      for (const option of this.querySelectorAll("option")) {
        // LinkeDOM's selected setter also clears siblings when assigned false.
        option.toggleAttribute("selected", option.value === value);
      }
    }
  });
  t.after(() => {
    if (origValueDesc) Object.defineProperty(selectProto, "value", origValueDesc);
  });
  const audio = document.querySelector("#voicePreviewAudio");
  audio.pause = () => {};
  audio.load = () => {};
  audio.play = async () => {};

  let savedOptions = { ...storedOptions };
  const storageListeners = new Set();
  const sentMessages = [];
  let currentVoiceState = { ...voiceState };

  const emitStorageChange = (oldValue, newValue) => {
    for (const listener of storageListeners) {
      listener({ options: { oldValue, newValue } }, "sync");
    }
  };

  const backgroundChrome = {
    storage: {
      sync: {
        async get() { return { options: savedOptions }; },
        async set(value) {
          const previous = savedOptions;
          savedOptions = { ...value.options };
          currentVoiceState = { ...currentVoiceState, useGpu: savedOptions.useGpu === true };
          emitStorageChange(previous, savedOptions);
        }
      }
    },
    runtime: {
      getURL: p => `chrome-extension://test/${p}`,
      async getContexts() { return []; },
      async sendMessage() { return { ok: true, result: {} }; }
    }
  };

  const router = createBackgroundRouter({ chrome: backgroundChrome, config: globalThis.LocalTtsConfig });

  const pageChrome = {
    storage: {
      onChanged: {
        addListener(fn) { storageListeners.add(fn); },
        removeListener(fn) { storageListeners.delete(fn); }
      }
    },
    runtime: {
      lastError: null,
      sendMessage(message, callback) {
        sentMessages.push(message);
        if (message.type === "voiceStatus") {
          Promise.resolve().then(() => callback({ ok: true, state: { ...currentVoiceState } }));
          return;
        }
        if (message.type === "warm") {
          currentVoiceState = { ...currentVoiceState, phase: "ready", device: currentVoiceState.useGpu ? "webgpu" : "wasm" };
          Promise.resolve().then(() => callback({ ok: true, result: { ready: true } }));
          return;
        }
        router.onMessage(message, {}, callback);
      }
    }
  };

  const controller = createOptionsController({
    document,
    window,
    chrome: pageChrome,
    config: globalThis.LocalTtsConfig,
    confirm: () => true,
    saveDebounceMs: 0,
    voicePollMs: 0
  });
  t.after(() => controller.destroy());
  await controller.init();

  async function settle() {
    await new Promise(resolve => setTimeout(resolve, 10));
    await flushPromises();
  }

  function dispatch(selector, type) {
    const el = document.querySelector(selector);
    el.dispatchEvent(new window.Event(type, { bubbles: true }));
    return el;
  }

  return {
    document,
    window,
    controller,
    sentMessages,
    getSavedOptions: () => savedOptions,
    setVoiceState: next => { currentVoiceState = { ...currentVoiceState, ...next }; },
    emitExternalOptions: async next => {
      const previous = savedOptions;
      savedOptions = { ...savedOptions, ...next };
      emitStorageChange(previous, savedOptions);
      await flushPromises();
    },
    settle,
    dispatch
  };
}

test("Reading Choices groups code blocks and all table controls together", t => {
  const { document } = withDom(t, OPTIONS_HTML);
  const choices = document.querySelector("#codeBehavior").closest("section");
  assert.equal(choices.querySelector("h2").textContent, "Reading Choices");
  for (const field of globalThis.LocalTtsConfig.TABLE_READING_FIELDS) {
    assert.ok(choices.querySelector(`#${field}`), `Missing ${field} in Reading Choices`);
  }
});

test("table row numbers default to off and sync independently of existing table preferences", async t => {
  const ctx = await setupOptions(t, { storedOptions: { announceTableSize: true, repeatTableColumnNames: true } });
  const checkbox = ctx.document.querySelector("#announceTableRowNumbers");
  assert.equal(ctx.controller.getOptions().announceTableRowNumbers, false);
  assert.equal(checkbox.checked, false);

  checkbox.checked = true;
  ctx.dispatch("#announceTableRowNumbers", "change");
  await ctx.settle();
  assert.equal(ctx.getSavedOptions().announceTableRowNumbers, true);
  assert.equal(ctx.getSavedOptions().announceTableSize, true);
  assert.equal(ctx.getSavedOptions().repeatTableColumnNames, true);

  await ctx.emitExternalOptions({ announceTableRowNumbers: false });
  assert.equal(checkbox.checked, false);
});

test("code blocks default to skip and the other reading choices persist", async t => {
  const ctx = await setupOptions(t);
  const select = ctx.document.querySelector("#codeBehavior");
  assert.equal(select.value, "skip");
  select.value = "stop";
  ctx.dispatch("#codeBehavior", "change");
  await ctx.settle();
  assert.equal(ctx.getSavedOptions().codeBehavior, "stop");
  await ctx.emitExternalOptions({ codeBehavior: "include" });
  assert.equal(select.value, "include");
});

test("GPU acceleration starts enabled and an explicit CPU choice survives other settings changes", async t => {
  const ctx = await setupOptions(t);
  const gpu = ctx.document.querySelector("#useGpu");
  assert.equal(gpu.checked, true);

  gpu.checked = false;
  ctx.dispatch("#useGpu", "change");
  await ctx.settle();
  assert.equal(ctx.getSavedOptions().useGpu, false);
  await ctx.emitExternalOptions({ speed: 1.25 });
  assert.equal(gpu.checked, false);
});

test("toggling keyboard shortcuts off and on preserves selected voice and GPU acceleration", async t => {
  const ctx = await setupOptions(t, {
    storedOptions: { voiceId: "af_bella", language: "en-US", useGpu: true, keyboardShortcutsEnabled: true }
  });
  const { document } = ctx;

  assert.equal(document.querySelector("#voiceCurrentName").textContent, "Bella");
  assert.equal(document.querySelector("#useGpu").checked, true);
  assert.equal(document.querySelector("#keyboardShortcutsEnabled").checked, true);

  document.querySelector("#keyboardShortcutsEnabled").checked = false;
  ctx.dispatch("#keyboardShortcutsEnabled", "change");
  await ctx.settle();

  assert.equal(document.querySelector("#voiceCurrentName").textContent, "Bella");
  assert.equal(document.querySelector("#useGpu").checked, true);
  assert.equal(document.querySelector("#shortcutSlow").disabled, true);
  assert.equal(ctx.getSavedOptions().voiceId, "af_bella");
  assert.equal(ctx.getSavedOptions().useGpu, true);
  assert.equal(ctx.getSavedOptions().keyboardShortcutsEnabled, false);

  document.querySelector("#keyboardShortcutsEnabled").checked = true;
  ctx.dispatch("#keyboardShortcutsEnabled", "change");
  await ctx.settle();

  assert.equal(document.querySelector("#voiceCurrentName").textContent, "Bella");
  assert.equal(document.querySelector("#useGpu").checked, true);
  assert.equal(document.querySelector("#shortcutSlow").disabled, false);
  assert.equal(ctx.getSavedOptions().voiceId, "af_bella");
  assert.equal(ctx.getSavedOptions().useGpu, true);
  assert.equal(ctx.getSavedOptions().keyboardShortcutsEnabled, true);
});

test("invalid shortcut drafts never block saving voice or GPU and still allow swapping keys", async t => {
  const ctx = await setupOptions(t, {
    storedOptions: { voiceId: "af_heart", language: "en-US", useGpu: false, keyboardShortcutsEnabled: true }
  });
  const { document } = ctx;

  // Enter duplicate shortcut "d" (same as shortcutFast).
  document.querySelector("#shortcutSlow").value = "d";
  ctx.dispatch("#shortcutSlow", "change");
  await ctx.settle();

  assert.match(document.querySelector("#shortcutStatus").textContent, /assigned to multiple actions/);
  assert.equal(ctx.getSavedOptions().shortcutSlow, undefined, "invalid shortcut is not persisted");

  // Unrelated voice and GPU edits still save cleanly while the draft conflict remains visible.
  ctx.dispatch("#voiceNext", "click");
  ctx.dispatch("#voiceNext", "click");
  document.querySelector("#useGpu").checked = true;
  ctx.dispatch("#useGpu", "change");
  await ctx.settle();

  assert.equal(ctx.getSavedOptions().voiceId, "af_aoede");
  assert.equal(ctx.getSavedOptions().useGpu, true);
  assert.equal(document.querySelector("#voiceCurrentName").textContent, "Aoede");
  assert.equal(document.querySelector("#useGpu").checked, true);
  assert.equal(document.querySelector("#shortcutSlow").value, "d", "in-progress draft stays visible");
  assert.match(document.querySelector("#shortcutStatus").textContent, /assigned to multiple actions/);

  // Completing the swap persists both keys atomically and clears the shortcut warning.
  document.querySelector("#shortcutFast").value = "s";
  ctx.dispatch("#shortcutFast", "change");
  await ctx.settle();

  assert.equal(document.querySelector("#shortcutStatus").textContent, "");
  assert.equal(ctx.getSavedOptions().shortcutSlow, "d");
  assert.equal(ctx.getSavedOptions().shortcutFast, "s");
  assert.equal(ctx.getSavedOptions().voiceId, "af_aoede");
  assert.equal(ctx.getSavedOptions().useGpu, true);
});

test("disabling shortcuts discards unsaved invalid drafts so re-enabling works cleanly", async t => {
  const ctx = await setupOptions(t, {
    storedOptions: { voiceId: "af_bella", language: "en-US", useGpu: true, keyboardShortcutsEnabled: true }
  });
  const { document } = ctx;

  document.querySelector("#shortcutSlow").value = "d";
  ctx.dispatch("#shortcutSlow", "change");
  await ctx.settle();
  assert.match(document.querySelector("#shortcutStatus").textContent, /assigned to multiple actions/);

  document.querySelector("#keyboardShortcutsEnabled").checked = false;
  ctx.dispatch("#keyboardShortcutsEnabled", "change");
  await ctx.settle();

  assert.equal(document.querySelector("#shortcutStatus").textContent, "");
  assert.equal(document.querySelector("#shortcutSlow").value, "s");
  assert.equal(ctx.getSavedOptions().shortcutSlow, "s");
  assert.equal(ctx.getSavedOptions().keyboardShortcutsEnabled, false);
  assert.equal(ctx.getSavedOptions().voiceId, "af_bella");
  assert.equal(ctx.getSavedOptions().useGpu, true);

  document.querySelector("#keyboardShortcutsEnabled").checked = true;
  ctx.dispatch("#keyboardShortcutsEnabled", "change");
  await ctx.settle();

  assert.equal(document.querySelector("#shortcutStatus").textContent, "");
  assert.equal(ctx.getSavedOptions().keyboardShortcutsEnabled, true);
  assert.equal(ctx.getSavedOptions().voiceId, "af_bella");
  assert.equal(ctx.getSavedOptions().useGpu, true);
});

test("re-enabling shortcuts with stored conflicts surfaces the error without blocking voice or GPU saves", async t => {
  const ctx = await setupOptions(t, {
    storedOptions: {
      voiceId: "af_heart",
      language: "en-US",
      useGpu: false,
      keyboardShortcutsEnabled: false,
      shortcutSlow: "d",
      shortcutFast: "d"
    }
  });
  const { document } = ctx;

  document.querySelector("#keyboardShortcutsEnabled").checked = true;
  ctx.dispatch("#keyboardShortcutsEnabled", "change");
  await ctx.settle();

  assert.match(document.querySelector("#shortcutStatus").textContent, /assigned to multiple actions/);
  assert.equal(document.querySelector("#shortcutSlow").disabled, false, "inputs unlock so the conflict can be fixed");
  assert.equal(ctx.getSavedOptions().keyboardShortcutsEnabled, false);

  // Voice and GPU changes still save cleanly while the shortcut conflict is unresolved.
  ctx.dispatch("#voiceNext", "click");
  document.querySelector("#useGpu").checked = true;
  ctx.dispatch("#useGpu", "change");
  await ctx.settle();
  assert.equal(ctx.getSavedOptions().voiceId, "af_alloy");
  assert.equal(ctx.getSavedOptions().useGpu, true);

  // Fixing the conflicting key enables shortcuts and saves both together.
  document.querySelector("#shortcutSlow").value = "s";
  ctx.dispatch("#shortcutSlow", "change");
  await ctx.settle();
  assert.equal(document.querySelector("#shortcutStatus").textContent, "");
  assert.equal(ctx.getSavedOptions().keyboardShortcutsEnabled, true);
  assert.equal(ctx.getSavedOptions().shortcutSlow, "s");
  assert.equal(ctx.getSavedOptions().voiceId, "af_alloy");
  assert.equal(ctx.getSavedOptions().useGpu, true);
});

test("storage updates from another surface synchronize voice and GPU, and GPU toggles re-warm", async t => {
  const ctx = await setupOptions(t, {
    storedOptions: { voiceId: "af_heart", language: "en-US", useGpu: false },
    voiceState: { phase: "downloaded", useGpu: false, completedBytes: 354_000_000, totalBytes: 354_000_000 }
  });
  const { document } = ctx;

  assert.equal(ctx.sentMessages.filter(m => m.type === "warm").length, 1);

  await ctx.emitExternalOptions({ voiceId: "af_bella", useGpu: true });
  assert.equal(document.querySelector("#voiceCurrentName").textContent, "Bella");
  assert.equal(document.querySelector("#useGpu").checked, true);

  // Switching GPU mode triggers warmup once offscreen reports the new device as downloaded.
  document.querySelector("#useGpu").checked = false;
  ctx.dispatch("#useGpu", "change");
  await ctx.settle();
  ctx.setVoiceState({ phase: "downloaded", useGpu: false });
  await ctx.controller.refreshVoiceSetup();
  assert.equal(ctx.sentMessages.filter(m => m.type === "warm").length, 2);
});
