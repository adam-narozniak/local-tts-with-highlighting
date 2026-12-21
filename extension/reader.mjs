import { PasteHighlightRecording, traceHighlight, traceTimeline } from "./highlight-trace.mjs";
import { OpeningSpeechPreparation, PLAYBACK_LOOKAHEAD_SENTENCES } from "./speech-buffering.mjs";
import { RetainedAudioCache } from "./retained-audio-cache.mjs";
import {
  unwrapMarkdownPaste,
  rawTotalDurationSeconds as computeTotalDurationSeconds,
  rawElapsedDurationSeconds as computeElapsedDurationSeconds,
  chunkOffsetSeconds,
  createPasteAudioController,
  createPastePlaybackClock
} from "./paste-reader-playback.mjs";
import { ensureOfflineVoice, VOICE_UNAVAILABLE } from "./voice-setup.mjs";
import {
  createFloatingPlayer,
  normalizeSpeed,
  normalizeSpeedStep,
  normalizePlayerPlacement,
  clamp
} from "./floating-player-ui.mjs";

const {
  DEFAULT_OPTIONS, readStoredOptions, normalizeHighlightColor, normalizeLanguage, normalizeWordHighlightLagMs, tableReadingChanged
} = globalThis.LocalTtsConfig;
const ReaderCore = globalThis.LocalTtsReaderCore;

const DEFAULT_TEXT = "";

const SENTENCES_PER_AUDIO_CHUNK = 1;
const TRANSIENT_LOADING_DELAY_MS = 300;
const SENTENCE_HIGHLIGHT_NAME = "local-tts-current-sentence";

const state = {
  options: { ...DEFAULT_OPTIONS },
  catalog: { models: [] },
  rawText: DEFAULT_TEXT,
  preparedText: "",
  sentences: [],
  words: [],
  sentenceNodes: [],
  wordNodes: [],
  currentWordIndex: -1,
  highlightWordIndex: -1,
  currentSentenceIndex: -1,
  chunks: [],
  chunkDurations: [],
  audioCache: new RetainedAudioCache({
    currentEntry: () => state.currentAudioEntry,
    sizeOf: entry => (entry.url?.length || 0) * 2,
    dispose: entry => {
      entry.stale = true;
      if (entry.url?.startsWith("blob:")) URL.revokeObjectURL(entry.url);
      entry.url = ""; entry.metadata = null; entry.wordTimeline = [];
    }
  }),
  audioScopeKey: "",
  currentAudio: null,
  currentAudioEntry: null,
  activeChunkIndex: -1,
  playbackStartWordIndex: -1,
  highlightMediaSeconds: 0,
  playbackState: "idle",
  generationId: 0,
  playRequestId: 0,
  pendingPlayback: null,
  timerId: null,
  autoFollow: true,
  readerMode: false,
  finished: false,
  sourceIsMarkdown: false,
  fileDragDepth: 0,
  statusText: "Loading offline voices...",
  statusState: "busy",
  playbackSpeed: DEFAULT_OPTIONS.speed,
  pendingDefaultSpeed: null,
  suppressTransientLoading: false,
  transientLoadingTimer: null,
  transientLoadingStatus: "",
  player: null
};

const openingSpeech = new OpeningSpeechPreparation({
  eligible: () => state.options.preemptiveGeneration !== false && !document.hidden
    && !hasActivePlayback() && canUseChunkedAudio(),
  items: () => state.chunks,
  prepare: async chunk => (await ensureAudioChunk(chunk.index, { background: true })).status
});
const scheduleInitialPrefetch = () => openingSpeech.schedule();
let recording, documentTiming;
const {
  refreshAudioScope,
  disposeAudioCache,
  cacheKeyForChunk,
  ensureAudioChunk
} = createPasteAudioController({
  state,
  selectedModel,
  selectedVoice,
  timelineFromAlignedWords,
  sendMessage
});
const {
  wordHighlightLagSeconds,
  updatePlaybackTimer,
  startTimer,
  stopTimer
} = createPastePlaybackClock({
  state,
  normalizeWordHighlightLagMs,
  setActiveByWord,
  getRecording: () => recording
});

const els = {
  exportButton: document.querySelector("#exportButton"),
  timelineButton: document.querySelector("#timelineButton"),
  timelineWordsOption: document.querySelector("#timelineWordsOption"),
  timelineWords: document.querySelector("#timelineWords"),
  modeToggle: document.querySelector("#modeToggle"),
  modeLabel: document.querySelector("#modeLabel"),
  fileButton: document.querySelector("#fileButton"),
  fileInput: document.querySelector("#fileInput"),
  playerSlot: document.querySelector("#readerPlayerSlot"),
  documentSurface: document.querySelector(".document-surface"),
  textInput: document.querySelector("#textInput"),
  reader: document.querySelector("#reader")
};

init().catch(error => setStatus(error.message, "error"));

async function init() {
  els.textInput.value = DEFAULT_TEXT;
  state.player = createFloatingPlayer({ root: els.playerSlot, onAction: handlePlayerAction });
  state.player.closeButton.title = "Stop playback";
  state.player.closeButton.setAttribute("aria-label", "Stop playback");
  state.player.show();
  bindEvents();
  bindOptionUpdates();
  renderReader();
  renderPlayer();

  try {
    await loadExtensionState();
  } catch (error) {
    setStatus(error.message, "error");
  }
}

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response || !response.ok) {
        reject(new Error(response && response.error ? response.error : "Extension request failed."));
        return;
      }
      resolve(response);
    });
  });
}

async function loadExtensionState() {
  const optionsResponse = await sendMessage({ type: "getOptions" });
  state.options = normalizeOptions(optionsResponse.options || {});
  state.playbackSpeed = normalizeSpeed(state.options.speed);
  state.autoFollow = Boolean(state.options.autoFollow);
  const catalogResponse = await sendMessage({ type: "models" });
  state.catalog = catalogResponse.catalog || { models: [] };
  renderReader();
  warmSelectedModelVoice();
  scheduleInitialPrefetch();
  setStatus("Ready", "idle");
}

function normalizeOptions(stored) {
  const options = readStoredOptions(stored);
  return {
    ...options,
    language: normalizeLanguage(options.language || DEFAULT_OPTIONS.language),
    speed: normalizeSpeed(options.speed),
    speedStep: normalizeSpeedStep(options.speedStep),
    sentenceHighlightColor: normalizeHighlightColor(options.sentenceHighlightColor, DEFAULT_OPTIONS.sentenceHighlightColor),
    wordHighlightColor: normalizeHighlightColor(options.wordHighlightColor, DEFAULT_OPTIONS.wordHighlightColor),
    wordHighlightTextColor: normalizeHighlightColor(options.wordHighlightTextColor, DEFAULT_OPTIONS.wordHighlightTextColor),
    playerPlacement: normalizePlayerPlacement(options.playerPlacement)
  };
}

