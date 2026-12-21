const assert = require("node:assert/strict");
const test = require("node:test");

require("../../../extension/config.js");

async function createRouter({ storedOptions = {}, existingOffscreen = false, hasOffscreenApi = true } = {}) {
  const { createBackgroundRouter } = await import("../../../extension/background-router.mjs");
  let savedOptions = storedOptions;
  let offscreenCreates = 0;
  let releaseCreate;
  let createPending = null;
  const forwarded = [];

  const chrome = {
    storage: {
      sync: {
        async get() { return { options: savedOptions }; },
        async set(value) { savedOptions = value.options; }
      }
    },
    runtime: {
      getURL: p => `chrome-extension://test/${p}`,
      async getContexts() {
        return existingOffscreen ? [{ contextType: "OFFSCREEN_DOCUMENT" }] : [];
      },
      async sendMessage(message) {
        forwarded.push(message);
        if (message.type === "fail") return { ok: false, error: "Engine busy" };
        return { ok: true, result: { echoed: message.type, payload: message.payload } };
      }
    },
    ...(hasOffscreenApi ? {
      offscreen: {
        async createDocument() {
          offscreenCreates += 1;
          if (createPending) await createPending;
        }
      }
    } : {})
  };

  const router = createBackgroundRouter({ chrome, config: globalThis.LocalTtsConfig });
  const request = (message, sender = {}) => new Promise(resolve => {
    const handled = router.onMessage(message, sender, resolve);
    assert.equal(handled, true);
  });

  return {
    router,
    request,
    forwarded,
    getSavedOptions: () => savedOptions,
    getOffscreenCreates: () => offscreenCreates,
    holdOffscreenCreate() {
      createPending = new Promise(resolve => { releaseCreate = resolve; });
      return () => { createPending = null; releaseCreate(); };
    }
  };
}

test("background normalizes saved options, strips retired serverUrl, and matches voice to locale", async () => {
  const bg = await createRouter({
    storedOptions: { serverUrl: "http://legacy.invalid:5173", language: "en-GB", voiceId: "af_heart", wordHighlightLagMs: 100 }
  });

  const initial = await bg.request({ type: "getOptions" });
  assert.equal(initial.ok, true);
  assert.equal("serverUrl" in initial.options, false);
  assert.equal(initial.options.language, "en-GB");
  assert.match(initial.options.voiceId, /^b[fm]_/, "en-GB locale selects a British voice");
  assert.equal(initial.options.wordHighlightLagMs, 0, "unversioned legacy 100 ms lag migrates to 0");

  const saved = await bg.request({
    type: "saveOptions",
    options: {
      optionsVersion: 1,
      serverUrl: "http://legacy.invalid:5173",
      language: "unsupported",
      playerPlacement: "nowhere",
      wordHighlightLagMs: 900,
      sentenceHighlightColor: "not-a-color"
    }
  });
  assert.equal(saved.ok, true);
  assert.equal("serverUrl" in bg.getSavedOptions(), false);
  assert.equal(saved.options.language, "en-US");
  assert.equal(saved.options.playerPlacement, "top");
  assert.equal(saved.options.wordHighlightLagMs, 500);
  assert.equal(saved.options.sentenceHighlightColor, "#facc15");

  // Concurrent partial updates are serialized and preserve independent fields.
  const saves = await Promise.all([
    bg.request({ type: "saveOptions", options: { speed: 1.75, voiceId: "af_bella", useGpu: true } }),
    bg.request({ type: "saveOptions", options: { preemptiveGeneration: false } }),
    bg.request({ type: "saveOptions", options: { keyboardShortcutsEnabled: false } })
  ]);
  assert.ok(saves.every(save => save.ok));
  assert.equal(bg.getSavedOptions().speed, 1.75);
  assert.equal(bg.getSavedOptions().voiceId, "af_bella");
  assert.equal(bg.getSavedOptions().useGpu, true);
  assert.equal(bg.getSavedOptions().preemptiveGeneration, false);
  assert.equal(bg.getSavedOptions().keyboardShortcutsEnabled, false);

  const reenable = await bg.request({ type: "saveOptions", options: { keyboardShortcutsEnabled: true } });
  assert.equal(reenable.ok, true);
  assert.equal(bg.getSavedOptions().voiceId, "af_bella");
  assert.equal(bg.getSavedOptions().useGpu, true);

  const duplicateShortcut = await bg.request({ type: "saveOptions", options: { shortcutSlow: bg.getSavedOptions().shortcutFast } });
  assert.equal(duplicateShortcut.ok, false);
  assert.match(duplicateShortcut.error, /assigned to multiple actions/);

  // Invalid shortcut edits are rejected even when disabling shortcuts at the same time.
  const duplicateWhileDisabling = await bg.request({
    type: "saveOptions",
    options: { shortcutSlow: bg.getSavedOptions().shortcutFast, keyboardShortcutsEnabled: false }
  });
  assert.equal(duplicateWhileDisabling.ok, false);
  assert.match(duplicateWhileDisabling.error, /assigned to multiple actions/);
  assert.equal(bg.getSavedOptions().shortcutSlow, "s");
  assert.equal(bg.getSavedOptions().keyboardShortcutsEnabled, true);

  // Turning shortcuts off without editing shortcut keys succeeds even when stored shortcuts conflict.
  const conflicted = await createRouter({
    storedOptions: {
      voiceId: "af_bella",
      useGpu: true,
      keyboardShortcutsEnabled: true,
      shortcutSlow: "d",
      shortcutFast: "d"
    }
  });
  const disableConflicted = await conflicted.request({ type: "saveOptions", options: { keyboardShortcutsEnabled: false } });
  assert.equal(disableConflicted.ok, true);
  assert.equal(conflicted.getSavedOptions().voiceId, "af_bella");
  assert.equal(conflicted.getSavedOptions().useGpu, true);
  assert.equal(conflicted.getSavedOptions().keyboardShortcutsEnabled, false);

  const reenableConflicted = await conflicted.request({ type: "saveOptions", options: { keyboardShortcutsEnabled: true } });
  assert.equal(reenableConflicted.ok, false);
  assert.match(reenableConflicted.error, /assigned to multiple actions/);
});

