import { RetainedAudioCache } from "./retained-audio-cache.mjs";
import { VOICE_UNAVAILABLE } from "./voice-setup.mjs";

export default class AudioEntryCache {
  constructor({ limit, sendMessage, selectedModel, selectedVoice, options, sessionId, currentEntry, timelineFromAlignedWords, debugLog }) {
    this.limit = Math.max(1, Number(limit || 12));
    this.sendMessage = sendMessage;
    this.selectedModel = selectedModel;
    this.selectedVoice = selectedVoice;
    this.options = options;
    this.sessionId = sessionId;
    this.currentEntry = currentEntry;
    this.timelineFromAlignedWords = timelineFromAlignedWords;
    this.debugLog = debugLog;
    this.entries = new RetainedAudioCache({ limit: this.limit, currentEntry, dispose: disposeAudioEntry,
      sizeOf: entry => (entry.audioBase64?.length || 0) * 2 + (entry.audioBytes?.byteLength || 0)
        + (entry.decodedBuffer ? entry.decodedBuffer.length * entry.decodedBuffer.numberOfChannels * 4 : 0)
    });
  }

  // Returns ready, busy (retry later), or unavailable (setup is required).
  // Play always obtains audio, including when it joins a declined preparation.
  prepare(item) {
    return this.ensure(item, { background: true }).then(result => result.status);
  }

  async ensure(item, { background = false } = {}) {
    const model = this.selectedModel();
    const voice = this.selectedVoice();
    const options = this.options();
    if (!model?.available) throw new Error(VOICE_UNAVAILABLE);

    const key = this.key(item, model, voice, options);
    const cached = this.entries.get(key, { touch: !background });
    if (cached) {
      const result = await (cached.promise || cached);
      return result.status === "ready" || background ? result : this.ensure(item);
    }

    const entry = createPendingAudioEntry();
    const requestStarted = options.developerMode ? performance.now() : null;
    entry.promise = this.sendMessage({
      type: background ? "prepareReader" : "synthesizeReader",
      payload: {
        text: item.text,
        modelId: model.id,
        voiceId: voice ? voice.id : "default",
        language: options.language || "en-US",
        rateWpm: Math.round(model.baseWpm || 175),
        audioFormat: options.audioFormat || "wav",
        ...(options.developerMode ? { clientSessionId: this.sessionId() } : {})
      }
    }).then(response => {
      if (entry.stale || this.entries.get(key) !== entry) {
        throw staleAudioEntryError();
      }
      if (response.skipped) {
        this.entries.delete(key);
        return { status: response.skipped };
      }
      const received = requestStarted === null ? null : performance.now();
      const audioBase64 = response.audioBase64 || "";
      const audioBytes = base64ToBytes(audioBase64);
      if (entry.stale || this.entries.get(key) !== entry) {
        throw staleAudioEntryError();
      }
      entry.audioBase64 = audioBase64;
      entry.audioBytes = audioBytes;
      entry.metadata = response.metadata || {};
      entry.duration = response.metadata && response.metadata.durationMs ? response.metadata.durationMs / 1000 : 0;
      entry.speechStart = response.metadata && response.metadata.speechBounds ? (response.metadata.speechBounds.startMs || 0) / 1000 : 0;
      entry.speechEnd = response.metadata && response.metadata.speechBounds ? (response.metadata.speechBounds.endMs || 0) / 1000 : 0;
      const mapStarted = received === null ? null : performance.now();
      entry.wordTimeline = this.timelineFromAlignedWords(item, response.metadata && response.metadata.wordTimings, entry.duration);
      if (received !== null) {
        entry.requestMs = received - requestStarted;
        entry.mappingMs = performance.now() - mapStarted;
      }
      entry.status = "ready";
      entry.promise = null;
      this.debugLog("audio-ready", { textChars: item.text.length, duration: entry.duration });
      this.entries.settled(key);
      return entry;
    }).catch(error => {
      if (this.entries.get(key) === entry) {
        this.entries.delete(key);
      }
      entry.status = "error";
      entry.promise = null;
      this.debugLog("audio-error", { error: error.message || String(error), textChars: item.text.length });
      throw error;
    });

    this.entries.set(key, entry);
    return entry.promise;
  }

  clear() { this.entries.clear(); }

  key(item, model, voice, options) {
    return JSON.stringify({
      text: item.text,
      modelId: model.id,
      voiceId: voice ? voice.id : "default",
      language: options.language,
      audioFormat: options.audioFormat,
      useGpu: options.useGpu === true
    });
  }
}

function createPendingAudioEntry() {
  return {
    status: "pending",
    audioBase64: "",
    audioBytes: null,
    decodedBuffer: null,
    metadata: {},
    wordTimeline: [],
    duration: 0,
    speechStart: 0,
    speechEnd: 0,
    stale: false,
    promise: null
  };
}

export function disposeAudioEntry(entry) {
  entry.stale = true;
  entry.audioBase64 = "";
  entry.audioBytes = null;
  entry.decodedBuffer = null;
  entry.metadata = {};
  entry.wordTimeline = [];
}

export function staleAudioEntryError() {
  const error = new Error("Synthesis result is stale.");
  error.name = "AbortError";
  return error;
}

export function base64ToBytes(value) {
  const binary = atob(value || "");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
