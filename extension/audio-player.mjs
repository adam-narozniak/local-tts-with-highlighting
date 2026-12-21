import { staleAudioEntryError } from "./audio-cache.mjs";

const AUDIO_FRAME_TIMEOUT_MS = 8000;
let audioFrameController = null;

export async function createHighQualityAudioPlayer(entry, context) {
  try {
    return await createExtensionMediaAudioPlayer(entry);
  } catch (error) {
    if (error.name === "AbortError") throw error;
    entry.mediaElementError = error.message || String(error);
    return createDecodedAudioPlayer(entry, typeof context === "function" ? context() : context);
  }
}

export async function createDecodedAudioPlayer(entry, context) {
  if (!entry.audioBytes || entry.stale) {
    throw staleAudioEntryError();
  }
  if (!entry.decodedBuffer) {
    // GitHub blocks blob: media URLs with page CSP, so playback uses decoded bytes instead of audio.src.
    const decodedBuffer = await context.decodeAudioData(arrayBufferCopy(entry.audioBytes));
    if (entry.stale) {
      throw staleAudioEntryError();
    }
    entry.decodedBuffer = decodedBuffer;
  }
  return new DecodedAudioPlayer(context, entry.decodedBuffer);
}

export class DecodedAudioPlayer {
  constructor(context, buffer) {
    this.context = context;
    this.buffer = buffer;
    this.duration = buffer.duration;
    this.readyState = 4;
    this.networkState = 1;
    this.error = null;
    this.ended = false;
    this.onended = null;
    this.onerror = null;
    this.onpause = null;
    this.onplaying = null;
    this._playbackRate = 1;
    this._offset = 0;
    this._startedAt = 0;
    this._source = null;
    this._paused = true;
    this._playToken = 0;
    this._disposed = false;
  }

  get paused() {
    return this._paused;
  }

  get playbackRate() {
    return this._playbackRate;
  }

  set playbackRate(value) {
    const rate = normalizeSpeed(value);
    if (rate === this._playbackRate) {
      return;
    }
    if (!this._paused) {
      this._offset = this.currentTime;
      this._startedAt = this.context.currentTime;
    }
    this._playbackRate = rate;
    if (this._source) {
      this._source.playbackRate.value = rate;
    }
  }

  get currentTime() {
    if (this._paused) {
      return this._offset;
    }
    const elapsed = (this.context.currentTime - this._startedAt) * this._playbackRate;
    return Math.min(this.duration, this._offset + elapsed);
  }

  set currentTime(value) {
    const nextTime = clamp(Number(value) || 0, 0, Math.max(0, this.duration));
    const wasPaused = this._paused;
    this._offset = nextTime;
    this.ended = nextTime >= this.duration;
    if (!wasPaused) {
      this._stopSource();
      if (!this.ended) {
        this._startSource(nextTime);
      } else {
        this._paused = true;
      }
    }
  }

  async play() {
    if (this._disposed) {
      return;
    }
    if (!this._paused) {
      return;
    }
    if (this.ended || this._offset >= this.duration) {
      this._offset = 0;
      this.ended = false;
    }
    const playToken = ++this._playToken;
    await this.context.resume();
    if (this._disposed || playToken !== this._playToken || !this._paused) {
      return;
    }
    this._startSource(this._offset);
    if (typeof this.onplaying === "function") {
      this.onplaying();
    }
  }

  pause() {
    this._playToken += 1;
    if (this._paused) {
      return;
    }
    this._offset = this.currentTime;
    this._paused = true;
    this._stopSource();
    if (typeof this.onpause === "function") {
      this.onpause();
    }
  }

  dispose() {
    this._disposed = true;
    this._playToken += 1;
    this._paused = true;
    this._stopSource();
  }

  _startSource(offset) {
    if (this._disposed) {
      return;
    }
    this._stopSource();
    const source = this.context.createBufferSource();
    source.buffer = this.buffer;
    source.playbackRate.value = this._playbackRate;
    source.connect(this.context.destination);
    this._source = source;
    this._startedAt = this.context.currentTime;
    this._paused = false;
    this.ended = false;
    source.onended = () => {
      if (this._source !== source) {
        return;
      }
      this._source = null;
      source.disconnect();
      this._offset = this.duration;
      this._paused = true;
      this.ended = true;
      if (typeof this.onended === "function") {
        this.onended();
      }
    };
    source.start(0, Math.min(offset, Math.max(0, this.duration - 0.001)));
  }