function visibleVoices(model) {
  if (!model || !Array.isArray(model.voices)) {
    return [];
  }
  return model.voices.filter(voice => voice.locale === state.options.language);
}

function selectedModel(preferredId = state.options.modelId) {
  const models = state.catalog.models || [];
  return models.find(model => model.id === preferredId)
    || models.find(model => model.id === state.catalog.defaultModelId)
    || models.find(model => model.available)
    || models[0]
    || null;
}

function selectedVoice() {
  const model = selectedModel();
  const voices = visibleVoices(model);
  return voices.find(voice => voice.id === state.options.voiceId) || voices[0] || null;
}

function setStatus(value, statusState = "idle") {
  state.statusText = value;
  state.statusState = statusState;
  renderPlayer();
}

function renderPlayer() {
  if (!state.player) {
    return;
  }
  els.timelineButton.hidden = !state.options.developerMode;
  els.timelineWordsOption.hidden = !state.options.developerMode;
  els.timelineButton.disabled = !recording;
  const placement = normalizePlayerPlacement(state.options.playerPlacement);
  document.body.dataset.playerPlacement = placement;
  state.player.setPlacement(placement);
  state.player.setSpeed(currentPlaybackSpeed());
  state.player.setFollow({
    enabled: Boolean(state.options.autoFollow),
    active: Boolean(state.options.autoFollow && state.autoFollow),
    disabled: false
  });
  state.player.setPlaybackButton(playbackButtonState());
  state.player.setProgress(playerProgress());
  state.player.setStatus(state.statusText, state.statusState);
  state.player.show();
  syncReaderHighlightStyles();
  updatePlayerCenter();
}

function syncReaderHighlightStyles() {
  const target = els.reader;
  const palette = highlightPaletteFromOptions(state.options);
  document.documentElement.style.setProperty("--local-tts-sentence-highlight", palette.sentenceBg);
  target.style.setProperty("--local-tts-sentence-bg", palette.sentenceBg);
  target.style.setProperty("--local-tts-sentence-ring", palette.sentenceRing);
  target.style.setProperty("--local-tts-word-bg", palette.wordBg);
  target.style.setProperty("--local-tts-word-ink", palette.wordInk);
  target.style.setProperty(
    "--local-tts-word-shadow",
    state.options.currentWordFrame ? palette.wordShadow : "none"
  );
}

function highlightPaletteFromOptions(options = {}) {
  const sentence = normalizeHighlightColor(options.sentenceHighlightColor, DEFAULT_OPTIONS.sentenceHighlightColor);
  const word = normalizeHighlightColor(options.wordHighlightColor, DEFAULT_OPTIONS.wordHighlightColor);
  const wordInk = normalizeHighlightColor(options.wordHighlightTextColor, DEFAULT_OPTIONS.wordHighlightTextColor);
  return {
    sentenceBg: hexToRgba(sentence, 0.46),
    sentenceRing: `0 0 0 2px ${hexToRgba(sentence, 0.36)}`,
    wordBg: word,
    wordInk,
    wordShadow: `0 0 0 1px ${hexToRgba(wordInk, 0.72)}, 0 0 0 3px ${hexToRgba(word, 0.26)}`
  };
}

function hexToRgba(value, alpha) {
  const color = normalizeHighlightColor(value, "#000000");
  const red = Number.parseInt(color.slice(1, 3), 16);
  const green = Number.parseInt(color.slice(3, 5), 16);
  const blue = Number.parseInt(color.slice(5, 7), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function playbackButtonState() {
  const disabled = !state.words.length;
  if (state.suppressTransientLoading && (state.playbackState === "generating" || state.playbackState === "starting")) {
    return { icon: "pause", label: "Pause reading", disabled };
  }
  if (state.playbackState === "generating") {
    return { icon: "loading", label: "Pause generation", disabled };
  }
  if (state.playbackState === "starting") {
    return { icon: "loading", label: "Starting playback", disabled: disabled || !state.currentAudio };
  }
  if (state.playbackState === "playing") {
    return { icon: "pause", label: "Pause reading", disabled };
  }
  if (state.playbackState === "paused") {
    return { icon: "play", label: "Resume reading", disabled };
  }
  return { icon: "play", label: "Read from beginning", disabled };
}

function playerProgress() {
  const speed = currentPlaybackSpeed();
  const rawTotalSeconds = rawTotalDurationSeconds();
  const rawElapsedSeconds = state.finished ? rawTotalSeconds : clamp(rawElapsedDurationSeconds(), 0, rawTotalSeconds || Infinity);
  return {
    elapsedSeconds: speed ? rawElapsedSeconds / speed : rawElapsedSeconds,
    totalSeconds: speed ? rawTotalSeconds / speed : rawTotalSeconds,
    currentWords: state.finished ? state.words.length : Math.max(0, state.currentWordIndex + 1),
    totalWords: state.words.length
  };
}

function currentPlaybackSpeed() {
  return normalizeSpeed(state.playbackSpeed ?? state.options.speed);
}

function rawTotalDurationSeconds() {
  return computeTotalDurationSeconds(state, selectedModel()?.baseWpm || 175);
}

function rawElapsedDurationSeconds() {
  return computeElapsedDurationSeconds(state, selectedModel()?.baseWpm || 175);
}

function updatePlayerCenter() {
  if (!state.player) {
    return;
  }
  const target = state.readerMode ? els.reader : document.querySelector(".document-card");
  const rect = target && typeof target.getBoundingClientRect === "function" ? target.getBoundingClientRect() : null;
  state.player.updateReadableCenter(rect);
}

function htmlEscape(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function cleanMarkdownInline(value) {
  return String(value || "")
    .replace(/\\\|/g, "|")
    .replace(/<br\s*\/?>/gi, "; ")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~]{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitMarkdownTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let current = "";
  let escaped = false;

  for (const character of trimmed) {
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      current += character;
      continue;
    }
    if (character === "|") {
      cells.push(cleanMarkdownInline(current));
      current = "";
      continue;
    }
    current += character;
  }

  cells.push(cleanMarkdownInline(current));
  return cells;
}

function isMarkdownTableSeparator(line) {
  const cells = splitMarkdownTableRow(line);
  return cells.length > 1 && cells.every(cell => /^:?-{3,}:?$/.test(cell.replace(/\s+/g, "")));
}

function isMarkdownTableStart(headerLine, separatorLine) {
  return headerLine && separatorLine && headerLine.includes("|") && isMarkdownTableSeparator(separatorLine);
}

function isMarkdownTableRow(line) {
  return line && line.includes("|") && line.trim() !== "";
}

function formatMarkdownTable(headers, rows, options) {
  const columnNames = headers.map((header, index) => header || `Column ${index + 1}`);
  const rowCount = rows.length;
  const intro = options.announceTableSize
    ? `Table with ${columnNames.length} ${columnNames.length === 1 ? "column" : "columns"} and ${rowCount} ${rowCount === 1 ? "row" : "rows"}. Columns: ${columnNames.join(", ")}.`
    : `Columns: ${columnNames.join(", ")}.`;
  const narratedRows = rows.map((row, rowIndex) => {
    const cells = columnNames.map((columnName, cellIndex) => {
      const value = row[cellIndex] || "blank";
      return options.repeatTableColumnNames === true ? `${columnName}: ${value}` : value;
    });
    return `${ReaderCore.tableRowPrefix(rowIndex, options)}${cells.join(". ")}.`;
  });

  return [intro, ...narratedRows].join("\n");
}

function markdownToText(markdown, options) {
  // Front matter can only start the document. Later --- lines can separate sections.
  const lines = markdown
    .replace(/^\s*---[ \t]*(?=\r?\n)[\s\S]*?\n---[ \t]*(?:\r?\n|$)/, "")
    .replace(/```[\s\S]*?```/g, "\n")
    .split(/\r?\n/);
  const output = [];
  let index = 0;

  while (index < lines.length) {
    // Applying list cleanup to a narrated row like "42. Ada." would drop the first cell.
    const proseStart = index;
    while (index < lines.length && !isMarkdownTableStart(lines[index], lines[index + 1])) {
      index += 1;
    }
    if (index > proseStart) {
      output.push(cleanMarkdownProse(lines.slice(proseStart, index).join("\n")));
    }
    if (index === lines.length) break;

    const headers = splitMarkdownTableRow(lines[index]);
    const rows = [];
    index += 2;

    while (index < lines.length && isMarkdownTableRow(lines[index])) {
      if (!isMarkdownTableSeparator(lines[index])) {
        rows.push(splitMarkdownTableRow(lines[index]));
      }
      index += 1;
    }

    output.push(formatMarkdownTable(headers, rows, options));
  }

  return output.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function ensureSentenceTerminator(text) {
  return ReaderCore.ensureSentenceTerminator(text);
}

function formatMarkdownListItem(text) {
  return ensureSentenceTerminator(String(text || "").replace(/^\[[ xX]\]\s+/, ""));
}

function cleanMarkdownProse(markdown) {
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+(.+)$/gm, (_, heading) => ensureSentenceTerminator(heading.replace(/\s+#+\s*$/, "")))
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+]\s+(.+)$/gm, (_, item) => formatMarkdownListItem(item))
    .replace(/^\s*\d+[.)]\s+(.+)$/gm, (_, item) => formatMarkdownListItem(item))
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~]{1,3}/g, "")
    .replace(/[ \t]+\n/g, "\n");
}

