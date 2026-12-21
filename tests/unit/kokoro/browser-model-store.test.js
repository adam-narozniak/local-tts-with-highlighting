const assert = require("node:assert/strict");
const test = require("node:test");
const { createHash } = require("node:crypto");

function memoryStorage({ onMatch } = {}) {
  const stores = new Map();
  return {
    async keys() { return [...stores.keys()]; },
    async delete(key) { return stores.delete(key); },
    async open(key) {
      if (!stores.has(key)) stores.set(key, new Map());
      const entries = stores.get(key);
      return {
        async match(key) {
          if (onMatch) await onMatch(key);
          return entries.get(key)?.clone();
        },
        async delete(key) { return entries.delete(key); },
        async put(key, response) { entries.set(key, response.clone()); }
      };
    }
  };
}
async function fixture(extra = {}) {
  const { BrowserModelStore } = await import("../../../extension/browser-model-store.mjs");
  const { MODEL_WEIGHTS } = await import("../../../extension/kokoro-assets.mjs");
  const files = ["model", "voice"].map((content, i) => ({
    ...(i ? { path: "voices/heart.bin" } : MODEL_WEIGHTS),
    size: content.length, sha256: createHash("sha256").update(content).digest("hex")
  }));
  let requests = [];
  const { onMatch, ...storeExtra } = extra;
  const storage = memoryStorage({ onMatch });
  const store = new BrowserModelStore({
    origin: "chrome-extension://test", storage, files,
    fetchFile: async (url, options) => {
      requests.push({ url, options });
      return new Response(url.includes("voices") ? "voice" : "model");
    }, ...storeExtra
  });
  return { store, storage, files, requests };
}

test("offline setup is explicit, deduplicated, and reused by a new engine instance", async () => {
  const { store, storage, requests, files } = await fixture();
  assert.equal((await store.inspect()).phase, "missing");
  assert.equal(requests.length, 0);
  const first = store.download();
  assert.equal(first, store.download());
  await first;
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ url, options }) => !url.includes("/main/") && options.cache === "no-store" && options.credentials === "omit"));
  const { BrowserModelStore } = await import("../../../extension/browser-model-store.mjs");
  const next = new BrowserModelStore({ storage, files, origin: "chrome-extension://test", fetchFile: () => { throw new Error("Offline"); } });
  assert.equal((await next.inspect()).phase, "downloaded");
  await next.download();
  assert.equal((await next.inspect()).phase, "downloaded");
});

for (const finishDownloadFirst of [false, true]) {
  test(`stale status inspection cannot overwrite a ${finishDownloadFirst ? "completed" : "running"} download`, async () => {
    let reachedInspection, releaseInspection, releaseFetch;
    const inspecting = new Promise(resolve => { reachedInspection = resolve; });
    const inspectionGate = new Promise(resolve => { releaseInspection = resolve; });
    const fetchGate = new Promise(resolve => { releaseFetch = resolve; });
    let pauseFirstRead = true;
    const { store } = await fixture({
      async onMatch() {
        if (pauseFirstRead) {
          pauseFirstRead = false;
          reachedInspection();
          await inspectionGate;
        }
      }
    });
    const fetchFile = store.fetchFile;
    store.fetchFile = async (...args) => { await fetchGate; return fetchFile(...args); };
    const inspection = store.inspect();
    await inspecting;
    const download = store.download();
    if (finishDownloadFirst) { releaseFetch(); await download; }
    releaseInspection();
    assert.equal((await inspection).phase, finishDownloadFirst ? "downloaded" : "downloading");
    releaseFetch();
    await download;
    assert.equal(store.state.phase, "downloaded");
    assert.equal(store.state.completedBytes, store.state.totalBytes);
  });
}

test("corrupt download never becomes ready; retry keeps already verified files", async () => {
  const { store, storage, files } = await fixture();
  let bad = true, requests = [];
  store.fetchFile = async url => {
    requests.push(url);
    return new Response(url.includes("voices") ? bad ? "wrong" : "voice" : "model");
  };
  await assert.rejects(store.download(), /verification/);
  assert.equal(store.state.phase, "error");
  assert.equal((await store.inspect()).completedBytes, files[0].size);
  bad = false;
  await store.download();
  assert.equal(requests.filter(url => url.endsWith("/onnx/model.onnx")).length, 1);
  assert.equal((await store.inspect()).phase, "downloaded");
  await storage.open("unrelated-extension-data");
  await store.remove();
  assert.equal((await store.inspect()).phase, "missing");
  assert.ok((await storage.keys()).includes("unrelated-extension-data"));
});

