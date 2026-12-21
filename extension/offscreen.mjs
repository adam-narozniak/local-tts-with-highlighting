import { BrowserModelStore } from "./browser-model-store.mjs";

let nextId = 0, lastProgress = 0, settingsRevision = 0;
let preemptiveGeneration = true;
let context = createContext(false);
let removal = null;
const store = new BrowserModelStore({ onProgress(state) {
  if (Date.now() - lastProgress < 300 && state.phase === "downloading") return;
  lastProgress = Date.now();
  chrome.runtime.sendMessage({ target: "voice-status", state }).catch(() => {});
} });

function createContext(useGpu) {
  return { useGpu, pending: new Map(), worker: null, loading: null, device: null, error: "", synthesisRequests: 0 };
}

function applyOptions(options = {}) {
  preemptiveGeneration = options.preemptiveGeneration !== false;
  const useGpu = options.useGpu === true;
  if (useGpu === context.useGpu) return;
  stopWorker(context, "Voice settings changed. Please retry.");
  context = createContext(useGpu);
}

async function refreshOptions() {
  const revision = settingsRevision;
  // Offscreen documents expose runtime only; storage is owned by background.
  const response = await chrome.runtime.sendMessage({ type: "getOptions" });
  if (!response?.ok) throw new Error(response?.error || "Could not read voice settings.");
  if (revision === settingsRevision) applyOptions(response.options);
}

function assertCurrent(ctx) {
  if (ctx !== context) throw new Error("Voice settings changed. Please retry.");
}

function stopWorker(ctx, reason = "Voice preparation was cancelled.") {
  clearTimeout(ctx.idleTimer);
  ctx.worker?.terminate(); ctx.worker = null; ctx.device = null; ctx.loading = null;
  for (const request of ctx.pending.values()) request.reject(new Error(reason));
  ctx.pending.clear();
}

function scheduleIdle(ctx) {
  clearTimeout(ctx.idleTimer);
  if (!ctx.pending.size) ctx.idleTimer = setTimeout(() => stopWorker(ctx), 3 * 60 * 1000);
}

function startWorker(ctx) {
  const device = ctx.useGpu && !ctx.forceCpu ? "webgpu" : "wasm";
  const worker = ctx.worker = new Worker(`${chrome.runtime.getURL("kokoro-worker.bundle.mjs")}?device=${device}`, { type: "module" });
  worker.onmessage = ({ data }) => {
    if (ctx.worker !== worker) return;
    const request = ctx.pending.get(data.requestId);
    if (!request) return;
    if (!data.ok && data.retryOnCpu && device === "webgpu") {
      restartOnCpu(ctx);
      return;
    }
    ctx.pending.delete(data.requestId);
    if (data.ok) {
      ctx.device = data.result.device || data.result.metadata?.device || "wasm";
      request.resolve(data.result);
    } else request.reject(new Error(data.error));
    scheduleIdle(ctx);
  };
  worker.onerror = event => {
    if (ctx.worker !== worker) return;
    if (device === "webgpu") restartOnCpu(ctx);
    else stopWorker(ctx, event.message || "The voice engine stopped. Please retry.");
  };
  worker.onmessageerror = () => { if (ctx.worker === worker) stopWorker(ctx, "The voice engine returned an unreadable response."); };
}

function restartOnCpu(ctx) {
  // Transformers' initialization/inference chains retain rejected GPU promises.
  // A fresh worker resets those chains and releases GPU resources. Preserve and
  // replay outstanding requests in order; callers still await their original IDs.
  ctx.worker?.terminate(); ctx.worker = null; ctx.device = null; ctx.forceCpu = true;
  try {
    startWorker(ctx);
    for (const request of ctx.pending.values()) ctx.worker.postMessage(request.message);
  } catch (error) { stopWorker(ctx, error.message); }
}

