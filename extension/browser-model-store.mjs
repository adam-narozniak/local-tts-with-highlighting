import { MODEL_FILES, MODEL_ID, MODEL_REVISION, MODEL_CACHE, TOTAL_DOWNLOAD_BYTES } from "./kokoro-assets.mjs";

// Cache Storage belongs to the extension origin. Chrome deletes it on uninstall;
// no website cache, Downloads folder, or local server owns another model copy.
export class BrowserModelStore {
  constructor({ storage = globalThis.caches, fetchFile = (url, options) => globalThis.fetch(url, options), files = MODEL_FILES, onProgress = () => {} } = {}) {
    Object.assign(this, { storage, fetchFile, files, onProgress });
    this.task = null;
    this.controller = null;
    this.inspectionEpoch = 0;
    this.legacyWeightsRemoved = false;
    this.state = { phase: "missing", completedBytes: 0, totalBytes: files.reduce((sum, file) => sum + file.size, 0) };
  }

  // Cache API keys must use HTTPS, but the cache still belongs to the calling
  // extension origin, not to the host named in the key.
  key(file) { return `https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${file.path}`; }

  async validResponse(cache, file) {
    const response = await cache.match(this.key(file));
    return response?.headers.get("x-model-sha256") === file.sha256
      && Number(response.headers.get("content-length")) === file.size ? response : null;
  }

  async inspect() {
    if (this.task) return this.state;
    const epoch = this.inspectionEpoch;
    const cache = await this.storage.open(MODEL_CACHE);
    let completedBytes = 0;
    for (const file of this.files) if (await this.validResponse(cache, file)) completedBytes += file.size;
    const complete = completedBytes === this.state.totalBytes;
    if (complete) await this.removeLegacyWeights(cache);
    // Cache reads can outlive a download or removal. Only publish a snapshot
    // taken entirely within the same period without cache mutations.
    if (this.task || epoch !== this.inspectionEpoch) return this.state;
    return this.update({ phase: complete ? "downloaded" : "missing", completedBytes, error: "" });
  }

  update(patch) {
    this.state = { ...this.state, ...patch };
    this.onProgress(this.state);
    return this.state;
  }

  download() {
    if (this.task) return this.task;
    this.inspectionEpoch += 1;
    this.update({ phase: "downloading", error: "" });
    this.controller = new AbortController();
    this.task = this.downloadFiles(this.controller.signal).catch(error => {
      this.update({ phase: error.name === "AbortError" ? "missing" : "error", error: error.name === "AbortError" ? "" : error.message });
      throw error;
    }).finally(() => { this.inspectionEpoch += 1; this.task = null; this.controller = null; });
    return this.task;
  }

  async downloadFiles(signal) {
    const cache = await this.storage.open(MODEL_CACHE);
    let completedBytes = 0;
    this.update({ phase: "downloading", completedBytes, error: "" });
    for (const file of this.files) {
      signal.throwIfAborted();
      if (!await this.validResponse(cache, file)) {
        const response = await this.fetchFile(this.key(file), {
          cache: "no-store", credentials: "omit", signal
        });
        if (!response.ok) throw new Error(`Download failed (${response.status}). Please retry.`);
        const bytes = new Uint8Array(file.size);
        let received = 0;
        const reader = response.body.getReader();
        try {
          while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            if (received + value.length > file.size) throw new Error("The voice download has an unexpected size.");
            bytes.set(value, received);
            received += value.length;
            this.update({ completedBytes: completedBytes + received });
          }
        } finally { await reader.cancel().catch(() => {}); }
        if (received !== file.size) throw new Error("The voice download was interrupted. Please retry.");
        const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("");
        if (hash !== file.sha256) throw new Error("The downloaded voice files failed verification. Please retry.");
        signal.throwIfAborted();
        await cache.put(this.key(file), new Response(bytes, { headers: {
          "content-length": String(file.size), "x-model-sha256": file.sha256,
          "content-type": file.path.endsWith(".json") ? "application/json" : "application/octet-stream"
        } }));
      }
      completedBytes += file.size;
      this.update({ completedBytes });
    }
    await this.removeLegacyWeights(cache);
    for (const key of await this.storage.keys()) {
      if (key.startsWith("local-tts-kokoro-") && key !== MODEL_CACHE) await this.storage.delete(key);
    }
    return this.update({ phase: "downloaded", error: "" });
  }

  // Existing FP32 installations can finish the upgrade entirely offline.
  // Both callers reach this point only after verifying the complete file set.
  async removeLegacyWeights(cache) {
    if (this.legacyWeightsRemoved) return;
    for (const file of this.files) {
      for (const path of file.replacesPaths || []) await cache.delete(this.key({ path }));
    }
    this.legacyWeightsRemoved = true;
  }

  async cancel() {
    this.controller?.abort();
    await this.task?.catch(() => {});
    return this.inspect();
  }

  async remove() {
    this.inspectionEpoch += 1;
    await this.cancel();
    for (const key of await this.storage.keys()) if (key.startsWith("local-tts-kokoro-")) await this.storage.delete(key);
    this.inspectionEpoch += 1;
    return this.inspect();
  }
}

export { TOTAL_DOWNLOAD_BYTES };