function getReadableText() {
  const raw = unwrapMarkdownPaste(els.textInput.value);
  const text = shouldCleanMarkdown(raw)
    ? markdownToText(raw, state.options)
    : raw.trim();
  return ReaderCore.normalizeArrowSeparators(text || "");
}

function shouldCleanMarkdown(value) {
  return state.sourceIsMarkdown || looksLikeMarkdown(value);
}

function looksLikeMarkdown(value) {
  const text = String(value || "");
  if (!text.trim()) {
    return false;
  }
  if (/```|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)/.test(text)) {
    return true;
  }
  if (/^\s{0,3}(?:#{1,6}\s+\S|>\s+\S|[-*+]\s+\S|\d+[.)]\s+\S)/m.test(text)) {
    return true;
  }
  if (/`[^`\n]+`/.test(text) || /(?:^|\s)[*_~]{1,3}\S(?:.*\S)?[*_~]{1,3}(?:\s|$)/.test(text)) {
    return true;
  }
  const lines = text.split(/\r?\n/);
  return lines.some((line, index) => isMarkdownTableStart(line, lines[index + 1]));
}

function setReaderMode(enabled) {
  state.readerMode = enabled;
  els.textInput.hidden = enabled;
  els.reader.hidden = !enabled;
  els.modeToggle.checked = enabled;
  els.modeLabel.textContent = enabled ? "Read-only" : "Edit";
  els.modeToggle.setAttribute("aria-label", enabled ? "Switch to edit mode" : "Switch to read-only mode");
  updatePlayerCenter();
}

function renderReader() {
  const started = state.options.developerMode ? performance.now() : 0;
  const wasHighlighted = state.highlightWordIndex >= 0;
  clearCssSentenceHighlight();
  const text = getReadableText();
  state.preparedText = text;
  state.sentences = ReaderCore.segmentSentenceRanges(text, state.options.language);
  state.words = ReaderCore.wordRangesFromText(text);
  state.chunks = buildAudioChunks(text);
  const planned = state.options.developerMode ? performance.now() : 0;
  state.sentenceNodes = [];
  state.wordNodes = [];
  state.currentWordIndex = -1;
  state.highlightWordIndex = -1;
  state.currentSentenceIndex = -1;
  state.finished = false;
  refreshAudioScope(text);

  if (!text) {
    els.reader.innerHTML = "";
    if (wasHighlighted && recording?.status === "recording") recording.applied(els.reader, "render", -1, -1);
    updateMeta();
    return;
  }

  // A single inline formatting context makes Chrome rebuild accessibility data
  // for the entire book as highlights move. Keep each source paragraph local.
  const parts = ['<span class="reader-paragraph">'];
  let cursor = 0;
  let wordCursor = 0;

  state.sentences.forEach((sentence, sentenceIndex) => {
    const separator = text.slice(cursor, sentence.start);
    if (sentenceIndex > 0 && separator.includes("\n")) {
      parts.push("</span>", htmlEscape(separator), '<span class="reader-paragraph">');
    } else {
      parts.push(htmlEscape(separator));
    }
    parts.push(`<span class="local-tts-sentence" data-sentence-index="${sentenceIndex}">`);
    let sentenceCursor = sentence.start;

    while (wordCursor < state.words.length && state.words[wordCursor].end <= sentence.start) {
      wordCursor += 1;
    }

    let localWordCursor = wordCursor;
    while (localWordCursor < state.words.length && state.words[localWordCursor].start < sentence.end) {
      const word = state.words[localWordCursor];
      if (sentenceCursor < word.start) {
        parts.push(htmlEscape(text.slice(sentenceCursor, word.start)));
      }
      parts.push(`<span class="local-tts-word" data-word-index="${localWordCursor}" data-local-tts-word-index="${localWordCursor}">${htmlEscape(text.slice(word.start, word.end))}</span>`);
      sentenceCursor = word.end;
      localWordCursor += 1;
    }

    // Intl.Segmenter includes the terminating newline in the preceding
    // sentence. Keep that literal separator between the paragraph boxes so
    // selection, copy and character offsets retain the original line breaks.
    const end = text[sentence.end - 1] === "\n" ? sentence.end - 1 : sentence.end;
    parts.push(htmlEscape(text.slice(sentenceCursor, end)), "</span>");
    cursor = end;
    wordCursor = localWordCursor;
  });

  if (cursor < text.length) {
    parts.push(htmlEscape(text.slice(cursor)));
  }

  parts.push("</span>");
  els.reader.innerHTML = parts.join("");
  if (wasHighlighted && recording?.status === "recording") recording.applied(els.reader, "render", -1, -1);
  state.sentenceNodes = [...els.reader.querySelectorAll(".local-tts-sentence")];
  state.wordNodes = [...els.reader.querySelectorAll(".local-tts-word")];
  if (state.options.developerMode) {
    documentTiming = traceHighlight("document", {
      surface: "paste", inputChars: els.textInput.value.length, preparedChars: text.length,
      words: state.words.length, sentences: state.sentences.length, chunks: state.chunks.length,
      preparationMs: planned - started, renderMs: performance.now() - planned
    });
  }
  updateMeta();
  scheduleInitialPrefetch();
}

function updateMeta() {
  renderPlayer();
}

function firstWordIndexAtOrAfter(charIndex) {
  const index = state.words.findIndex(word => word.start >= charIndex);
  return index === -1 ? state.words.length : index;
}

function buildAudioChunks(text) {
  if (!state.sentences.length || !state.words.length) {
    return [];
  }

  const chunks = [];
  for (let sentenceIndex = 0; sentenceIndex < state.sentences.length; sentenceIndex += SENTENCES_PER_AUDIO_CHUNK) {
    const sentenceEndIndex = Math.min(state.sentences.length, sentenceIndex + SENTENCES_PER_AUDIO_CHUNK);
    const firstSentence = state.sentences[sentenceIndex];
    const lastSentence = state.sentences[sentenceEndIndex - 1];
    const wordStartIndex = firstWordIndexAtOrAfter(firstSentence.start);
    const wordEndIndex = firstWordIndexAtOrAfter(lastSentence.end);
    const chunkText = text.slice(firstSentence.start, lastSentence.end).trim();
    if (wordStartIndex >= wordEndIndex || !chunkText) {
      continue;
    }
    chunks.push({
      index: chunks.length,
      sentenceStart: sentenceIndex,
      sentenceEnd: sentenceEndIndex,
      startChar: firstSentence.start,
      endChar: lastSentence.end,
      wordStartIndex,
      wordEndIndex,
      text: chunkText
    });
  }

  if (!chunks.length) {
    const startChar = state.words[0].start;
    const endChar = state.words[state.words.length - 1].end;
    chunks.push({
      index: 0,
      sentenceStart: 0,
      sentenceEnd: state.sentences.length,
      startChar,
      endChar,
      wordStartIndex: 0,
      wordEndIndex: state.words.length,
      text: text.slice(startChar, endChar).trim()
    });
  }

  return chunks;
}

function chunkIndexForChar(charIndex) {
  const index = state.chunks.findIndex(chunk => charIndex >= chunk.startChar && charIndex < chunk.endChar);
  if (index !== -1) {
    return index;
  }
  return state.chunks.length ? state.chunks.length - 1 : -1;
}

function findWordIndexAtOrAfter(charIndex) {
  if (!state.words.length) {
    return -1;
  }
  let low = 0;
  let high = state.words.length - 1;
  let candidate = state.words.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const word = state.words[mid];
    if (charIndex < word.start) {
      candidate = mid;
      high = mid - 1;
    } else if (charIndex >= word.end) {
      low = mid + 1;
    } else {
      return mid;
    }
  }
  return candidate;
}