test("an interrupted download can be cancelled and retried", async () => {
  const { store } = await fixture();
  const normalFetch = store.fetchFile;
  let started;
  const fetching = new Promise(resolve => { started = resolve; });
  store.fetchFile = (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
    started();
  });
  const download = store.download();
  const rejection = assert.rejects(download, { name: "AbortError" });
  await fetching;
  await store.cancel();
  await rejection;
  assert.equal(store.state.phase, "missing");
  store.fetchFile = normalFetch;
  await store.download();
  assert.equal(store.state.phase, "downloaded");
});

test("an incomplete replacement preserves the previous model cache", async () => {
  const { store, storage } = await fixture();
  await storage.open("local-tts-kokoro-old");
  const normalFetch = store.fetchFile;
  store.fetchFile = async () => new Response("error", { status: 503 });
  await assert.rejects(store.download(), /503/);
  assert.ok((await storage.keys()).includes("local-tts-kokoro-old"));
  store.fetchFile = normalFetch;
  await store.download();
  assert.ok(!(await storage.keys()).includes("local-tts-kokoro-old"));
});

test("the fixed download includes every published voice and exactly one model", async () => {
  const { MODEL_FILES, VOICES, TOTAL_DOWNLOAD_BYTES } = await import("../../../extension/kokoro-assets.mjs");
  const voiceFiles = MODEL_FILES.filter(file => file.path.startsWith("voices/"));
  assert.ok(VOICES.length > 0 && voiceFiles.length >= VOICES.length);
  assert.equal(MODEL_FILES.filter(file => file.path.endsWith(".onnx")).length, 1);
  assert.equal(TOTAL_DOWNLOAD_BYTES, MODEL_FILES.reduce((sum, file) => sum + file.size, 0));
  assert.deepEqual(MODEL_FILES.filter(file => file.dtype).map(file => [file.path, file.dtype]), [["onnx/model.onnx", "fp32"]]);
  assert.ok(VOICES.every(voice => MODEL_FILES.some(file => file.path === `voices/${voice.id}.bin`)));
});


for (const fp32AlreadySaved of [false, true]) {
  test(`upgrading ${fp32AlreadySaved ? "a saved FP32 installation offline" : "older weights"} retains voices and clears both old weights`, async () => {
    const { store, storage, files, requests } = await fixture();
    const { BrowserModelStore } = await import("../../../extension/browser-model-store.mjs");
    const { MODEL_CACHE } = await import("../../../extension/kokoro-assets.mjs");
    const cache = await storage.open(MODEL_CACHE);
    const legacyKeys = ["onnx/model_quantized.onnx", "onnx/model_fp16.onnx"].map(path => store.key({ path }));
    for (const key of legacyKeys) await cache.put(key, new Response("legacy weights"));
    const savedFiles = fp32AlreadySaved ? files : files.slice(1);
    for (const file of savedFiles) {
      await cache.put(store.key(file), new Response(file.path.startsWith("voices") ? "voice" : "model", {
        headers: { "x-model-sha256": file.sha256, "content-length": String(file.size) }
      }));
    }

    if (!fp32AlreadySaved) {
      assert.equal((await store.inspect()).completedBytes, files[1].size);
      const fetchFile = store.fetchFile;
      store.fetchFile = async () => new Response("wrong");
      await assert.rejects(store.download(), /verification/);
      for (const key of legacyKeys) assert.ok(await cache.match(key));
      store.fetchFile = fetchFile;
      await store.download();
      assert.deepEqual(requests.map(request => request.url), [store.key(files[0])]);
    }
    const offline = new BrowserModelStore({ storage, files, fetchFile: () => { throw new Error("Offline"); } });
    assert.equal((await offline.inspect()).phase, "downloaded");
    for (const key of legacyKeys) assert.equal(await cache.match(key), undefined);
    for (const file of files) assert.ok(await offline.validResponse(cache, file));
    if (fp32AlreadySaved) assert.equal(requests.length, 0);
    await offline.remove();
    assert.equal((await offline.inspect()).completedBytes, 0);
  });
}