  _stopSource() {
    if (!this._source) {
      return;
    }
    const source = this._source;
    this._source = null;
    source.onended = null;
    try {
      source.stop();
    } catch (error) {
      // The source can already be stopped when seeking or clearing playback.
    }
    source.disconnect();
  }
}

async function createExtensionMediaAudioPlayer(entry) {
  if ((!entry.audioBase64 && !entry.audioBytes) || entry.stale) {
    throw staleAudioEntryError();
  }
  if (!globalThis.chrome || !chrome.runtime || typeof chrome.runtime.getURL !== "function") {
    throw new Error("Extension media playback is unavailable outside the extension context.");
  }

  const controller = getAudioFrameController();
  return controller.createPlayer(entry);
}

function getAudioFrameController() {
  if (!audioFrameController) {
    audioFrameController = new AudioFrameController();
  }
  return audioFrameController;
}

export function disposeAudioFrame() {
  audioFrameController?.dispose();
  audioFrameController = null;
}

class AudioFrameController {
  constructor() {
    this.disposed = false;
    this.frame = null;
    this.frameLoadPromise = null;
    this.pending = new Map();
    this.players = new Map();
    this.nextRequestId = 0;
    this.nextPlayerId = 0;
    this.origin = new URL(chrome.runtime.getURL("/")).origin;
    this.handleMessage = event => this.receiveMessage(event);
    window.addEventListener("message", this.handleMessage);
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener("message", this.handleMessage);
    this.cancelFrameLoad?.();
    this.frame?.remove();
    this.frame = null;
    for (const { timer, reject } of this.pending.values()) {
      window.clearTimeout(timer);
      reject(staleAudioEntryError());
    }
    this.pending.clear();
    this.players.clear();
  }

  async createPlayer(entry) {
    const player = new ExtensionMediaAudioPlayer(this, `audio-${++this.nextPlayerId}`);
    this.players.set(player.id, player);
    try {
      const response = await this.request("load", {
        playerId: player.id,
        audioBase64: entry.audioBase64 || bytesToBase64(entry.audioBytes),
        contentType: entry.metadata && entry.metadata.contentType ? entry.metadata.contentType : "audio/wav",
        playbackRate: player.playbackRate
      });
      player.applySnapshot(response);
      return player;
    } catch (error) {
      this.players.delete(player.id);
      throw error;
    }
  }

  disposePlayer(playerId) {
    this.players.delete(playerId);
    if (!this.frame || !this.frame.isConnected || !this.frame.contentWindow) {
      return;
    }
    this.request("dispose", { playerId }).catch(() => {});
  }