function findSentenceIndexForChar(charIndex) {
  for (let index = 0; index < state.sentences.length; index += 1) {
    const sentence = state.sentences[index];
    if (charIndex >= sentence.start && charIndex < sentence.end) {
      return index;
    }
  }
  return state.sentences.length ? state.sentences.length - 1 : -1;
}

function setActiveByWord(wordIndex, cause, highlightWordIndex = wordIndex) {
  state.currentWordIndex = wordIndex;
  const previous = state.highlightWordIndex;
  if (previous !== highlightWordIndex) setHighlightedWord(highlightWordIndex, cause);
  state.player.setProgress(playerProgress());
}

function setHighlightedWord(wordIndex, cause) {
  if (state.highlightWordIndex >= 0 && state.wordNodes[state.highlightWordIndex]) {
    state.wordNodes[state.highlightWordIndex].classList.remove("is-current");
  }
  if (state.currentSentenceIndex >= 0 && state.sentenceNodes[state.currentSentenceIndex]) {
    toggleSentenceClass(state.currentSentenceIndex, false);
  }
  clearCssSentenceHighlight();

  state.highlightWordIndex = wordIndex;
  const word = state.words[wordIndex];
  state.currentSentenceIndex = word ? findSentenceIndexForChar(word.start) : -1;

  if (state.currentSentenceIndex >= 0 && state.sentenceNodes[state.currentSentenceIndex]) {
    if (!updateCssSentenceHighlight(state.currentSentenceIndex)) {
      toggleSentenceClass(state.currentSentenceIndex, true);
    }
  }
  const node = state.wordNodes[wordIndex];
  node?.classList.add("is-current");
  if (recording?.status === "recording") recording.applied(els.reader, cause, wordIndex, state.currentWordIndex);
  if (node && state.options.autoFollow && state.autoFollow) {
    node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }
}

function toggleSentenceClass(sentenceIndex, enabled) {
  const sentenceNode = state.sentenceNodes[sentenceIndex];
  if (!sentenceNode) {
    return;
  }
  sentenceNode
    .querySelectorAll(".local-tts-word")
    .forEach(node => node.classList.toggle("is-current-sentence", enabled));
}

function updateCssSentenceHighlight(sentenceIndex) {
  const sentenceNode = state.sentenceNodes[sentenceIndex];
  if (!sentenceNode || !("Highlight" in window) || !window.CSS || !window.CSS.highlights) {
    return false;
  }
  try {
    const range = document.createRange();
    range.selectNodeContents(sentenceNode);
    window.CSS.highlights.set(SENTENCE_HIGHLIGHT_NAME, new window.Highlight(range));
    return true;
  } catch (error) {
    clearCssSentenceHighlight();
    return false;
  }
}

function clearCssSentenceHighlight() {
  if (window.CSS && window.CSS.highlights) {
    window.CSS.highlights.delete(SENTENCE_HIGHLIGHT_NAME);
  }
}

function canUseChunkedAudio() {
  const model = selectedModel();
  return Boolean(model && model.available && state.chunks.length);
}

