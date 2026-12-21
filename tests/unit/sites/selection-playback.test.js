const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom, withGlobals, flushPromises } = require("../../helpers/env");

require("../../../extension/config.js");
require("../../../extension/site-plugins");
require("../../../extension/site-plugins/selection");

test("on-demand reading uses a fixed queue, restores the page and reuses only matching audio", async t => {
  const { CATALOG } = await import("../../../extension/kokoro-assets.mjs");
  const { document } = withDom(t, "<html><body><main><p>Skip. Read this.</p><p>Last word. Skip.</p></main></body></html>", {
    url: "https://example.org/article"
  });
  const first = document.querySelector("p").firstChild;
  const last = document.querySelector("p:last-child").firstChild;
  const range = {
    startContainer: first, startOffset: 6, endContainer: last, endOffset: 10,
    commonAncestorContainer: document.querySelector("main"),
    compareBoundaryPoints: () => 0
  };
  let selected = range;
  document.getSelection = () => ({
    rangeCount: selected ? 1 : 0, getRangeAt: () => selected, removeAllRanges: () => { selected = null; }
  });

  // Exercise the real playback and highlighting controllers with a manual audio clock.
  let playing, optionsChanged, reportLoading, finishSynthesis, checkContext, closed = false;
  const requests = [];
  const responses = {
    getOptions: { options: { autoFollow: false } }, models: { catalog: CATALOG }, warm: {},
    voiceStatus: { state: { phase: "ready" } }, synthesizeReader: { audioBase64: "AAAA" }
  };
  withGlobals(t, {
    MutationObserver: document.defaultView.MutationObserver,
    Range: { START_TO_START: 0, END_TO_END: 2 },
    LocalTtsPendingRequest: { kind: "selection", range, url: location.href }, LocalTtsReadRequest: undefined, LocalTtsStartAutomaticPlay: undefined,
    chrome: {
      runtime: { id: "test", onMessage: { addListener() {} }, sendMessage(message, respond) {
        requests.push(message);
        if (message.type === "voiceStatus" && !reportLoading) {
          reportLoading = () => respond({ ok: true, state: { phase: "loading" } });
          return;
        }
        if (message.type === "synthesizeReader" && !finishSynthesis) {
          finishSynthesis = () => respond({ ok: true, ...responses.synthesizeReader });
          return;
        }
        respond({ ok: true, ...responses[message.type] });
      } },
      storage: { onChanged: { addListener(fn) { optionsChanged = fn; } } }
    },
    window: {
      addEventListener() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
      setInterval(fn) { checkContext = fn; return 1; }, clearInterval() { checkContext = null; },
      clearTimeout, setTimeout, innerWidth: 1024, innerHeight: 768,
      AudioContext: class {
        currentTime = 0;
        async resume() {}
        async close() { closed = true; }
        async decodeAudioData() { return { duration: 1 }; }
        createBufferSource() {
          return { playbackRate: {}, connect() {}, disconnect() {}, start() { playing = this; }, stop() {} };
        }
      }
    }
  });
  window.parent = window;
  await import("../../../extension/content.mjs");
  await flushPromises();
  const panel = document.querySelector(".local-tts-panel");
  const active = () => document.querySelector(".local-tts-word.is-current")?.textContent;
  const spoken = () => requests.filter(m => m.type === "synthesizeReader").map(m => m.payload.text);
  const toggle = panel.querySelector('[data-action="pause"]');
  assert.equal(panel.hidden, false);
  assert.equal(panel.getAttribute("aria-busy"), "true");
  assert.equal(panel.querySelector(".local-tts-status").textContent, "Preparing audio queue...");
  assert.equal(toggle.dataset.localTtsIcon, "loading");
  assert.equal(panel.querySelector(".local-tts-word-progress").textContent, "0 / 4 words");
  reportLoading();
  await flushPromises();
  assert.equal(toggle.dataset.localTtsIcon, "loading");
  assert.equal(panel.getAttribute("aria-busy"), "true");
  assert.equal(playing, undefined);
  finishSynthesis();
  await flushPromises();
  assert.equal(toggle.dataset.localTtsIcon, "pause");
  assert.equal(active(), "Read");
  assert.deepEqual(spoken(), ["Read this.", "Last word."]);
  assert.equal(selected, null);
  document.querySelector("main").append("A later site update.");
  playing.onended();
  await flushPromises();
  assert.equal(active(), "Last");
  playing.onended();
  await flushPromises();
  assert.equal(panel.hidden, true);
  assert.equal(document.querySelector(".local-tts-word"), null);
  assert.equal(document.querySelector("p").firstChild, first);
  assert.equal(document.querySelector("p:last-child").firstChild, last);

  selected = range;
  globalThis.LocalTtsReadRequest({ kind: "selection", range, url: location.href });
  await flushPromises();
  assert.equal(active(), "Read");
  assert.deepEqual(spoken(), ["Read this.", "Last word."]);
  assert.equal(document.querySelectorAll(".local-tts-panel").length, 1);
  playing.onended();
  await flushPromises();
  playing.onended();
  await flushPromises();
  optionsChanged({ options: { newValue: { autoFollow: false, voiceId: "af_heart" } } }, "sync");
  assert.deepEqual(requests.map(m => m.type), [
    "getOptions", "models", "warm", "voiceStatus", "synthesizeReader", "synthesizeReader", "voiceStatus"
  ]);

  selected = range;
  globalThis.LocalTtsReadRequest({ kind: "selection", range, url: location.href });
  await flushPromises();
  assert.equal(active(), "Read");
  // A framework can copy a highlighted paragraph before the reader shuts down.
  const copy = document.querySelector("p").cloneNode(true);
  copy.querySelector(".is-current").textContent = "Edited";
  document.querySelector("main").append(copy);
  delete chrome.runtime.id;
  checkContext();
  await flushPromises();
  assert.equal(checkContext, null);
  assert.equal(closed, true);
  assert.equal(globalThis.LocalTtsReadRequest, undefined);
  assert.equal(document.querySelectorAll(".local-tts-panel, .local-tts-word").length, 0);
  assert.equal(document.querySelectorAll('[style*="--local-tts-"]').length, 0);
  assert.equal(copy.textContent, "Skip. Edited this.");
  assert.equal(document.querySelector("p").firstChild, first);
  assert.equal(document.querySelector("p:nth-child(2)").firstChild, last);
});
