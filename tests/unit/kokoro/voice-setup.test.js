const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom, flushPromises } = require("../../helpers/env");

test("voiceStatusText and voiceDownloadLabel reflect each setup phase", async () => {
  const { voiceStatusText, voiceDownloadLabel } = await import("../../../extension/voice-setup.mjs");
  assert.equal(voiceStatusText({ phase: "missing" }), "Download the model to start reading.");
  assert.equal(voiceStatusText({ phase: "downloading", completedBytes: 50_000_000, totalBytes: 354_000_000 }), "Downloading… 50 / 354 MB");
  assert.equal(voiceStatusText({ phase: "loading" }), "Preparing model…");
  assert.equal(voiceStatusText({ phase: "downloaded" }), "Model downloaded.");
  assert.equal(voiceStatusText({ phase: "ready", device: "webgpu" }), "Ready to read · GPU");
  assert.equal(voiceStatusText({ phase: "ready", device: "wasm", useGpu: true }), "Ready to read · CPU (GPU unavailable)");
  assert.equal(voiceStatusText({ phase: "ready", device: "wasm", useGpu: false }), "Ready to read · CPU");
  assert.equal(voiceStatusText({ phase: "error", error: "Network failed" }), "Network failed");

  assert.equal(voiceDownloadLabel({ phase: "missing", completedBytes: 0, totalBytes: 354_000_000 }), "Download model · 354 MB");
  assert.equal(voiceDownloadLabel({ phase: "error", completedBytes: 0, totalBytes: 354_000_000 }), "Retry download");
});

test("saved models go straight to synthesis without opening a dialog or polling for warmup", async () => {
  const { ensureOfflineVoice } = await import("../../../extension/voice-setup.mjs");
  for (const state of [
    { phase: "ready" }, { phase: "downloaded" }, { phase: "loading" },
    { phase: "error", errorStage: "loading", error: "Worker stopped" }
  ]) {
    const calls = [];
    assert.equal(await ensureOfflineVoice(async message => {
      calls.push(message.type);
      return { state };
    }), true);
    assert.deepEqual(calls, ["voiceStatus"]);
  }
});

test("cancelling while checking for saved files prevents playback and setup", async () => {
  const { ensureOfflineVoice } = await import("../../../extension/voice-setup.mjs");
  const controller = new AbortController();
  const result = ensureOfflineVoice(async () => ({ state: { phase: "loading" } }), { signal: controller.signal });
  controller.abort();
  assert.equal(await result, false);
  assert.equal(
    await ensureOfflineVoice(async () => ({ state: { phase: "missing" } }), { signal: controller.signal }),
    false
  );
});

function setupDownloadDialog(t) {
  const { document } = withDom(t, "<!doctype html><html><body></body></html>");

  // Patch shadow host dialog methods missing from linkedom.
  const shadows = [];
  const origAttachShadow = document.createElement("div").constructor.prototype.attachShadow;
  t.after(() => { document.createElement("div").constructor.prototype.attachShadow = origAttachShadow; });
  document.createElement("div").constructor.prototype.attachShadow = function (init) {
    const shadow = origAttachShadow.call(this, init);
    shadows.push(shadow);
    return shadow;
  };
  const dialogProto = document.createElement("dialog").constructor.prototype;
  const origShowModal = dialogProto.showModal;
  const origClose = dialogProto.close;
  dialogProto.showModal = function () { this.open = true; };
  dialogProto.close = function () { this.open = false; };
  t.after(() => { dialogProto.showModal = origShowModal; dialogProto.close = origClose; });

  t.mock.timers.enable({ apis: ["setTimeout"] });
  return () => shadows.at(-1);
}

test("the one-time prompt requires a click, shows download progress and closes before warmup finishes", async t => {
  const { ensureOfflineVoice } = await import("../../../extension/voice-setup.mjs");
  const getDialog = setupDownloadDialog(t);
  let phase = "missing";
  const calls = [];
  const sendMessage = async msg => {
    calls.push(msg.type);
    if (msg.type === "voiceDownload") phase = "downloading";
    return { state: { phase, completedBytes: phase === "missing" ? 0 : 177_000_000, totalBytes: 354_000_000 } };
  };

  const flow = ensureOfflineVoice(sendMessage);
  await flushPromises();
  const shadow = getDialog();
  const dialog = shadow.querySelector("dialog");
  assert.equal(dialog.open, true);
  assert.match(shadow.querySelector("h2").textContent, /one-time model download/i);
  assert.match(shadow.querySelector("#voice-description").textContent, /without seeing this prompt again/i);
  assert.equal(shadow.querySelector(".primary").textContent, "Download model · 354 MB");
  assert.deepEqual(calls, ["voiceStatus"]);
  await shadow.querySelector(".primary").onclick();
  assert.equal(shadow.querySelector(".primary").hidden, true);
  assert.equal(shadow.querySelector("progress").value, 0.5);
  assert.equal(shadow.querySelector(".cancel").textContent, "Cancel reading");
  phase = "loading";
  t.mock.timers.tick(500);
  assert.equal(await flow, true);
  assert.equal(dialog.open, false);
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ["voiceStatus", "voiceDownload", "voiceStatus"]);
});

test("a failed file download can be retried and completion dismisses the prompt immediately", async t => {
  const { ensureOfflineVoice } = await import("../../../extension/voice-setup.mjs");
  const getDialog = setupDownloadDialog(t);
  const flow = ensureOfflineVoice(async ({ type }) => ({
    state: type === "voiceDownload" ? { phase: "downloaded" } : { phase: "error", error: "Verification failed" }
  }));
  await flushPromises();
  const shadow = getDialog();
  assert.equal(shadow.querySelector("[role=status]").textContent, "Verification failed");
  assert.equal(shadow.querySelector(".primary").textContent, "Retry download");
  await shadow.querySelector(".primary").onclick();
  assert.equal(await flow, true);
  assert.equal(shadow.querySelector("dialog").open, false);
});

test("a status check from before the click cannot reopen the download action", async t => {
  const { ensureOfflineVoice } = await import("../../../extension/voice-setup.mjs");
  const getDialog = setupDownloadDialog(t);
  const missing = { state: { phase: "missing", completedBytes: 0, totalBytes: 100 } };
  let finishPoll;
  const pending = new Promise(resolve => { finishPoll = resolve; });
  let checks = 0;
  const controller = new AbortController();
  const flow = ensureOfflineVoice(async ({ type }) => {
    if (type === "voiceDownload") return { state: { phase: "downloading", completedBytes: 10, totalBytes: 100 } };
    return ++checks === 1 ? missing : pending;
  }, { signal: controller.signal });
  await flushPromises();
  t.mock.timers.tick(500);
  assert.equal(checks, 2);
  const button = getDialog().querySelector(".primary");
  await button.onclick();
  finishPoll(missing);
  await flushPromises();
  assert.equal(button.hidden, true);
  controller.abort();
  assert.equal(await flow, false);
});

test("stopping while a shared download is running closes the prompt and leaves the download alone", async t => {
  const { ensureOfflineVoice } = await import("../../../extension/voice-setup.mjs");
  const getDialog = setupDownloadDialog(t);
  const calls = [];
  const abortController = new AbortController();
  const cancelled = ensureOfflineVoice(async ({ type }) => {
    calls.push(type);
    return { state: { phase: "downloading", completedBytes: 25, totalBytes: 100 } };
  }, { signal: abortController.signal });
  await flushPromises();
  abortController.abort();
  assert.equal(await cancelled, false);
  assert.equal(getDialog().querySelector("dialog").open, false);
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, ["voiceStatus"]);
});