function timingWordsForChunk(chunk) {
  const raw = state.preparedText.slice(chunk.startChar, chunk.endChar);
  const trimOffset = chunk.startChar + (raw.length - raw.trimStart().length);
  return state.words.slice(chunk.wordStartIndex, chunk.wordEndIndex)
    .map(word => ({
      text: word.text || state.preparedText.slice(word.start, word.end),
      start: Math.max(0, word.start - trimOffset),
      end: Math.max(0, word.end - trimOffset)
    }));
}

function timelineFromAlignedWords(chunk, wordTimings) {
  return ReaderCore.timelineFromAlignedWords({ text: chunk.text, timingWords: timingWordsForChunk(chunk) }, wordTimings, 0, {
    wordIndexOffset: chunk.wordStartIndex
  });
}

function buildChunkWordTimeline(chunk, durationSeconds, speechStartSeconds = 0, speechEndSeconds = durationSeconds) {
  return ReaderCore.buildEstimatedTimeline({
    text: chunk.text,
    timingWords: timingWordsForChunk(chunk)
  }, durationSeconds, speechStartSeconds, speechEndSeconds, {
    wordIndexOffset: chunk.wordStartIndex
  });
}

function prefetchChunksFrom(startIndex, count) {
  if (!canUseChunkedAudio()) {
    return;
  }
  for (let offset = 0; offset < count; offset += 1) {
    const chunkIndex = startIndex + offset;
    if (chunkIndex >= state.chunks.length) {
      return;
    }
    ensureAudioChunk(chunkIndex).catch(() => {});
  }
}

function waitForMetadata(audio) {
  if (audio.readyState >= 1 && Number.isFinite(audio.duration)) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    audio.addEventListener("loadedmetadata", resolve, { once: true });
    audio.addEventListener("error", () => reject(new Error("Audio metadata failed to load.")), { once: true });
  });
}

async function playFrom(charOffset = 0) {
  // Clicking a word while reading seeks within the already prepared document.
  const activePlayback = hasActivePlayback();
  if (!activePlayback) renderReader();
  openingSpeech.cancel();
  if (!state.preparedText || !state.words.length) {
    setStatus("Add text to play", "idle");
    return;
  }

  if (!selectedModel()?.available) {
    setStatus(VOICE_UNAVAILABLE, "error");
    return;
  }

  state.voiceSetupAbort?.abort();
  const setup = new AbortController();
  state.voiceSetupAbort = setup;
  if (!activePlayback) {
    state.playbackState = "starting";
    setStatus("Preparing audio", "busy");
  }
  try {
    const downloaded = await ensureOfflineVoice(sendMessage, { signal: setup.signal });
    if (setup.signal.aborted) return;
    if (!downloaded) {
      if (!state.currentAudio) stopPlayback("Ready");
      return;
    }
  } catch (error) {
    if (!setup.signal.aborted) stopPlayback(error.message, "error");
    return;
  }
  const wordIndex = findWordIndexAtOrAfter(charOffset);
  const baseWord = state.words[wordIndex] || state.words[0];
  const chunkIndex = chunkIndexForChar(baseWord.start);
  if (chunkIndex === -1) {
    stopPlayback("No audio chunk available", "error");
    return;
  }

  clearAudio();
  state.generationId += 1;
  if (!activePlayback && state.pendingDefaultSpeed !== null) {
    state.playbackSpeed = state.pendingDefaultSpeed;
    state.pendingDefaultSpeed = null;
  }
  state.finished = false;
  state.playbackStartWordIndex = wordIndex >= 0 ? wordIndex : 0;
  if (state.options.developerMode) {
    if (recording?.status !== "recording") {
      const ranges = state.words.map((word, index) => [
        word.start, word.end, Number(state.wordNodes[index]?.parentElement.dataset.sentenceIndex ?? -1)
      ]);
      recording = new PasteHighlightRecording(els.textInput.value, {
        words: ranges.length, sentences: state.sentences.length, ranges,
        preparationMs: documentTiming?.preparationMs, renderMs: documentTiming?.renderMs
      }, { requestedDevice: state.options.useGpu ? "gpu" : "cpu", rate: currentPlaybackSpeed(),
        lagMs: normalizeWordHighlightLagMs(state.options.wordHighlightLagMs) }, state.wordNodes.map(node => node.textContent));
    }
    recording.beginRun(state.generationId, wordIndex, normalizeWordHighlightLagMs(state.options.wordHighlightLagMs));
  }
  state.autoFollow = true;
  setReaderMode(true);
  setActiveByWord(state.playbackStartWordIndex, activePlayback || charOffset ? "seek" : "start");
  playNeuralChunk(chunkIndex, state.playbackStartWordIndex, state.generationId);
}

async function playNeuralChunk(chunkIndex, wordIndex, runId, options = {}) {
  const chunk = state.chunks[chunkIndex];
  if (!chunk || runId !== state.generationId) {
    return;
  }
  if (options.continuous) {
    suppressTransientLoading(runId);
  } else {
    clearTransientLoadingSuppression();
  }

  state.pendingPlayback = { chunkIndex, wordIndex, runId };
  const cached = state.audioCache.get(cacheKeyForChunk(chunkIndex));
  const needsWait = !cached || cached.status !== "ready";
  if (needsWait) {
    state.playbackState = "generating";
    const start = chunk.sentenceStart + 1;
    const end = chunk.sentenceEnd;
    setPlaybackLoadingStatus(start === end ? `Generating sentence ${start}` : `Generating sentences ${start}-${end}`);
  }

  try {
    const activeChunk = ensureAudioChunk(chunkIndex);
    prefetchChunksFrom(chunkIndex + 1, PLAYBACK_LOOKAHEAD_SENTENCES);
    const entry = await activeChunk;
    if (runId !== state.generationId) {
      return;
    }
    if (state.playbackState === "paused" && state.pendingPlayback && state.pendingPlayback.runId === runId) {
      clearTransientLoadingSuppression();
      setStatus("Paused", "paused");
      return;
    }
    state.pendingPlayback = null;
    await playChunkEntry(entry, chunk, wordIndex, runId);
  } catch (error) {
    if (runId !== state.generationId) {
      return;
    }
    recording?.end("error");
    clearTransientLoadingSuppression();
    state.pendingPlayback = null;
    state.playbackState = "idle";
    stopTimer();
    setStatus(error.message || "Audio generation failed", "error");
  }
}