  async request(command, payload = {}) {
    if (this.disposed) throw staleAudioEntryError();
    await this.ensureFrame();
    // Disposal can happen after the frame loads but before this command
    // enters the pending map. Cancellation must skip the Web Audio fallback.
    if (this.disposed) throw staleAudioEntryError();
    if (!this.frame || !this.frame.contentWindow) {
      throw new Error("Extension audio frame is unavailable.");
    }

    const requestId = `request-${++this.nextRequestId}`;
    const message = {
      localTtsAudioFrame: true,
      requestId,
      command,
      ...payload
    };
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Extension audio frame timed out while handling ${command}.`));
      }, AUDIO_FRAME_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, reject, timer });
      this.frame.contentWindow.postMessage(message, this.origin);
    });
  }

  async ensureFrame() {
    if (this.frame && this.frame.isConnected && this.frame.contentWindow) {
      return;
    }
    if (this.frameLoadPromise) {
      return this.frameLoadPromise;
    }
    const parent = document.body || document.documentElement;
    if (!parent) {
      throw new Error("Cannot attach extension audio frame before the document is ready.");
    }

    const frame = document.createElement("iframe");
    frame.src = chrome.runtime.getURL("audio-frame.html");
    frame.title = "Local TTS audio playback";
    frame.tabIndex = -1;
    frame.allow = "autoplay";
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;clip-path:inset(50%);";
    this.frame = frame;

    this.frameLoadPromise = new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        fail(new Error("Extension audio frame did not load."));
      }, AUDIO_FRAME_TIMEOUT_MS);
      const cleanup = () => {
        window.clearTimeout(timer);
        frame.removeEventListener("load", handleLoad);
        frame.removeEventListener("error", handleError);
        this.frameLoadPromise = null;
        this.cancelFrameLoad = null;
      };
      const fail = error => {
        cleanup();
        if (this.frame === frame) {
          this.frame = null;
        }
        frame.remove();
        reject(error);
      };
      const handleLoad = () => {
        cleanup();
        resolve();
      };
      const handleError = () => {
        fail(new Error("Extension audio frame failed to load."));
      };
      this.cancelFrameLoad = () => fail(staleAudioEntryError());
      frame.addEventListener("load", handleLoad, { once: true });
      frame.addEventListener("error", handleError, { once: true });
    });

    parent.append(frame);
    return this.frameLoadPromise;
  }

  receiveMessage(event) {
    if (!this.frame || event.source !== this.frame.contentWindow) {
      return;
    }
    const message = event.data || {};
    if (!message.localTtsAudioFrame) {
      return;
    }
    if (message.replyTo) {
      const pending = this.pending.get(message.replyTo);
      if (!pending) {
        return;
      }
      this.pending.delete(message.replyTo);
      window.clearTimeout(pending.timer);
      if (message.ok) {
        pending.resolve(message.payload || {});
      } else {
        pending.reject(new Error(message.error || "Extension audio frame request failed."));
      }
      return;
    }
    if (message.playerId && message.event) {
      const player = this.players.get(message.playerId);
      if (player) {
        player.handleFrameEvent(message);
      }
    }
  }
}

class ExtensionMediaAudioPlayer {
  constructor(controller, id) {
    this.controller = controller;
    this.id = id;
    this.duration = 0;
    this.readyState = 0;
    this.networkState = 1;
    this.error = null;
    this.ended = false;
    this.onended = null;
    this.onerror = null;
    this.onpause = null;
    this.onplaying = null;
    this._playbackRate = 1;
    this._offset = 0;
    this._paused = true;
    this._controlRevision = 0;
    this._reportedPaused = true;
    this._disposed = false;
    this._listeners = new Map();
  }

  get paused() {
    return this._paused;
  }

  get playbackRate() {
    return this._playbackRate;
  }

  set playbackRate(value) {
    const rate = normalizeSpeed(value);
    if (rate === this._playbackRate) {
      return;
    }
    this._playbackRate = rate;
    if (!this._disposed) {
      this.requestControl("setPlaybackRate", { playbackRate: rate }).catch(error => this.fail(error));
    }
  }

  get currentTime() {
    // Only the media element knows whether audio has actually advanced. A
    // wall clock runs ahead during startup/buffering and flickers on correction.
    return this._offset;
  }

  set currentTime(value) {
    const nextTime = clamp(Number(value) || 0, 0, Math.max(0, this.duration || 0));
    this._offset = nextTime;
    this.ended = this.duration > 0 && nextTime >= this.duration;
    if (!this._disposed) {
      this.requestControl("seek", { currentTime: nextTime }).catch(error => this.fail(error));
    }
  }

  async play() {
    if (this._disposed) {
      return;
    }
    if (!this._paused) {
      return;
    }
    if (this.ended || this._offset >= this.duration) {
      this.currentTime = 0;
      this.ended = false;
    }
    const snapshot = await this.requestControl("play");
    if (this._disposed) {
      return;
    }
    this.applySnapshot(snapshot);
  }

  pause() {
    if (this._disposed) {
      return;
    }
    if (!this._paused) {
      this._offset = this.currentTime;
      this._paused = true;
    }
    this.requestControl("pause").catch(error => this.fail(error));
  }

  dispose() {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this._paused = true;
    this.controller.disposePlayer(this.id);
    this._listeners.clear();
  }

  addEventListener(type, listener, options = {}) {
    if (typeof listener !== "function") {
      return;
    }
    const listeners = this._listeners.get(type) || [];
    listeners.push({ listener, once: Boolean(options && options.once) });
    this._listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    const listeners = this._listeners.get(type);
    if (!listeners) {
      return;
    }
    this._listeners.set(type, listeners.filter(item => item.listener !== listener));
  }

  async requestControl(command, payload = {}) {
    // Events already in transit before a seek/pause/rate change cannot undo it.
    const controlRevision = ++this._controlRevision;
    const snapshot = await this.controller.request(command, { ...payload, playerId: this.id, controlRevision });
    // The command may overtake the final event of an ended clip. Its reply
    // is also authoritative, including completion when no more ticks follow.
    // Rejections still reach the caller, which owns playback cancellation;
    // a newer speed change does not make a pending play failure irrelevant.
    this.handleFrameEvent({ event: snapshot.ended ? "ended" : "position", snapshot });
    return snapshot;
  }

  applySnapshot(snapshot = {}) {
    if ((snapshot.controlRevision || 0) !== this._controlRevision) return false;
    if (Number.isFinite(snapshot.duration)) {
      this.duration = snapshot.duration;
    }
    if (Number.isFinite(snapshot.readyState)) {
      this.readyState = snapshot.readyState;
    }
    if (Number.isFinite(snapshot.networkState)) {
      this.networkState = snapshot.networkState;
    }
    this._playbackRate = Number.isFinite(snapshot.playbackRate) ? normalizeSpeed(snapshot.playbackRate) : this._playbackRate;
    if (Number.isFinite(snapshot.currentTime)) {
      // Normal playback is monotone. Only the explicit seek setter resets the
      // floor, together with its revision, so backward seeking still works.
      this._offset = Math.max(this._offset, clamp(snapshot.currentTime, 0, this.duration || Infinity));
    }
    this.ended = Boolean(snapshot.ended);
    this._paused = snapshot.paused !== false;
    return true;
  }

  handleFrameEvent(message) {
    if (this._disposed) {
      return;
    }
    // A media error belongs to this audio resource, not to a seek position.
    // Seeking or changing speed cannot recover a failed decoder/resource.
    if (message.event === "error") {
      this.fail(new Error(message.error || "Audio playback error"));
      return;
    }
    const wasReportedPaused = this._reportedPaused;
    if (!this.applySnapshot(message.snapshot || {})) return;
    this._reportedPaused = this._paused;
    if (message.event === "loadedmetadata") {
      this.emit("loadedmetadata");
    } else if (message.event === "ended") {
      this._offset = this.duration;
      this._paused = true;
      this.ended = true;
      this.emit("ended");
      if (typeof this.onended === "function") {
        this.onended();
      }
      this.dispose();
    } else if (!this._paused && (wasReportedPaused || message.event === "playing")) {
      // An accepted command reply can be the first observation of playback
      // when an earlier native notification was overtaken by another command.
      this.emit("playing");
      if (typeof this.onplaying === "function") {
        this.onplaying();
      }
    } else if (this._paused && (!wasReportedPaused || message.event === "pause")) {
      this.emit("pause");
      if (typeof this.onpause === "function") {
        this.onpause();
      }
    }
  }

  fail(error) {
    if (this._disposed) {
      return;
    }
    this.error = { message: error.message || String(error) };
    this.emit("error");
    if (typeof this.onerror === "function") {
      this.onerror();
    }
  }

  emit(type) {
    const listeners = this._listeners.get(type) || [];
    const event = { type, target: this, currentTarget: this };
    for (const item of [...listeners]) {
      item.listener(event);
    }
    this._listeners.set(type, listeners.filter(item => !item.once));
  }
}

function arrayBufferCopy(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function bytesToBase64(bytes) {
  const source = bytes || new Uint8Array();
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < source.length; offset += chunkSize) {
    binary += String.fromCharCode(...source.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function normalizeSpeed(value) {
  const speed = Number(value || 1);
  if (!Number.isFinite(speed)) {
    return 1;
  }
  return Math.min(9, Math.max(0.05, Number(speed.toFixed(2))));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
