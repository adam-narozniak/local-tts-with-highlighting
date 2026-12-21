// Developer-mode records use chunk-local media time and a monotonic page clock.
// Console records omit source text. Downloads can include display words on request.
const FRAME_GAP_MS = 100;

async function sha256(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

export function traceHighlight(event, fields) {
  const record = { event, atMs: performance.now(), ...fields };
  console.debug("[local-tts-highlight] " + JSON.stringify(record));
  return record;
}

export function traceTimeline(fields, entry, displayIndex, estimated, sourceWords) {
  const metadata = entry.metadata || {};
  const generated = metadata.wordTimings || [];
  const labelMismatches = [];
  for (let i = 0; i < Math.max(sourceWords.length, generated.length); i++) {
    if (sourceWords[i]?.text !== generated[i]?.word) labelMismatches.push(i);
  }
  return traceHighlight("timeline", {
    ...fields,
    device: metadata.device,
    voice: metadata.voiceId,
    durationMs: entry.duration * 1000,
    requestMs: entry.requestMs,
    generationMs: metadata.generationMs,
    alignmentMs: metadata.alignmentMs,
    mappingMs: entry.mappingMs,
    estimated,
    estimatedParts: metadata.alignment?.estimatedChunks ?? null,
    labelMismatches,
    generated: generated.map((t) => [(Number.isFinite(t.highlightStart) ? t.highlightStart : t.start) * 1000, t.end * 1000]),
    words: entry.wordTimeline.map((t) => [displayIndex(t.wordIndex), (Number.isFinite(t.highlightStart) ? t.highlightStart : t.start) * 1000, t.end * 1000])
  });
}

// One opt-in recording follows a document through chunk handoffs and user seeks.
// Audio IDs identify actual media elements, including repeat visits to a chunk.
export class PasteHighlightRecording {
  constructor(rawText, document, settings, displayedWords) {
    this.sourceHash = sha256(new TextEncoder().encode(rawText));
    this.document = document;
    this.displayedWords = displayedWords;
    this.settings = settings;
    this.session = crypto.randomUUID();
    this.events = [];
    this.recordings = [];
    this.status = "recording";
    this.word = -1;
  }

  record(event, fields = {}) {
    if (this.status !== "recording") return;
    const record = {
      seq: this.events.length, atMs: performance.now(), event, run: this.run,
      audio: this.clip?.id ?? null, chunk: this.clip?.chunk ?? null,
      mediaMs: this.clip ? this.clip.audio.currentTime * 1000 : null,
      rate: this.clip?.audio.playbackRate ?? null, ...fields
    };
    this.events.push(record);
    return record;
  }

  beginRun(run, fromWord, lagSettingMs) {
    this.run = run;
    this.record("run", { fromWord, lagSettingMs, word: this.word });
  }

  attach(audio, chunk) {
    this.detach();
    const controller = new AbortController();
    this.clip = { audio, chunk, id: this.recordings.length, controller };
    // The digest binds external speech labels to the exact WAV played, even
    // on a cache hit. Hash asynchronously so it cannot delay audio.play().
    this.recordings.push(fetch(audio.src).then(r => r.arrayBuffer()).then(sha256).catch(() => null));
    for (const action of ["playing", "waiting", "pause", "seeking", "seeked", "ratechange", "ended", "error"]) {
      audio.addEventListener(action, () => {
        this.clip.lastFrameAtMs = null;
        this.record("media", { action });
      }, { signal: controller.signal });
    }
  }

  // A gap explains how the audio could cross several words between two
  // reader updates. Media events reset the comparison across pauses and seeks.
  observeFrame(audio, mediaMs) {
    const clip = this.clip;
    if (clip?.audio !== audio) return;
    const atMs = performance.now();
    if (clip.lastFrameAtMs != null && atMs - clip.lastFrameAtMs >= FRAME_GAP_MS && mediaMs > clip.lastFrameMediaMs) {
      this.record("frameGap", {atMs, mediaMs, fromAtMs: clip.lastFrameAtMs,
        fromMediaMs: clip.lastFrameMediaMs, previousWord: this.word, visibility: globalThis.document?.visibilityState});
    }
    clip.lastFrameAtMs = atMs;
    clip.lastFrameMediaMs = mediaMs;
  }

  detach() {
    if (!this.clip) return;
    this.record("media", { action: "detach" });
    this.clip.controller.abort();
    this.clip = null;
  }

  // Read the committed DOM state synchronously at the write site. A word can
  // change twice before a timer, animation frame or MutationObserver runs.
  applied(reader, cause, requested, cursor) {
    const active = reader.querySelectorAll(".local-tts-word.is-current");
    const node = active[0];
    const word = node ? Number(node.dataset.wordIndex) : -1;
    const range = globalThis.CSS?.highlights?.get("local-tts-current-sentence")?.values().next().value;
    const sentenceNode = range?.startContainer || reader.querySelector(".is-current-sentence");
    const sentence = sentenceNode?.closest?.("[data-sentence-index]")?.dataset.sentenceIndex;
    const event = this.record("word", { cause, previous: this.word, word, requested, cursor,
      activeCount: active.length, sentence: sentence === undefined ? -1 : Number(sentence) });
    traceHighlight("word", { surface: "paste", ...event });
    this.word = word;
  }

  end(status) {
    if (this.status !== "recording") return;
    this.detach();
    this.record("end", { status });
    this.status = status;
  }

  async snapshot(includeWords = false) {
    const events = this.events.slice();
    // A download during playback also bounds the still-active word. It must
    // not split the live journal or change playback.
    if (this.status === "recording") events.push({
      seq: events.length, event: "snapshot", atMs: performance.now(), run: this.run,
      audio: this.clip?.id ?? null, chunk: this.clip?.chunk ?? null,
      mediaMs: this.clip ? this.clip.audio.currentTime * 1000 : null, rate: this.clip?.audio.playbackRate ?? null
    });
    const status = this.status;
    const recordings = Promise.all(this.recordings.slice());
    return { version: 3, surface: "paste", session: this.session, status,
      completed: status === "finished", eventCount: events.length, frameGapThresholdMs: FRAME_GAP_MS, ...this.settings,
      sha256: await this.sourceHash, audioSha256: await recordings,
      document: includeWords ? { ...this.document, displayedWords: this.displayedWords } : this.document, events };
  }
}
