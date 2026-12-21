const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom, withGlobals, freshImport, flushPromises } = require("../../helpers/env");
const localStorageArea = require("../../helpers/local-storage");
require("../../../extension/config.js");
require("../../../extension/site-plugins");
require("../../../extension/site-plugins/selection");

async function setup(t, { enabled = false, delayCatalog = false, beforeIdle = false } = {}) {
  const { CATALOG } = await import("../../../extension/kokoro-assets.mjs");
  const { setSiteMode, setSiteListed } = await import("../../../extension/site-rules.mjs");
  const local = localStorageArea();
  const allow = listed => setSiteListed(local, "whitelist", "claude.ai", listed);
  await setSiteMode(local, "whitelist");
  if (enabled) await allow(true);

  const { document, window } = withDom(t,
    '<html><body><main data-testid="assistant-message"><p>Skip. Read this. End.</p></main></body></html>',
    { url: "https://claude.ai/chat/test" });
  document.querySelector("main").getBoundingClientRect = () => ({ top: 5, bottom: 25, height: 20 });
  const button = () => document.querySelector(".local-tts-message-button");
  const active = () => document.querySelector(".local-tts-word.is-current")?.textContent;
  const requests = [];
  let observerCount = 0, polls = 0, playing, releaseCatalog, updateOptions;
  const responses = {
    getOptions: { options: { autoFollow: false } }, models: { catalog: CATALOG },
    voiceStatus: { state: { phase: "ready" } }, synthesizeReader: { audioBase64: "AAAA" },
    prepareReader: { skipped: "unavailable" }
  };
  withGlobals(t, {
    Range: { START_TO_START: 0, END_TO_END: 2 },
    LocalTtsReadRequest: undefined,
    LocalTtsStartAutomaticPlay: undefined,
    chrome: {
      runtime: {
        id: "test",
        onMessage: { addListener() {} },
        sendMessage(message, callback) {
          requests.push(message);
          const respond = () => callback({ ok: true, ...responses[message.type] });
          if (delayCatalog && message.type === "models") releaseCatalog = respond;
          else respond();
        }
      },
      storage: { local, onChanged: { addListener(listener) { updateOptions = listener; } } }
    },
    MutationObserver: class {
      observe() { observerCount++; }
      disconnect() { observerCount--; }
      takeRecords() { return []; }
    },
    window: {
      addEventListener() {}, removeEventListener() {},
      // The extension context check is independent of site audio polling.
      setInterval(fn, ms) { if (ms === 5000) polls++; return ms; },
      clearInterval(ms) { if (ms === 5000) polls--; },
      requestAnimationFrame: () => 1, cancelAnimationFrame() {},
      clearTimeout, setTimeout, innerWidth: 1024, innerHeight: 768,
      AudioContext: class {
        currentTime = 0;
        async resume() {}
        async decodeAudioData() { return { duration: 1 }; }
        createBufferSource() {
          return { playbackRate: {}, connect() {}, disconnect() {}, start() { playing = this; }, stop() { playing = null; } };
        }
      }
    }
  });
  await freshImport(__dirname, "../../../extension/content.mjs");
  await flushPromises();
  async function startAutomaticPlay() {
    globalThis.LocalTtsStartAutomaticPlay();
    await flushPromises();
  }
  if (!beforeIdle) await startAutomaticPlay();

  function selectText() {
    const node = document.querySelector("p").firstChild;
    const range = {
      startContainer: node, startOffset: 6, endContainer: node, endOffset: 16,
      commonAncestorContainer: node, compareBoundaryPoints: () => 0
    };
    document.getSelection = () => ({ rangeCount: 1, getRangeAt: () => range, removeAllRanges() {} });
    globalThis.LocalTtsReadRequest({ kind: "selection", range, url: location.href });
  }
  function pressLatest() {
    const key = new window.Event("keydown", { bubbles: true, cancelable: true });
    key.key = "l";
    document.body.dispatchEvent(key);
    return key.defaultPrevented;
  }
  return {
    document, allow, selectText, button, active, pressLatest, requests, startAutomaticPlay,
    releaseCatalog: () => releaseCatalog(), end: () => playing.onended(),
    changeVoice: () => updateOptions({ options: { newValue: { voiceId: "af_bella", autoFollow: false } } }, "sync"),
    changeCodeBehavior: codeBehavior => updateOptions({ options: { newValue: { codeBehavior, autoFollow: false } } }, "sync"),
    watching: () => [observerCount, polls],
    calls: type => requests.filter(m => m.type === type).map(m => m.payload?.text)
  };
}

test("excluded sites stay idle, and rules control discovery, preparation, shortcuts and item playback live", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ctx = await setup(t);
  assert.deepEqual(ctx.requests, []);
  assert.deepEqual(ctx.watching(), [0, 0]);
  assert.equal(ctx.document.querySelector(".local-tts-panel,[data-local-tts-message-id]"), null);
  assert.equal(ctx.pressLatest(), false);

  await ctx.allow(true);
  await flushPromises();
  assert.ok(ctx.button());
  assert.deepEqual(ctx.watching(), [1, 1]);
  await ctx.allow(false);
  t.mock.timers.tick(1000);
  await flushPromises();
  assert.deepEqual(ctx.calls("prepareReader"), []);
  assert.equal(ctx.document.querySelector(".local-tts-message-button,[data-local-tts-message-id]"), null);
  assert.deepEqual(ctx.watching(), [0, 0]);
  ctx.changeVoice();
  assert.equal(ctx.calls("warm").length, 1);
  assert.equal(ctx.pressLatest(), false);

  await ctx.allow(true);
  await flushPromises();
  assert.deepEqual(ctx.watching(), [1, 1]);
  assert.equal(ctx.document.querySelectorAll(".local-tts-message-button").length, 1);
  t.mock.timers.tick(350);
  await flushPromises();
  assert.deepEqual(ctx.calls("prepareReader"), ["Skip."]);
  const oldButton = ctx.button();
  oldButton.click();
  await flushPromises();
  assert.equal(ctx.active(), "Skip");
  const copy = ctx.document.querySelector("main").cloneNode(true);
  ctx.document.body.append(copy);
  await ctx.allow(false);
  assert.equal(ctx.active(), undefined);
  assert.equal(copy.querySelectorAll(".local-tts-word").length, 0);
  assert.equal(ctx.document.querySelectorAll("[data-local-tts-message-id]").length, 0);
  assert.equal(ctx.document.querySelector(".local-tts-panel").hidden, true);
  const count = ctx.requests.length;
  oldButton.click();
  assert.equal(ctx.pressLatest(), false);
  await flushPromises();
  assert.equal(ctx.requests.length, count);
});