async function playChunkEntry(entry, chunk, wordIndex, runId) {
  if (runId !== state.generationId) {
    return;
  }
  clearAudio();

  const audio = new Audio(entry.url);
  audio.playbackRate = currentPlaybackSpeed();
  if (recording?.status === "recording") recording.attach(audio, chunk.index);
  state.currentAudio = audio;
  // Each chunk and explicit word seek gets a new media element and clock.
  state.highlightMediaSeconds = 0;
  state.currentAudioEntry = entry;
  state.activeChunkIndex = chunk.index;
  state.playbackStartWordIndex = wordIndex;
  state.playbackState = "starting";
  setPlaybackLoadingStatus("Starting playback");

  audio.ontimeupdate = () => {
    if (state.currentAudio === audio) state.player.setProgress(playerProgress());
  };

  audio.onplaying = () => {
    if (runId !== state.generationId || state.currentAudio !== audio) {
      return;
    }
    clearTransientLoadingSuppression();
    if (state.timerId === null) startTimer();
    state.playbackState = "playing";
    setStatus("Reading", "reading");
  };

  audio.onpause = () => {
    if (runId !== state.generationId || state.currentAudio !== audio || audio.ended) {
      return;
    }
    clearTransientLoadingSuppression();
    stopTimer();
    state.playbackState = "paused";
    setStatus("Paused", "paused");
  };

  audio.onended = () => {
    if (runId !== state.generationId) {
      return;
    }
    stopTimer();
    state.currentAudio = null;
    state.currentAudioEntry = null;
    state.playRequestId += 1;
    const nextChunkIndex = chunk.index + 1;
    if (nextChunkIndex < state.chunks.length) {
      playNeuralChunk(nextChunkIndex, state.chunks[nextChunkIndex].wordStartIndex, runId, { continuous: true });
      return;
    }
    clearTransientLoadingSuppression();
    state.activeChunkIndex = -1;
    state.playbackState = "idle";
    state.finished = true;
    setActiveByWord(state.words.length - 1, "finished");
    recording?.end("finished");
    setStatus("Finished", "idle");
  };

  audio.onerror = () => {
    if (runId !== state.generationId) {
      return;
    }
    stopTimer();
    recording?.end("error");
    state.currentAudio = null;
    state.currentAudioEntry = null;
    state.activeChunkIndex = -1;
    state.playbackState = "idle";
    state.playRequestId += 1;
    clearTransientLoadingSuppression();
    setStatus("Audio playback error", "error");
  };

  await waitForMetadata(audio);
  if (runId !== state.generationId) {
    return;
  }
  entry.duration = Number.isFinite(audio.duration) ? audio.duration : entry.duration;
  state.chunkDurations[chunk.index] = entry.duration;
  if (!entry.wordTimeline?.length) {
    entry.estimatedTimeline = true;
    entry.wordTimeline = buildChunkWordTimeline(chunk, entry.duration, entry.speechStart, entry.speechEnd || entry.duration);
  }

  if (state.options.developerMode) {
    const plan = traceTimeline({
      surface: "paste", run: runId, chunk: chunk.index, startChar: chunk.startChar, endChar: chunk.endChar,
      startWord: chunk.wordStartIndex,
      endWord: chunk.wordEndIndex, fromWord: wordIndex, rate: audio.playbackRate,
      lagMs: wordHighlightLagSeconds(audio.playbackRate) * 1000
    }, entry, index => index, Boolean(entry.estimatedTimeline), state.words.slice(chunk.wordStartIndex, chunk.wordEndIndex));
    recording?.record("timeline", plan);
  }
  const startSeconds = chunkOffsetSeconds(entry, chunk, wordIndex);
  if (startSeconds > 0 && Number.isFinite(startSeconds)) {
    audio.currentTime = startSeconds;
  }
  setActiveByWord(wordIndex, "chunkStart");
  startTimer();
  updatePlaybackTimer();
  const playRequestId = ++state.playRequestId;
  let playError = null;
  try {
    await audio.play();
  } catch (error) {
    playError = error;
  }
  if (runId !== state.generationId || playRequestId !== state.playRequestId) {
    return;
  }
  if (playError) {
    if (playError.name === "AbortError") {
      state.playbackState = state.currentAudio === audio ? "paused" : "idle";
      clearTransientLoadingSuppression();
      renderPlayer();
      return;
    }
    throw playError;
  }
  state.playbackState = audio.paused ? "paused" : "playing";
  clearTransientLoadingSuppression();
  setStatus(state.playbackState === "paused" ? "Paused" : "Reading", state.playbackState === "paused" ? "paused" : "reading");
  prefetchChunksFrom(chunk.index + 1, PLAYBACK_LOOKAHEAD_SENTENCES);
}

function suppressTransientLoading(runId) {
  clearTransientLoadingSuppression();
  state.suppressTransientLoading = true;
  state.transientLoadingTimer = window.setTimeout(() => {
    state.transientLoadingTimer = null;
    if (runId !== state.generationId || !state.suppressTransientLoading || !isPlaybackLoadingState()) {
      return;
    }
    state.suppressTransientLoading = false;
    renderPlayer();
    if (state.transientLoadingStatus) {
      setStatus(state.transientLoadingStatus, "busy");
    }
  }, TRANSIENT_LOADING_DELAY_MS);
}

function clearTransientLoadingSuppression() {
  if (state.transientLoadingTimer) {
    window.clearTimeout(state.transientLoadingTimer);
    state.transientLoadingTimer = null;
  }
  state.suppressTransientLoading = false;
  state.transientLoadingStatus = "";
}

function isPlaybackLoadingState() {
  return state.playbackState === "generating" || state.playbackState === "starting";
}

function setPlaybackLoadingStatus(value) {
  state.transientLoadingStatus = value;
  if (!state.suppressTransientLoading) {
    setStatus(value, "busy");
  }
}

function pauseOrResume() {
  if (state.playbackState === "idle") {
    if (state.finished) {
      playFrom(0);
      return;
    }
    const word = state.words[state.currentWordIndex] || state.words[0];
    playFrom(word ? word.start : 0);
    return;
  }

  if (state.playbackState === "generating") {
    clearTransientLoadingSuppression();
    state.playbackState = "paused";
    state.playRequestId += 1;
    setStatus("Paused", "paused");
    return;
  }

  if (!state.currentAudio) {
    const pending = state.pendingPlayback;
    if (state.playbackState === "paused" && pending && pending.runId === state.generationId) {
      clearTransientLoadingSuppression();
      state.playbackState = "generating";
      state.autoFollow = true;
      setStatus("Resuming...", "busy");
      playNeuralChunk(pending.chunkIndex, pending.wordIndex, pending.runId);
    }
    return;
  }

  if (state.playbackState === "paused" || state.currentAudio.paused) {
    clearTransientLoadingSuppression();
    state.autoFollow = true;
    state.playbackState = "starting";
    setStatus("Starting playback", "busy");
    const audio = state.currentAudio;
    const playRequestId = ++state.playRequestId;
    audio.play()
      .then(() => {
        if (state.currentAudio === audio && state.playRequestId === playRequestId) {
          state.playbackState = audio.paused ? "paused" : "playing";
          setStatus(state.playbackState === "paused" ? "Paused" : "Reading", state.playbackState === "paused" ? "paused" : "reading");
        }
      })
      .catch(error => {
        if (state.currentAudio === audio && state.playRequestId === playRequestId) {
          state.playbackState = "paused";
          setStatus(error.message || "Audio playback error", "error");
        }
      });
    renderPlayer();
    return;
  }

  state.playbackState = "paused";
  state.playRequestId += 1;
  clearTransientLoadingSuppression();
  state.currentAudio.pause();
  setStatus("Paused", "paused");
}

