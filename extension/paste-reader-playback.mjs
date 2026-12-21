import { staleAudioEntryError } from "./audio-cache.mjs";

// Some copied Markdown escapes both the line breaks and the markup. Only
// unwrap that format when a backslash-only blank line and markup identify it.
export function unwrapMarkdownPaste(raw) {
  if (!/\\\r?\n[ \t]*\\[ \t]*(?:\r?\n|$)/u.test(raw)
    || !/^[ \t]{0,3}\\?(?:#{1,6}\s|>\s|[-*+]\s|\*+\S)/mu.test(raw)) return raw;
  return raw.replace(/\\[ \t]*\r?$/gm, "")
    .replace(/^([ \t]{0,3})\\(?=#{1,6}\s|>\s|[-*+]\s|\*+\S)/gm, "$1")
    .replace(/\\(?=\*+[ \t]*$)/gm, "");
}

export function chunkDurationSeconds(chunk, chunkDurations, baseWpm = 175) {
  const duration = chunkDurations[chunk.index];
  if (Number.isFinite(duration) && duration > 0) return duration;
  const wpm = baseWpm || 175;
  const wordCount = Math.max(0, chunk.wordEndIndex - chunk.wordStartIndex);
  return wordCount ? (wordCount / wpm) * 60 : 0;
}

export function rawTotalDurationSeconds(state, baseWpm = 175) {
  if (!state.chunks.length) {
    const wpm = baseWpm || 175;
    return state.words.length ? (state.words.length / wpm) * 60 : 0;
  }
  return state.chunks.reduce((total, chunk) => total + chunkDurationSeconds(chunk, state.chunkDurations, baseWpm), 0);
}

export function rawElapsedDurationSeconds(state, baseWpm = 175) {
  if (state.activeChunkIndex < 0) {
    if (state.currentWordIndex >= 0 && state.words.length) {
      return rawTotalDurationSeconds(state, baseWpm) * ((state.currentWordIndex + 1) / state.words.length);
    }
    return 0;
  }

  let elapsed = 0;
  for (let index = 0; index < state.activeChunkIndex; index += 1) {
    elapsed += chunkDurationSeconds(state.chunks[index], state.chunkDurations, baseWpm);
  }
  if (state.currentAudio && Number.isFinite(state.currentAudio.currentTime)) {
    return elapsed + Math.max(0, state.currentAudio.currentTime);
  }
  return elapsed;
}

export function wordIndexAtChunkTime(entry, chunk, mediaSeconds, options = {}) {
  const timeline = entry.wordTimeline || [];
  if (!timeline.length) {
    return chunk.wordStartIndex;
  }
  const lagSeconds = Number.isFinite(options.lagSeconds) ? options.lagSeconds : 0;
  const beforeFirstWordIndex = Number.isInteger(options.beforeFirstWordIndex) ? options.beforeFirstWordIndex : chunk.wordStartIndex;
  const minWordIndex = Number.isInteger(options.minWordIndex) ? options.minWordIndex : -1;
  const visualStart = item => (Number.isFinite(item.highlightStart) ? item.highlightStart : item.start);
  if (lagSeconds < 0 && minWordIndex >= 0) {
    // Hold the starting or clicked word until audio advances past its onset.
    const startWord = timeline.find(item => item.wordIndex === minWordIndex);
    if (startWord && mediaSeconds <= startWord.start) {
      return minWordIndex;
    }
  }
  const time = Math.max(0, mediaSeconds - lagSeconds);
  if (time < visualStart(timeline[0])) {
    return minWordIndex >= 0 ? Math.max(beforeFirstWordIndex, minWordIndex) : beforeFirstWordIndex;
  }
  let low = 0;
  let high = timeline.length - 1;
  let candidate = timeline[0];

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const item = timeline[mid];
    if (time < visualStart(item)) {
      high = mid - 1;
    } else {
      candidate = item;
      low = mid + 1;
    }
  }
  return minWordIndex >= 0 ? Math.max(candidate.wordIndex, minWordIndex) : candidate.wordIndex;
}

export function chunkOffsetSeconds(entry, chunk, wordIndex) {
  const timeline = entry.wordTimeline || [];
  if (!timeline.length) {
    return 0;
  }
  const maxSeconds = Math.max(0, (Number.isFinite(entry.duration) ? entry.duration : 0) - 0.05);
  const exact = timeline.find(candidate => candidate.wordIndex === wordIndex);
  if (exact) {
    return Math.max(0, Math.min(maxSeconds, exact.start));
  }
  if (wordIndex < timeline[0].wordIndex) {
    return 0;
  }
  const next = timeline.find(candidate => candidate.wordIndex > wordIndex) || timeline[timeline.length - 1];
  return Math.max(0, Math.min(maxSeconds, next.start));
}

export function createPasteAudioController({
  state,
  selectedModel,
  selectedVoice,
  timelineFromAlignedWords,
  sendMessage
}) {
  function currentAudioScopeKey(text = state.preparedText) {
    const model = selectedModel();
    const voice = selectedVoice();
    return JSON.stringify({
      text,
      modelId: model ? model.id : "",
      voiceId: voice ? voice.id : "",
      language: state.options.language,
      audioFormat: state.options.audioFormat || "wav",
      useGpu: state.options.useGpu === true
    });
  }

  function disposeAudioCache() {
    state.audioCache.clear();
  }

  function refreshAudioScope(text = state.preparedText) {
    const nextScopeKey = currentAudioScopeKey(text);
    if (nextScopeKey !== state.audioScopeKey) {
      disposeAudioCache();
      state.audioScopeKey = nextScopeKey;
      state.chunkDurations = [];
    }
  }

  function cacheKeyForChunk(chunkIndex) {
    return `${state.audioScopeKey}::chunk:${chunkIndex}`;
  }

  async function ensureAudioChunk(chunkIndex, { background = false } = {}) {
    const chunk = state.chunks[chunkIndex];
    if (!chunk || !chunk.text) {
      throw new Error("No audio chunk is available for this position.");
    }

    const key = cacheKeyForChunk(chunkIndex);
    const existing = state.audioCache.get(key, { touch: !background });
    if (existing) {
      const result = await (existing.promise || existing);
      return result.status === "ready" || background ? result : ensureAudioChunk(chunkIndex);
    }

    const model = selectedModel();
    const voice = selectedVoice();
    const entry = {
      status: "pending",
      chunkIndex,
      url: "",
      duration: 0,
      speechStart: 0,
      speechEnd: 0,
      wordTimeline: [],
      metadata: null,
      promise: null
    };

    const requestStarted = state.options.developerMode ? performance.now() : null;
    entry.promise = sendMessage({
      type: background ? "prepareReader" : "synthesizeReader",
      payload: {
        text: chunk.text,
        modelId: model.id,
        voiceId: voice ? voice.id : "default",
        language: state.options.language,
        rateWpm: Math.round(model.baseWpm || 175),
        audioFormat: state.options.audioFormat || "wav"
      }
    }).then(response => {
      if (entry.stale || state.audioCache.get(key) !== entry) throw staleAudioEntryError();
      if (response.skipped) {
        state.audioCache.delete(key);
        return { status: response.skipped };
      }
      const received = requestStarted === null ? null : performance.now();
      const metadata = response.metadata || {};
      const contentType = response.contentType || metadata.contentType || "audio/wav";
      if (!response.audioBase64) {
        throw new Error("Synthesis response did not include audio.");
      }
      entry.url = `data:${contentType};base64,${response.audioBase64}`;
      const mapStarted = received === null ? null : performance.now();
      entry.wordTimeline = timelineFromAlignedWords(chunk, metadata.wordTimings);
      if (received !== null) {
        entry.requestMs = received - requestStarted;
        entry.mappingMs = performance.now() - mapStarted;
      }
      entry.metadata = metadata;
      entry.duration = metadata.durationMs ? metadata.durationMs / 1000 : 0;
      // Keep tiny timing metadata for the document after recording eviction, so
      // elapsed progress never falls back to an estimate for already read text.
      state.chunkDurations[chunkIndex] = entry.duration;
      entry.speechStart = metadata.speechBounds && metadata.speechBounds.startMs ? metadata.speechBounds.startMs / 1000 : 0;
      entry.speechEnd = metadata.speechBounds && metadata.speechBounds.endMs ? metadata.speechBounds.endMs / 1000 : entry.duration;
      entry.status = "ready";
      entry.promise = null;
      state.audioCache.settled(key);
      return entry;
    }).catch(error => {
      if (state.audioCache.get(key) === entry) state.audioCache.delete(key);
      entry.status = "error";
      entry.promise = null;
      throw error;
    });

    state.audioCache.set(key, entry);
    return entry.promise;
  }

  return {
    currentAudioScopeKey,
    disposeAudioCache,
    refreshAudioScope,
    cacheKeyForChunk,
    ensureAudioChunk
  };
}

export function createPastePlaybackClock({
  state,
  normalizeWordHighlightLagMs,
  setActiveByWord,
  getRecording = () => null,
  requestAnimationFrame = callback => window.requestAnimationFrame(callback),
  cancelAnimationFrame = id => window.cancelAnimationFrame(id)
}) {
  function wordHighlightLagSeconds(playbackRate = 1) {
    const speed = Number(playbackRate);
    const speedFactor = Number.isFinite(speed) && speed > 0 ? speed : 1;
    return (normalizeWordHighlightLagMs(state.options.wordHighlightLagMs) / 1000) * speedFactor;
  }

  function updatePlaybackTimer() {
    if (state.currentAudio && !state.currentAudio.paused) {
      const chunk = state.chunks[state.activeChunkIndex];
      // Hold the furthest media position when the clock jitters at a word boundary.
      const currentTime = state.currentAudio.currentTime;
      getRecording()?.observeFrame(state.currentAudio, currentTime * 1000);
      const mediaSeconds = Math.max(state.highlightMediaSeconds, currentTime);
      state.highlightMediaSeconds = mediaSeconds;
      const estimatedIndex = chunk && state.currentAudioEntry
        ? wordIndexAtChunkTime(state.currentAudioEntry, chunk, mediaSeconds)
        : state.currentWordIndex;
      const highlightIndex = chunk && state.currentAudioEntry
        ? wordIndexAtChunkTime(state.currentAudioEntry, chunk, mediaSeconds, {
          lagSeconds: wordHighlightLagSeconds(state.currentAudio.playbackRate),
          beforeFirstWordIndex: -1,
          minWordIndex: state.playbackStartWordIndex
        })
        : estimatedIndex;
      if (estimatedIndex !== state.currentWordIndex || highlightIndex !== state.highlightWordIndex) {
        setActiveByWord(estimatedIndex, "clock", highlightIndex);
      }
    }
  }

  function stopTimer() {
    if (state.timerId !== null) {
      cancelAnimationFrame(state.timerId);
      state.timerId = null;
    }
  }

  function startTimer() {
    stopTimer();
    const tick = () => {
      updatePlaybackTimer();
      state.timerId = requestAnimationFrame(tick);
    };
    state.timerId = requestAnimationFrame(tick);
  }

  return {
    wordHighlightLagSeconds,
    updatePlaybackTimer,
    startTimer,
    stopTimer
  };
}