test("changing code reading moves Play on an open answer only while the site is enabled", async t => {
  const ctx = await setup(t, { enabled: true, beforeIdle: true });
  const { document } = ctx;
  document.querySelector("main").innerHTML = "<pre><code>count = 1</code></pre><p>Explanation.</p>";
  const frames = [];
  window.requestAnimationFrame = callback => frames.push(callback);
  withGlobals(t, { getComputedStyle: () => ({ position: "static", overflowX: "visible" }) });
  let measured;
  document.createRange = () => ({
    setStart(node) { measured = node; }, setEnd() {}, detach() {},
    getClientRects: () => [{ left: 100, top: 40, height: 20, width: 8 }]
  });
  function expectAnchor(selector) {
    assert.equal(frames.length, 1, "Play should update on the next frame");
    frames.shift()();
    assert.equal(measured, document.querySelector(selector).firstChild);
  }
  await ctx.startAutomaticPlay();
  expectAnchor("p");
  ctx.changeCodeBehavior("include");
  expectAnchor("code");
  ctx.changeCodeBehavior("skip");
  expectAnchor("p");
  ctx.changeCodeBehavior("skip");
  assert.equal(frames.length, 0);

  await ctx.allow(false);
  ctx.changeCodeBehavior("include");
  assert.equal(frames.length, 0);
});

test("a cached message cannot restore a retired Play button after a site change", async t => {
  const ctx = await setup(t, { enabled: true });
  const message = ctx.document.querySelector("main");
  const retired = ctx.button();
  message.remove();
  await ctx.allow(false);
  ctx.document.body.append(message);
  assert.ok(!ctx.button());
  assert.equal(message.classList.contains("local-tts-message-host"), false);
  await ctx.allow(true);
  assert.ok(ctx.button());
  retired.click();
  await flushPromises();
  assert.equal(ctx.calls("voiceStatus").length, 0);
  await ctx.allow(false);
});

test("Read selection works when blocked and keeps its queue and highlights through live site changes", async t => {
  const ctx = await setup(t);
  ctx.selectText();
  await flushPromises();
  assert.equal(ctx.active(), "Read");
  assert.deepEqual(ctx.watching(), [1, 0], "only the active selection watches its source");
  await ctx.allow(true);
  assert.ok(ctx.button());
  await ctx.allow(false);
  assert.equal(ctx.button(), null);
  assert.equal(ctx.active(), "Read");
  assert.deepEqual(ctx.watching(), [1, 0]);
  ctx.end();
  await flushPromises();
  assert.deepEqual(ctx.watching(), [0, 0]);
  assert.equal(ctx.active(), undefined);
  assert.deepEqual(ctx.calls("synthesizeReader"), ["Read this."]);
  assert.deepEqual(ctx.calls("prepareReader"), []);
});

test("a selection before document_idle stays isolated until the manifest starts site rules", async t => {
  const ctx = await setup(t, { enabled: true, beforeIdle: true });
  ctx.selectText();
  await flushPromises();
  assert.equal(ctx.active(), "Read");
  assert.deepEqual(ctx.watching(), [1, 0], "only the active selection watches its source");
  assert.equal(ctx.button(), null);
  await freshImport(__dirname, "../../../extension/content.mjs");
  await ctx.startAutomaticPlay();
  assert.equal(ctx.active(), "Read");
  assert.ok(ctx.button());
  assert.deepEqual(ctx.watching(), [2, 1], "the manifest adds discovery and audio polling");
  await ctx.allow(false);
  assert.equal(ctx.active(), "Read");
  ctx.end();
  await flushPromises();
  assert.deepEqual(ctx.watching(), [0, 0]);
  assert.deepEqual(ctx.calls("synthesizeReader"), ["Read this."]);
});

test("a block during startup supersedes the pending catalog load", async t => {
  const ctx = await setup(t, { enabled: true, delayCatalog: true });
  await ctx.allow(false);
  ctx.releaseCatalog();
  await flushPromises();
  assert.deepEqual(ctx.watching(), [0, 0]);
  assert.deepEqual(ctx.calls("warm"), []);
  assert.equal(ctx.button(), null);
});

test("a block while loading the catalog preserves a selection requested before its queue exists", async t => {
  const ctx = await setup(t, { enabled: true, delayCatalog: true });
  ctx.selectText();
  await ctx.allow(false);
  ctx.releaseCatalog();
  await flushPromises();
  assert.equal(ctx.button(), null);
  assert.equal(ctx.active(), "Read");
  assert.deepEqual(ctx.calls("synthesizeReader"), ["Read this."]);
  ctx.end();
  await flushPromises();
});