function requestWorker(ctx, type, payload = {}) {
  assertCurrent(ctx);
  clearTimeout(ctx.idleTimer);
  if (!ctx.worker) startWorker(ctx);
  const requestId = ++nextId, message = { requestId, type, payload };
  return new Promise((resolve, reject) => {
    ctx.pending.set(requestId, { resolve, reject, message });
    ctx.worker.postMessage(message);
  });
}

async function prepare(ctx) {
  assertCurrent(ctx);
  if (ctx.device) { scheduleIdle(ctx); return; }
  if (ctx.loading) return ctx.loading;
  ctx.error = "";
  const loading = (async () => {
    const state = await store.inspect();
    assertCurrent(ctx);
    if (state.phase !== "downloaded") throw new Error("Download the model in extension settings first.");
    await requestWorker(ctx, "warm");
  })().catch(error => {
    if (ctx === context) ctx.error = error.message;
    throw error;
  }).finally(() => { if (ctx.loading === loading) ctx.loading = null; });
  ctx.loading = loading;
  return loading;
}

async function handle(type, payload) {
  await refreshOptions();
  const ctx = context;
  await removal;
  assertCurrent(ctx);
  if (type === "status") {
    const state = store.state.phase === "error" ? store.state : await store.inspect();
    assertCurrent(ctx);
    if (state.phase === "downloaded" && ctx.error) {
      return { ...state, phase: "error", errorStage: "loading", error: ctx.error, useGpu: ctx.useGpu, device: ctx.device };
    }
    return { ...state, useGpu: ctx.useGpu, device: ctx.device,
      phase: state.phase === "downloaded" ? ctx.loading ? "loading" : ctx.device ? "ready" : "downloaded" : state.phase };
  }
  if (type === "download") {
    if (!store.task) {
      // A device switch during setup keeps the download and warms the latest worker.
      // Download and preparation failures are reported by their respective status.
      store.download().then(() => { if (!removal) return prepare(context); }).catch(() => {});
    }
    return store.state;
  }
  if (type === "cancel") { await store.cancel(); return handle("status"); }
  if (type === "remove") {
    // Replace the context as well as its worker: inspections and requests that
    // were already awaiting cache I/O must never restart a removed model.
    stopWorker(ctx);
    context = createContext(ctx.useGpu);
    removal = store.remove().finally(() => { removal = null; });
    await removal;
    return handle("status");
  }
  if (type === "warm") {
    if ((await store.inspect()).phase !== "downloaded") return { ready: false };
    await prepare(ctx); return { ready: true, device: ctx.device };
  }
  if (type === "synthesize" || type === "prepareSpeech") {
    const speculative = type === "prepareSpeech";
    if (speculative && !preemptiveGeneration) return { skipped: "disabled" };
    if (speculative && ctx.synthesisRequests) return { skipped: "busy" };
    ctx.synthesisRequests++;
    try {
      if (speculative && (await store.inspect()).phase !== "downloaded") return { skipped: "unavailable" };
      await prepare(ctx);
      // Play or an options update can arrive while inspecting/loading files.
      if (speculative && !preemptiveGeneration) return { skipped: "disabled" };
      if (speculative && ctx.synthesisRequests > 1) return { skipped: "busy" };
      const result = await requestWorker(ctx, "synthesize", payload);
      if (speculative && !preemptiveGeneration) return { skipped: "disabled" };
      const bytes = new Uint8Array(result.audioBuffer);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      return { ...result, audioBuffer: undefined, audioBase64: btoa(binary) };
    } finally { ctx.synthesisRequests--; }
  }
  throw new Error("Unknown voice request.");
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== "voice-engine" || sender.id !== chrome.runtime.id) return false;
  if (message.type === "configure") {
    settingsRevision++;
    applyOptions(message.options);
    respond({ ok: true });
    return false;
  }
  handle(message.type, message.payload).then(result => respond({ ok: true, result }))
    .catch(error => respond({ ok: false, error: error.message }));
  return true;
});

setInterval(() => {
  if (store.task || context.pending.size) chrome.runtime.sendMessage({ target: "voice-status" }).catch(() => {});
}, 20_000);