test("background deduplicates concurrent offscreen creation and routes voice, tab, and diagnostic requests", async () => {
  const bg = await createRouter();
  const release = bg.holdOffscreenCreate();

  const warm = bg.request({ type: "warm" });
  const status = bg.request({ type: "voiceStatus" });
  release();
  const [warmRes, statusRes] = await Promise.all([warm, status]);

  assert.equal(bg.getOffscreenCreates(), 1);
  assert.equal(warmRes.ok, true);
  assert.equal(warmRes.result.echoed, "warm");
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.state.echoed, "status");

  assert.equal(bg.router.onMessage({ target: "voice-engine", type: "warm" }, {}, () => {}), false);

  const muted = await bg.request({ type: "tabAudioState" }, { tab: { mutedInfo: { muted: true, reason: "user" } } });
  assert.deepEqual(muted, { ok: true, muted: true, reason: "user" });

  const diag = await bg.request({ type: "clientDiagnostic", payload: { text: "private" } });
  assert.deepEqual(diag, { ok: true, diagnostic: { stored: false } });

  const unknown = await bg.request({ type: "doesNotExist" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Unknown extension message/);

  bg.router.onStorageChanged({ options: { newValue: { preemptiveGeneration: false } } }, "sync");
  bg.router.onStorageChanged({ options: { newValue: { useGpu: false } } }, "sync");
  bg.router.onStorageChanged({ options: { newValue: { useGpu: false } } }, "local");
  assert.deepEqual(
    bg.forwarded.filter(msg => msg.type === "configure"),
    [
      { target: "voice-engine", type: "configure", options: { useGpu: true, preemptiveGeneration: false } },
      { target: "voice-engine", type: "configure", options: { useGpu: false, preemptiveGeneration: true } }
    ]
  );
});

test("background reports a clear error when chrome.offscreen is unavailable", async () => {
  const bg = await createRouter({ hasOffscreenApi: false });
  const res = await bg.request({ type: "warm" });
  assert.equal(res.ok, false);
  assert.match(res.error, /does not support offline voices/);
});

test("playback announcements reach only the originating tab and carry no page content", async () => {
  const { createBackgroundRouter } = await import("../../../extension/background-router.mjs");
  const calls = [];
  const router = createBackgroundRouter({ chrome: { tabs: { async sendMessage(...args) { calls.push(args); } } } });
  const claim = { type: "readerStarted", sessionId: "reading", startedAt: 123 };
  await router.handleMessage({ ...claim, text: "private", tabId: 99 }, { tab: { id: 8 } });
  await router.handleMessage(claim, {});
  assert.deepEqual(calls, [[8, claim]]);
});
