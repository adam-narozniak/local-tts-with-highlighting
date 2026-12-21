const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom, withGlobals, freshImport, flushPromises } = require("../../helpers/env");
const localStorageArea = require("../../helpers/local-storage");

require("../../../extension/config.js");
require("../../../extension/site-plugins");

const row = `<div class="TimelineItem">
  <a class="TimelineItem-avatar"></a>
  <div class="markdown-body">Review this change.</div>
  <button>Reply</button>
</div>`;

async function openPage(t, { delayCatalog = false, disabled = false, responses = {}, local = localStorageArea() } = {}) {
  const { document, window: dom } = withDom(t, `<html><body>${row}${row}</body></html>`, {
    url: "https://github.com/example/project/pull/42"
  });
  const intervals = new Map(), timeouts = new Set(), frames = new Set();
  const window = Object.assign(new EventTarget(), {
    setInterval(fn, ms) { intervals.set(fn, ms); return fn; },
    clearInterval(fn) { intervals.delete(fn); },
    setTimeout(fn) { timeouts.add(fn); return fn; },
    clearTimeout(fn) { timeouts.delete(fn); },
    requestAnimationFrame(fn) { frames.add(fn); return fn; },
    cancelAnimationFrame(fn) { frames.delete(fn); }
  });
  const requests = [];
  let finishCatalog;
  const runtime = {
    id: disabled ? undefined : "test",
    onMessage: { addListener() {} },
    sendMessage({ type }, respond) {
      requests.push(type);
      if (type === "models" && delayCatalog) {
        finishCatalog = () => respond({ ok: true, catalog: { models: [] } });
        return;
      }
      respond({ ok: true, options: {}, catalog: { models: [] }, ...responses[type] });
    }
  };
  withGlobals(t, {
    chrome: { runtime, storage: { local } }, LocalTtsReadRequest: undefined,
    LocalTtsStartAutomaticPlay: undefined, window, MutationObserver: dom.MutationObserver
  });
  await freshImport(__dirname, "../../../extension/content.mjs");
  globalThis.LocalTtsStartAutomaticPlay?.();
  await flushPromises();
  return { window, document, runtime, requests, intervals, timeouts, frames, finishCatalog };
}

test("losing the extension context before startup leaves no controls or timers", async t => {
  const { document, requests, intervals } = await openPage(t, { disabled: true });
  assert.equal(intervals.size, 0);
  assert.equal(requests.length, 0);
  assert.equal(globalThis.LocalTtsReadRequest, undefined);
  assert.equal(document.querySelectorAll(".local-tts-panel, .local-tts-message-toolbar").length, 0);
});

test("a late site-rule lookup cannot restart discovery after the extension is disabled", async t => {
  const local = localStorageArea();
  let finish;
  local.get = () => new Promise(resolve => { finish = resolve; });
  const { window, document, runtime, requests, intervals } = await openPage(t, { local });
  delete runtime.id;
  window.dispatchEvent(new Event("focus"));
  finish({});
  await flushPromises();
  assert.equal(intervals.size, 0);
  assert.equal(requests.length, 0);
  assert.equal(document.querySelector(".local-tts-message-button"), null);
  assert.equal(globalThis.LocalTtsReadRequest, undefined);
});

test("returning to a disabled reader removes buttons and stops discovery, including pending work", async t => {
  const { window, document, runtime, requests, intervals, timeouts, frames } = await openPage(t);
  const buttons = ".local-tts-message-button";
  assert.equal(document.querySelectorAll(buttons).length, 2);
  const first = document.querySelector(".TimelineItem");
  first.remove();
  window.dispatchEvent(new Event("resize"));
  await flushPromises();
  assert.ok(timeouts.size && frames.size);

  const requestCount = requests.length;
  delete runtime.id;
  window.dispatchEvent(new Event("focus"));
  document.body.append(first);
  document.body.insertAdjacentHTML("beforeend", row);
  location.pathname = "/example/project/pull/43";
  window.dispatchEvent(new Event("popstate"));
  window.dispatchEvent(new Event("resize"));
  await flushPromises();
  assert.equal(document.querySelector(".local-tts-message-toolbar, .local-tts-message-host, .local-tts-panel, [data-local-tts-message-id]"), null);
  assert.equal(document.querySelectorAll("button").length, 3, "the site's Reply buttons stay intact");
  assert.equal(globalThis.LocalTtsReadRequest, undefined);
  assert.equal(requests.length, requestCount);
  assert.equal(intervals.size + timeouts.size + frames.size, 0);
});

test("an idle tab detects a lost extension context without messaging Chrome or reviving late controls", async t => {
  const { runtime, document, requests, intervals, finishCatalog } = await openPage(t, { delayCatalog: true });
  const tick = () => {
    for (const [fn, ms] of intervals) if (ms <= 1000) fn();
  };
  const requestCount = requests.length;
  tick();
  assert.equal(requests.length, requestCount);
  assert.equal(document.querySelector(".local-tts-panel"), null, "the player is created on demand");
  delete runtime.id;
  tick();
  finishCatalog();
  await flushPromises();
  assert.equal(document.querySelector(".local-tts-panel, .local-tts-message-toolbar"), null);
  assert.equal(intervals.size, 0);
  assert.equal(requests.length, requestCount);
});

for (const developerMode of [false, true]) {
  test(`disabling during decoding prevents late playback and highlights with Developer mode ${developerMode ? "on" : "off"}`, async t => {
    if (developerMode) t.mock.method(console, "info", () => {});
    const { CATALOG } = await import("../../../extension/kokoro-assets.mjs");
    const { window, document, runtime } = await openPage(t, { responses: {
      getOptions: { options: { developerMode, autoFollow: false, preemptiveGeneration: false } },
      models: { catalog: CATALOG },
      voiceStatus: { state: { phase: "ready" } },
      synthesizeReader: { audioBase64: "AAAA" }
    } });
    let finishDecoding, resumed = false;
    window.AudioContext = class {
      decodeAudioData() { return new Promise(resolve => { finishDecoding = resolve; }); }
      resume() { resumed = true; }
      close() {}
    };
    document.querySelector(".local-tts-message-button").click();
    await flushPromises();
    assert.equal(typeof finishDecoding, "function");
    delete runtime.id;
    finishDecoding({ duration: 1 });
    await flushPromises();
    assert.equal(resumed, false);
    assert.equal(document.querySelectorAll(".local-tts-panel, .local-tts-word, .local-tts-message-toolbar").length, 0);
  });
}