function stopPlayback(status = "Stopped", statusState = "idle") {
  state.voiceSetupAbort?.abort();
  state.generationId += 1;
  clearTransientLoadingSuppression();
  clearAudio();
  state.pendingPlayback = null;
  state.playbackState = "idle";
  state.finished = false;
  state.autoFollow = Boolean(state.options.autoFollow);
  stopTimer();
  setActiveByWord(-1, "stop");
  recording?.end("stopped");
  setStatus(status, statusState);
}

function clearAudio() {
  stopTimer();
  recording?.detach();
  state.voiceSetupAbort?.abort();
  if (state.currentAudio) {
    const audio = state.currentAudio;
    state.currentAudio = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  state.currentAudioEntry = null;
  state.activeChunkIndex = -1;
  state.playbackStartWordIndex = -1;
  state.playRequestId += 1;
}

function hasActivePlayback() {
  return state.playbackState === "generating"
    || state.playbackState === "starting"
    || state.playbackState === "playing"
    || state.playbackState === "paused"
    || Boolean(state.currentAudio || state.pendingPlayback);
}

function handlePlayerAction(action) {
  if (action === "pause") {
    pauseOrResume();
  } else if (action === "speed-decrease") {
    setSpeed(currentPlaybackSpeed() - normalizeSpeedStep(state.options.speedStep));
  } else if (action === "speed-increase") {
    setSpeed(currentPlaybackSpeed() + normalizeSpeedStep(state.options.speedStep));
  } else if (action === "toggle-follow") {
    toggleFollowPreference();
  } else if (action === "close") {
    stopPlayback();
  }
}

function setSpeed(value, options = {}) {
  state.playbackSpeed = normalizeSpeed(value);
  if (!hasActivePlayback()) {
    state.pendingDefaultSpeed = null;
  }
  applyPlaybackSpeed();
  updateMeta();
  if (options.saveDefault) {
    state.options.speed = state.playbackSpeed;
    saveOptions({ speed: state.options.speed }).catch(error => setStatus(error.message || "Could not save speed", "error"));
  }
}

function applyPlaybackSpeed() {
  const audio = state.currentAudio;
  const rate = currentPlaybackSpeed();
  if (!audio || rate === audio.playbackRate) return;
  audio.playbackRate = rate;
  recording?.record("settings", { lagSettingMs: normalizeWordHighlightLagMs(state.options.wordHighlightLagMs) });
}

function toggleFollowPreference() {
  const shouldFollow = !(state.options.autoFollow && state.autoFollow);
  state.options.autoFollow = shouldFollow;
  state.autoFollow = shouldFollow;
  renderPlayer();
  saveOptions({ autoFollow: shouldFollow }).catch(error => setStatus(error.message || "Could not save follow setting", "error"));
}

async function saveOptions(changes) {
  await sendMessage({ type: "saveOptions", options: changes });
}

function warmSelectedModelVoice() {
  const model = selectedModel();
  if (!model || !model.available) {
    return;
  }
  const voice = selectedVoice();
  sendMessage({
    type: "warm",
    payload: {
      modelId: model.id,
      voiceId: voice ? voice.id : "default",
      language: state.options.language
    }
  }).catch(() => {});
}

async function exportAudio() {
  if (!hasActivePlayback()) renderReader();
  if (!state.preparedText) {
    setStatus("Add text before export", "idle");
    return;
  }

  els.exportButton.disabled = true;
  els.exportButton.textContent = "Exporting audio";
  setStatus("Exporting", "busy");

  try {
    const model = selectedModel();
    const voice = selectedVoice();
    if (!model?.available || !voice) throw new Error(VOICE_UNAVAILABLE);
    const exportChunks = state.chunks.map(chunk => chunk.text);
    const speed = currentPlaybackSpeed();
    if (!await ensureOfflineVoice(sendMessage)) {
      setStatus("Export cancelled", "idle");
      return;
    }
    const audioContext = new AudioContext({ sampleRate: 24000 });
    let blob;
    try {
      const parts = [];
      for (const text of exportChunks) {
        const result = await sendMessage({ type: "synthesizeReader", payload: { text, voiceId: voice.id, modelId: model.id, speed } });
        const response = await fetch(`data:audio/wav;base64,${result.audioBase64}`);
        const audio = await audioContext.decodeAudioData(await response.arrayBuffer());
        parts.push(audio.getChannelData(0));
      }
      const samples = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
      let cursor = 0;
      for (const part of parts) { samples.set(part, cursor); cursor += part.length; }
      const { encodeWav } = await import("./wav-encoder.mjs");
      blob = new Blob([encodeWav(samples, audioContext.sampleRate)], { type: "audio/wav" });
    } finally { await audioContext.close(); }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "local-tts.wav";
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus("Exported WAV", "idle");
  } catch (error) {
    setStatus(error.message || "Export failed", "error");
  } finally {
    els.exportButton.disabled = false;
    els.exportButton.textContent = "Export audio";
  }
}

function handleFile(file) {
  if (!file) {
    return;
  }
  state.voiceSetupAbort?.abort();
  const reader = new FileReader();
  reader.onload = () => {
    if (hasActivePlayback()) {
      stopPlayback();
    }
    state.rawText = String(reader.result || "");
    state.sourceIsMarkdown = /\.md(?:own)?$/i.test(file.name);
    els.textInput.value = state.rawText;
    setReaderMode(false);
    renderReader();
    setStatus("Ready", "idle");
  };
  reader.readAsText(file);
}

function fileFromDrop(event) {
  const files = event.dataTransfer && event.dataTransfer.files ? [...event.dataTransfer.files] : [];
  return files.find(file => /^text\//i.test(file.type) || /\.(?:txt|md|markdown)$/i.test(file.name)) || files[0] || null;
}

function hasDraggedFile(event) {
  const types = event.dataTransfer && event.dataTransfer.types ? [...event.dataTransfer.types] : [];
  return types.includes("Files");
}

function setFileDragging(enabled) {
  if (!enabled) {
    state.fileDragDepth = 0;
  }
  els.documentSurface.classList.toggle("is-file-dragging", Boolean(enabled));
}

function disableAutoFollowFromUserScroll(event) {
  if (!hasActivePlayback()) {
    return;
  }
  const target = event.target;
  if (target && ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName)) {
    return;
  }
  state.autoFollow = false;
  renderPlayer();
}

function disableAutoFollowFromScrollKey(event) {
  const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
  if (scrollKeys.has(event.key)) {
    disableAutoFollowFromUserScroll(event);
  }
}

function keyboardShortcutAction(event) {
  if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || editableShortcutTarget(event.target)) {
    return "";
  }
  if (state.options.keyboardShortcutsEnabled === false) {
    return "";
  }
  const key = String(event.key === " " ? "space" : event.key || "").toLowerCase();
  if (key && key === String(state.options.shortcutSlow || "").toLowerCase()) {
    return "speed-slower";
  }
  if (key && key === String(state.options.shortcutFast || "").toLowerCase()) {
    return "speed-faster";
  }
  if (key && key === String(state.options.shortcutResetSpeed || "").toLowerCase()) {
    return "speed-reset";
  }
  if (key && key === String(state.options.shortcutPause || "").toLowerCase()) {
    return "pause";
  }
  if (key && key === String(state.options.shortcutStop || "").toLowerCase()) {
    return "stop";
  }
  return "";
}

function editableShortcutTarget(target) {
  const element = target instanceof Element ? target : null;
  return Boolean(element && element.closest("input, textarea, select, [contenteditable]"));
}

function runKeyboardShortcut(action) {
  if (action === "speed-slower") {
    setSpeed(currentPlaybackSpeed() - normalizeSpeedStep(state.options.speedStep));
  } else if (action === "speed-faster") {
    setSpeed(currentPlaybackSpeed() + normalizeSpeedStep(state.options.speedStep));
  } else if (action === "speed-reset") {
    setSpeed(state.options.speed || DEFAULT_OPTIONS.speed);
  } else if (action === "pause") {
    pauseOrResume();
  } else if (action === "stop") {
    stopPlayback();
  }
}

function bindOptionUpdates() {
  if (!chrome.storage || !chrome.storage.onChanged) {
    return;
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync" || !changes.options || !changes.options.newValue) {
      return;
    }

    const previousOptions = state.options;
    const nextOptions = normalizeOptions(changes.options.newValue);
    const speechSettingsChanged = previousOptions.modelId !== nextOptions.modelId
      || previousOptions.voiceId !== nextOptions.voiceId
      || previousOptions.language !== nextOptions.language
      || previousOptions.useGpu !== nextOptions.useGpu
      || previousOptions.audioFormat !== nextOptions.audioFormat
      || tableReadingChanged(previousOptions, nextOptions);
    const speedChanged = previousOptions.speed !== nextOptions.speed;
    const followPreferenceChanged = previousOptions.autoFollow !== nextOptions.autoFollow;

    state.options = nextOptions;
    if (!nextOptions.developerMode) {
      recording?.end("disabled");
      recording = null;
    } else if (previousOptions.wordHighlightLagMs !== nextOptions.wordHighlightLagMs) {
      recording?.record("settings", { lagSettingMs: normalizeWordHighlightLagMs(nextOptions.wordHighlightLagMs) });
    }
    if (speedChanged) {
      if (hasActivePlayback()) {
        state.pendingDefaultSpeed = nextOptions.speed;
      } else {
        state.playbackSpeed = nextOptions.speed;
        state.pendingDefaultSpeed = null;
      }
    }
    if (followPreferenceChanged) {
      state.autoFollow = Boolean(nextOptions.autoFollow);
    }

    if (previousOptions.preemptiveGeneration !== nextOptions.preemptiveGeneration) {
      // Preserve the current queue while dropping speculative idle recordings.
      if (!hasActivePlayback()) disposeAudioCache();
      scheduleInitialPrefetch();
    }
    if (speechSettingsChanged) {
      if (hasActivePlayback()) {
        stopPlayback("Settings updated", "idle");
      } else {
        clearAudio();
      }
      disposeAudioCache();
      refreshAudioScope();
      renderReader();
      warmSelectedModelVoice();
      scheduleInitialPrefetch();
    }

    renderPlayer();
  });
}

function bindEvents() {
  document.addEventListener("visibilitychange", scheduleInitialPrefetch);
  els.exportButton.addEventListener("click", exportAudio);
  els.timelineButton.addEventListener("click", async () => {
    if (!recording) return;
    const trace = await recording.snapshot(els.timelineWords.checked);
    const url = URL.createObjectURL(new Blob([JSON.stringify(trace)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `highlight-timeline-${trace.session}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  els.modeToggle.addEventListener("change", () => {
    if (els.modeToggle.checked) {
      renderReader();
      setReaderMode(true);
      setStatus("Ready", "idle");
      return;
    }
    if (hasActivePlayback()) {
      stopPlayback();
    }
    setReaderMode(false);
    setStatus("Ready", "idle");
  });

  els.textInput.addEventListener("input", () => {
    state.voiceSetupAbort?.abort();
    if (hasActivePlayback()) {
      stopPlayback();
    }
    state.sourceIsMarkdown = false;
    setReaderMode(false);
    renderReader();
    setStatus("Ready", "idle");
  });

  els.fileButton.addEventListener("click", () => {
    els.fileInput.value = "";
    els.fileInput.click();
  });

  els.fileInput.addEventListener("change", () => {
    handleFile(els.fileInput.files[0]);
  });

  els.documentSurface.addEventListener("dragenter", event => {
    if (!hasDraggedFile(event)) {
      return;
    }
    state.fileDragDepth += 1;
    setFileDragging(true);
  });

  els.documentSurface.addEventListener("dragover", event => {
    if (!hasDraggedFile(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setFileDragging(true);
  });

  els.documentSurface.addEventListener("dragleave", event => {
    if (!hasDraggedFile(event)) {
      return;
    }
    state.fileDragDepth = Math.max(0, state.fileDragDepth - 1);
    if (!state.fileDragDepth) {
      setFileDragging(false);
    }
  });

  els.documentSurface.addEventListener("drop", event => {
    if (!hasDraggedFile(event)) {
      return;
    }
    event.preventDefault();
    setFileDragging(false);
    handleFile(fileFromDrop(event));
  });

  els.reader.addEventListener("click", event => {
    const wordNode = event.target.closest(".local-tts-word");
    if (!wordNode) {
      if (event.target === els.reader && !hasActivePlayback()) {
        setReaderMode(false);
        setStatus("Ready", "idle");
      }
      return;
    }
    const word = state.words[Number(wordNode.dataset.wordIndex)];
    if (word) {
      playFrom(word.start);
    }
  });

  window.addEventListener("resize", updatePlayerCenter);
  window.addEventListener("wheel", disableAutoFollowFromUserScroll, { passive: true });
  window.addEventListener("touchmove", disableAutoFollowFromUserScroll, { passive: true });
  window.addEventListener("keydown", disableAutoFollowFromScrollKey);
  document.addEventListener("keydown", event => {
    const action = keyboardShortcutAction(event);
    if (!action) {
      return;
    }
    event.preventDefault();
    runKeyboardShortcut(action);
  });
}
