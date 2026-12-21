import { choosePageRegion } from "./page-region.mjs";
import { extractPageSegments, watchManualRead } from "./page-reading.mjs";
import { traceHighlight, traceTimeline } from "./highlight-trace.mjs";
import { ensureOfflineVoice } from "./voice-setup.mjs";
import PlaybackQueue from "./reader-queue.mjs";
import { OpeningSpeechPreparation, PLAYBACK_LOOKAHEAD_SENTENCES } from "./speech-buffering.mjs";
import AudioEntryCache from "./audio-cache.mjs";
import { createHighQualityAudioPlayer, DecodedAudioPlayer, disposeAudioFrame } from "./audio-player.mjs";
import MessageHighlighter from "./message-highlighter.mjs";
import MessageToolbarController from "./message-toolbar-controller.mjs";
import ReaderControlsUI, { normalizeSpeed } from "./reader-controls-ui.mjs";
import LiveQueueExtension from "./live-queue-extension.mjs";
import { bindKeyboardShortcuts as bindReaderKeyboardShortcuts, bindWordSeeking as bindReaderWordSeeking } from "./reading-shortcuts.mjs";
import OptionsCatalogService from "./options-catalog-service.mjs";
import PlaybackPositionController from "./playback-position-controller.mjs";
import MessageDiscoveryController from "./message-discovery-controller.mjs";
import { watchAutomaticPlay } from "./site-rules.mjs";

(() => {
  if (globalThis.LocalTtsReadRequest) return;
  const pendingRequest = globalThis.LocalTtsPendingRequest;
  delete globalThis.LocalTtsPendingRequest;
  if (!hasExtensionContext()) return;

  const { DEFAULT_OPTIONS } = globalThis.LocalTtsConfig;
  const ReaderCore = globalThis.LocalTtsReaderCore;
  const SitePlugins = globalThis.LocalTtsSitePlugins;
  const AUDIO_CACHE_ENTRY_LIMIT = 12;
  const TRANSIENT_LOADING_DELAY_MS = 300;
  const SENTENCE_HIGHLIGHT_NAME = "local-tts-current-sentence";
  let pageUrl, pagePlugin;
  // The manual player can outlive automatic site access.
  let playerEvents = null;

  const lifetime = new AbortController();
  const { signal } = lifetime;
  const state = {
    signal,
    siteReader: null,
    options: { ...DEFAULT_OPTIONS },
    catalog: null,
    messages: [],
    queuePlan: PlaybackQueue.empty(),
    queue: [],
    queueIndex: 0,
    queueStartWordIndex: 0,
    currentAudio: null,
    currentEntry: null,
    currentItem: null,
    currentMessage: null,
    activeWordIndex: -1,
    activeSentenceIndex: -1,
    playbackStartLocalWordIndex: -1,
    playbackState: "idle",
    queueRunId: 0,
    playRequestId: 0,
    timerId: null,
    messageToolbarFrame: 0,
    messageToolbarResizeObserver: null,
    liveQueueWaitId: 0,
    pageKey: "",
    loadPromise: null,
    optionsReady: false,
    audioWarning: { muted: false, reason: "" },
    manualRead: null,
    cache: null,
    autoFollow: true,
    observer: null,
    audioContext: null,
    sessionId: createSessionId(),
    playbackSpeed: DEFAULT_OPTIONS.speed,
    pendingDefaultSpeed: null,
    suppressTransientLoading: false,
    transientLoadingTimer: null,
    transientLoadingStatus: "",
    ui: {}
  };

  const openingSpeech = new OpeningSpeechPreparation({
    eligible: () => state.siteReader && !activePlugin().onDemandOnly && state.options.preemptiveGeneration !== false && !document.hidden
      && state.playbackState === "idle" && !state.queue.length && selectedModel()?.available,
    items: visibleMessageOpening,
    prepare: item => state.cache.prepare(item)
  });
  const schedulePreemptivePrepare = () => { if (state.siteReader) openingSpeech.schedule(); };
  const cancelPreemptivePrepare = () => openingSpeech.cancel();

  const messageToolbar = new MessageToolbarController({
    state,
    pluginForMessage,
    readSingleMessage,
    sendMessage
  });
  const controls = new ReaderControlsUI({
    state,
    pauseOrResume,
    stopPlayback,
    saveOptions,
    schedulePreemptivePrepare,
    applyPlaybackSpeed,
    debugLog
  });
  const liveQueue = new LiveQueueExtension({
    state,
    scanMessages: () => messageDiscovery.refreshMessages(),
    activePlugin,
    includeRole,
    buildQueue,
    stopPlayback,
    extractMessageSegments,
    messageLabel,
    debugLog,
    setStatus,
    updatePauseButton
  });
  const optionsCatalog = new OptionsCatalogService({
    state,
    sendMessage,
    shouldWarm: () => Boolean(state.siteReader || (state.manualRead && !state.queue.length)),
    onCodeBehaviorChange: () => { if (state.siteReader) messageToolbar.scheduleUpdateMessageToolbarPositions(); },
    renderModelControls,
    renderSpeedControl,
    renderIncludeCodeControl,
    renderPlayerPlacement,
    updateFollowButton,
    renderDeveloperInfo,
    stopPlayback,
    clearCurrentAudio,
    clearAudioCache,
    schedulePreemptivePrepare,
    setStatus,
    debugLog
  });
  const messageDiscovery = new MessageDiscoveryController({
    state,
    activePlugin,
    currentPageKind,
    ensureOptionsAndCatalog,
    stopPlayback,
    cancelPreemptivePrepare,
    clearAudioCache,
    clearMessageToolbars,
    disconnectMessageToolbarResizeObserver,
    syncPageVisibility,
    setStatus,
    ensureMessageToolbar,
    syncMessageToolbars,
    syncActiveMessage,
    schedulePreemptivePrepare
  });
  const highlighter = new MessageHighlighter({
    mutateDom: callback => messageDiscovery.mutateExtensionDom(callback),
    state,
    activePlugin,
    pluginForMessage,
    extractMessageSegments,
    reportClientDiagnostic,
    messageLabel,
    queueItemDiagnostic,
    updatePlayerProgress,
    sentenceHighlightName: SENTENCE_HIGHLIGHT_NAME
  });
  const playbackPosition = new PlaybackPositionController({
    state,
    messageWordIndexForLocalWord,
    setActiveWord,
    cancelLiveQueueWait,
    updateFollowButton,
    clearCurrentAudio,
    setStatus,
    playQueueIndex,
    updatePauseButton,
    updatePlayerProgress
  });
  state.cache = new AudioEntryCache({
    limit: AUDIO_CACHE_ENTRY_LIMIT,
    sendMessage,
    selectedModel,
    selectedVoice,
    options: () => state.options,
    sessionId: () => state.sessionId,
    currentEntry: () => state.currentEntry,
    timelineFromAlignedWords,
    debugLog
  });

  // An accessible iframe can have its own selected passage and isolated
  // reader. An explicit start in either document supersedes the other.
  let startedAt = 0;
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type !== "readerStarted" || message.sessionId === state.sessionId || signal.aborted) return;
    if (startedAt && message.startedAt >= startedAt) {
      stopPlayback("Reading in another frame", "idle", { hidePlayer: true });
    }
  });

  function claimTabPlayback() {
    startedAt = Date.now();
    if (window.parent === window && !window.length) return;
    sendMessage({ type: "readerStarted", sessionId: state.sessionId, startedAt }).catch(() => {});
  }

  globalThis.LocalTtsReadRequest = readRequest;
  // Chrome clears runtime.id on disable or reload, but the page keeps our
  // DOM and callbacks. Check on tab return and also in continuously visible
  // windows, without waking the service worker.
  const contextTimer = window.setInterval(checkExtensionContext, 1000);
  window.addEventListener("focus", checkExtensionContext, { signal });
  window.addEventListener("pageshow", checkExtensionContext, { signal });
  document.addEventListener("visibilitychange", checkExtensionContext, { signal });

  function hasExtensionContext() {
    return Boolean(globalThis.chrome?.runtime?.id);
  }

  function checkExtensionContext() {
    if (signal.aborted || hasExtensionContext()) return;
    lifetime.abort();
    state.siteReader?.abort();
    playerEvents?.abort();
    window.clearInterval(contextTimer);
    delete globalThis.LocalTtsReadRequest;
    delete globalThis.LocalTtsStartAutomaticPlay;
    // A diagnostic message can detect disable midway through installing
    // highlights. Let that synchronous edit finish before undoing it.
    queueMicrotask(disposeReader);
  }

  function disposeReader() {
    if (state.siteReader) messageDiscovery.dispose();
    state.siteReader = null;
    stopPlayback("Stopped", "idle", { hidePlayer: true });
    state.ui.panel?.remove();
    clearAudioCache();
    disposeAudioFrame();
    state.audioContext?.close();
  }

  // The manifest may run after an early context-menu read. Reuse that reader
  // without interrupting playback or starting two site watchers.
  globalThis.LocalTtsStartAutomaticPlay = () => {
    delete globalThis.LocalTtsStartAutomaticPlay;
    checkExtensionContext();
    if (signal.aborted) return;
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
      if (message?.type === "siteHostname") respond(location.hostname);
    });
    watchAutomaticPlay(chrome.storage.local, location.hostname, setAutomaticPlay);
  };
  if (pendingRequest) readRequest(pendingRequest);

  function setAutomaticPlay(enabled) {
    checkExtensionContext();
    if (signal.aborted || enabled === Boolean(state.siteReader)) return;
    if (!enabled) {
      state.siteReader.abort();
      messageDiscovery.dispose();
      cancelPreemptivePrepare();
      if (!state.manualRead) {
        stopPlayback("Site disabled", "idle", { hidePlayer: true });
        clearAudioCache();
      }
      state.siteReader = null;
      return;
    }

    state.siteReader = new AbortController();
    const siteSignal = state.siteReader.signal;
    bindKeyboardShortcuts(siteSignal);
    document.addEventListener("visibilitychange", schedulePreemptivePrepare, { signal: siteSignal });
    window.addEventListener("scroll", schedulePreemptivePrepare, { capture: true, passive: true, signal: siteSignal });
    window.addEventListener("resize", () => messageToolbar.scheduleUpdateMessageToolbarPositions(), { signal: siteSignal });
    messageToolbar.startAudioWarningRefresh(siteSignal);
    // Keep observing allowed hosts that can navigate into a supported route.
    messageDiscovery.observeMessages();
    if (currentPageKind() !== "unsupported") scanMessages();
  }

  function sendMessage(message) {
    checkExtensionContext();
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, response => {
        if (signal.aborted) return reject(signal.reason);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok) {
          reject(new Error(response && response.error ? response.error : "Extension background request failed."));
          return;
        }
        resolve(response);
      });
    });
  }

  function activePlugin() {
    if (!state.siteReader) return SitePlugins.unsupportedPlugin;
    if (pageUrl !== location.href) {
      pageUrl = location.href;
      pagePlugin = SitePlugins.pluginForLocation(location);
    }
    return pagePlugin;
  }

  function pluginForMessage(message) {
    return SitePlugins.plugins.find(plugin => plugin.id === message.pluginId) || activePlugin();
  }

  async function ensureOptionsAndCatalog() {
    await optionsCatalog.ensureOptionsAndCatalog();
  }

  function selectedModel() {
    return optionsCatalog.selectedModel();
  }

  function selectedVoice() {
    return optionsCatalog.selectedVoice();
  }

  async function saveOptions(changes) {
    await sendMessage({ type: "saveOptions", options: changes });
  }

  function renderModelControls() {
    controls.renderModelControls();
  }

  function setStatus(value, statusState = "idle") {
    controls.setStatus(value, statusState);
  }

  function renderDeveloperInfo() {
    controls.renderDeveloperInfo();
  }

  function createSessionId() {
    const timestamp = Date.now().toString(36).slice(-5).toUpperCase();
    const random = Math.random().toString(36).slice(2, 6).toUpperCase();
    return `${timestamp}-${random}`;
  }

  function debugLog(event, details = {}) {
    if (!state.options || !state.options.developerMode) {
      return;
    }
    console.info(`[Local TTS ${state.sessionId}] ${event}`, {
      playbackState: state.playbackState,
      queueIndex: state.queueIndex,
      queueLength: state.queue.length,
      ...details
    });
  }

  function scanMessages() {
    messageDiscovery.scanMessages();
  }

  function ensureMessageToolbar(message) {
    messageToolbar.ensureMessageToolbar(message);
  }

  function clearMessageToolbars() {
    messageToolbar.clearMessageToolbars();
  }

  function syncMessageToolbars() {
    messageToolbar.syncMessageToolbars();
  }

  function disconnectMessageToolbarResizeObserver() {
    messageToolbar.disconnectMessageToolbarResizeObserver();
  }

  function includeRole(role) {
    return activePlugin().includeRole(role, state.options);
  }

  function syncPageVisibility() {
    controls.syncPageVisibility();
  }

  function readRequest({ kind, range, url }) {
    if (signal.aborted || url !== location.href) return;
    if (kind === "selection") return readSelection(range);
    if (kind !== "page") return;
    // Restore any temporary wrappers before recording source identities.
    clearActiveHighlight();
    const pageRegion = choosePageRegion(document);
    if (!pageRegion) return showPageNotice();
    startQueue([{ id: "page", role: "page", label: "page", index: 0, element: pageRegion.root, pageRegion }]);
  }

  function showPageNotice() {
    stopPlayback();
    beginManualRead();
    claimTabPlayback();
    showPlayer();
    setStatus("Couldn’t find one article. Select text and choose “Read selection” instead.", "notice");
  }

  function readSelection(range) {
    const selection = document.getSelection();
    if (!selection?.rangeCount || range.collapsed) return;
    const current = selection.getRangeAt(0);
    if (current.compareBoundaryPoints(Range.START_TO_START, range) || current.compareBoundaryPoints(Range.END_TO_END, range)) return;
    const { extractSelectionSegments } = globalThis.LocalTtsSelection;
    // A second selection can start inside a temporary word wrapper.
    // Restore the original text nodes before capturing the new source spans.
    if (state.currentMessage) {
      if (!extractSelectionSegments(range).length) return;
      clearActiveHighlight(range);
    }
    const segments = extractSelectionSegments(range);
    if (!segments.length) return;
    const root = range.commonAncestorContainer;
    const element = root.nodeType === Node.ELEMENT_NODE ? root : root.parentElement;
    if (!element) return;
    selection.removeAllRanges();
    startQueue([{ id: "selection", role: "selection", label: "selection", index: 0, element, selectionSegments: segments }]);
  }

  function readConversation(startMessageId = null, startElement = null) {
    if (!state.siteReader) return;
    messageToolbar.refreshAudioWarning(state.siteReader.signal).catch(() => {});
    scanMessages();
    let startIndex = startMessageId ? state.messages.findIndex(message => message.id === startMessageId) : 0;
    if (startIndex < 0 && startElement) {
      startIndex = state.messages.findIndex(message => message.element === startElement);
    }
    if (startIndex < 0) {
      setStatus("Message is no longer available", "error");
      return;
    }
    const selected = state.messages.slice(startIndex).filter(message => includeRole(message.role));
    startQueue(selected);
  }

  function readSingleMessage(messageId, element = null) {
    if (!state.siteReader) return;
    messageToolbar.refreshAudioWarning(state.siteReader.signal).catch(() => {});
    scanMessages();
    const message = state.messages.find(candidate => candidate.id === messageId && (!element || candidate.element === element));
    if (!message) {
      setStatus("Message is no longer available", "error");
      return;
    }
    startQueue([message]);
  }

  async function readLatestMessage() {
    if (!state.siteReader) return;
    const { signal } = state.siteReader;
    const runId = state.queueRunId;
    messageToolbar.refreshAudioWarning(signal).catch(() => {});
    await ensureOptionsAndCatalog();
    if (signal.aborted || runId !== state.queueRunId) return;
    scanMessages();
    const latest = [...state.messages].reverse().find(message => message.role === "assistant") || null;
    startQueue(latest ? [latest] : []);
  }

  function beginManualRead(message) {
    state.manualRead = new AbortController();
    watchManualRead(message, state.manualRead.signal, () => {
      stopPlayback("Page changed", "idle", { hidePlayer: true });
    });
  }

  async function startQueue(messages) {
    if (signal.aborted) return;
    stopPlayback("Preparing...");
    const runId = ++state.queueRunId;
    const first = messages[0];
    if (first) claimTabPlayback();
    if (first?.selectionSegments || first?.pageRegion) beginManualRead(first);
    try {
      await ensureOptionsAndCatalog();
      if (runId !== state.queueRunId) return;
      replaceQueue(buildQueue(messages));
    } catch (error) {
      if (runId === state.queueRunId) {
        showPlayer();
        stopPlayback(error.message, "error");
      }
      return;
    }
    if (runId !== state.queueRunId) return;
    state.playbackSpeed = state.pendingDefaultSpeed ?? state.playbackSpeed;
    state.pendingDefaultSpeed = null;
    state.queueIndex = 0;
    state.autoFollow = Boolean(state.options.autoFollow);
    if (state.queue.length) state.playbackState = "starting";
    showPlayer();
    setStatus("Preparing audio queue...", "busy");
    updateFollowButton();
    updatePlayerProgress();
    reportQueueDiagnostic(messages);
    debugLog("queue-start", { messageCount: messages.length, itemCount: state.queue.length });
    if (!state.queue.length) {
      if (first?.pageRegion) return showPageNotice();
      stopPlayback("No readable text found", "idle");
      return;
    }
    state.voiceSetupAbort = new AbortController();
    try {
      const downloaded = await ensureOfflineVoice(sendMessage, { signal: state.voiceSetupAbort.signal });
      if (runId !== state.queueRunId) return;
      if (!downloaded) {
        stopPlayback("Stopped", "idle", { hidePlayer: Boolean(state.manualRead) });
        return;
      }
      playQueueIndex(0, runId);
    } catch (error) { if (runId === state.queueRunId) stopPlayback(error.message, "error"); }
  }

  function visibleMessageOpening() {
    const visible = state.messages.filter(message => {
      if (!includeRole(message.role)) return false;
      const rect = message.element.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
    });
    const message = [...visible].reverse().find(message => message.role === "assistant") || visible.at(-1);
    return message ? buildQueue([message]).items : [];
  }

  function buildQueue(messages) {
    return PlaybackQueue.fromMessages(messages, {
      codeBehavior: state.options.codeBehavior || DEFAULT_OPTIONS.codeBehavior,
      locale: state.options.language || "en-US",
      // Bound the wait for long, unpunctuated passages without splitting words.
      maxChunkChars: messages[0]?.pageRegion ? 360 : undefined,
      extractSegments: (message, codeBehavior) => extractMessageSegments(message, codeBehavior)
    });
  }

  function replaceQueue(queuePlan) {
    state.queuePlan = queuePlan;
    state.queue = queuePlan.items;
  }

  function extractMessageSegments(message, codeBehavior) {
    if (message.selectionSegments) return message.selectionSegments;
    if (message.pageRegion) return extractPageSegments(message.pageRegion, state.options);
    const plugin = pluginForMessage(message);
    return messageDiscovery.segmentsForMessage(message, codeBehavior, state.options, () => plugin.extractSegments(message.element, {
      codeBehavior,
      options: state.options
    }));
  }

  function extendQueueFromLiveMessage(runId) {
    return liveQueue.extendQueueFromLiveMessage(runId);
  }

  function shouldWaitForLiveQueueExtension() {
    return liveQueue.shouldWaitForLiveQueueExtension();
  }

  async function waitForLiveQueueExtension(runId) {
    return liveQueue.waitForLiveQueueExtension(runId);
  }

  function cancelLiveQueueWait() {
    liveQueue.cancel();
  }

  // A virtualizer can reuse a row while synthesis is pending or replace the
  // playing DOM mid-sentence. Keep the queue on the original item and rebind
  // detached highlights to its fresh source spans without restarting audio.
  function syncActiveMessage() {
    if (state.manualRead || !state.queue.length) return;
    const item = state.queue[state.queueIndex] || state.queue.at(-1);
    const message = liveQueue.findLiveMessageForQueuedMessage(item.message, item.messageWordEndIndex);
    if (!message) {
      stopPlayback("Message was removed or replaced", "idle", { hidePlayer: true });
      return;
    }
    if (item === state.currentItem) highlighter.refreshDetachedHighlight(item, state.currentEntry);
  }

  function reconcilePendingQueue(index, startWordIndex = 0) {
    if (state.manualRead) return { status: "unchanged", startWordIndex };
    clearActiveHighlight();
    messageDiscovery.refreshMessages();
    const anchor = state.queue[index] || state.queue[index - 1];
    if (!anchor) return { status: "unchanged", startWordIndex };
    const consumedWords = anchor.type === "speech" ? (anchor.messageWordStartIndex || anchor.messageWordEndIndex) : anchor.messageWordIndex;
    const message = liveQueue.findLiveMessageForQueuedMessage(anchor.message, consumedWords);
    if (!message || !message.element.isConnected) {
      stopPlayback("Message was removed or replaced. Restart reading from the current page.");
      return { status: "conflict", startWordIndex };
    }
    const result = state.queuePlan.reconcilePendingMessage(index, buildQueue([message]), startWordIndex);
    if (result.status === "conflict") {
      stopPlayback("Previously read text changed. Restart this message to continue.");
    }
    return result;
  }

  async function playQueueIndex(index, runId = state.queueRunId, startWordIndex = 0, options = {}) {
    if (runId !== state.queueRunId) {
      return;
    }
    if (options.continuous) {
      suppressTransientLoading(runId);
    } else {
      clearTransientLoadingSuppression();
    }
    const revision = reconcilePendingQueue(index, startWordIndex);
    if (revision.status === "conflict" || runId !== state.queueRunId) return;
    index = revision.queueIndex ?? index;
    startWordIndex = revision.startWordIndex;
    state.queueIndex = index;
    state.queueStartWordIndex = startWordIndex;
    if (index >= state.queue.length) {
      clearTransientLoadingSuppression();
      if (state.manualRead) {
        stopPlayback("Finished", "idle", { hidePlayer: true });
        return;
      }
      if (extendQueueFromLiveMessage(runId)) {
        playQueueIndex(index, runId);
        return;
      }
      if (runId !== state.queueRunId) return;
      if (shouldWaitForLiveQueueExtension()) {
        const waitResult = await waitForLiveQueueExtension(runId);
        if (runId !== state.queueRunId) {
          return;
        }
        if (waitResult === "extended") {
          playQueueIndex(index, runId);
          return;
        }
        if (waitResult === "cancelled") {
          return;
        }
        if (waitResult === "paused" || state.playbackState === "paused") {
          setStatus("Paused", "paused");
          updatePauseButton();
          return;
        }
      }
      stopPlayback("Finished", "idle", { hidePlayer: true });
      return;
    }

    const item = state.queue[index];
    if (item.type === "code-stop") {
      clearTransientLoadingSuppression();
      clearCurrentAudio();
      highlightCodeStop(item);
      setStatus("Stopped before code block", "paused");
      state.playbackState = "paused";
      updatePauseButton();
      updatePlayerProgress();
      return;
    }

    const generationRequestId = state.playRequestId;
    try {
      state.playbackState = "generating";
      updatePauseButton();
      setPlaybackLoadingStatus(`Generating ${messageLabel(item.message)}`);
      const entry = await ensureAudioEntry(item);
      if (runId !== state.queueRunId || generationRequestId !== state.playRequestId || state.queue[state.queueIndex] !== item) {
        return;
      }
      if (state.playbackState === "paused" && state.currentAudio === null) {
        setStatus("Paused", "paused");
        updatePauseButton();
        return;
      }
      const revision = reconcilePendingQueue(index, startWordIndex);
      if (revision.status === "conflict" || runId !== state.queueRunId) return;
      if (revision.status === "changed") {
        return playQueueIndex(revision.queueIndex ?? index, runId, revision.startWordIndex, options);
      }
      prefetchUpcomingQueueItems(runId, index + 1).catch(() => {});
      await playAudioEntry(entry, item, runId, startWordIndex, generationRequestId);
    } catch (error) {
      const errorPlayRequestId = Number(error && error.localTtsPlayRequestId);
      if (runId !== state.queueRunId || (generationRequestId !== state.playRequestId && errorPlayRequestId !== state.playRequestId)) {
        return;
      }
      stopPlayback(error.message || "Playback failed", "error");
    }
  }

  async function prefetchUpcomingQueueItems(runId, startIndex) {
    const end = Math.min(state.queue.length, startIndex + PLAYBACK_LOOKAHEAD_SENTENCES);
    for (let index = startIndex; index < end; index++) {
      if (runId !== state.queueRunId || state.queueIndex !== startIndex - 1) return;
      const item = state.queue[index];
      if (item?.type !== "speech") return;
      await ensureAudioEntry(item);
    }
  }

  async function ensureAudioEntry(item) {
    return state.cache.ensure(item);
  }

  function renderSpeedControl() {
    controls.renderSpeedControl();
  }

  function renderIncludeCodeControl() {
    controls.renderIncludeCodeControl();
  }

  function renderPlayerPlacement() {
    controls.renderPlayerPlacement();
  }

  async function stepSpeed(direction) {
    await controls.stepSpeed(direction);
  }

  async function resetSpeed() {
    await controls.resetSpeed();
  }

  function applyPlaybackSpeed() {
    if (state.currentAudio) {
      state.currentAudio.playbackRate = currentPlaybackSpeed();
    }
  }

  function currentPlaybackSpeed() {
    return normalizeSpeed(state.playbackSpeed ?? state.options.speed);
  }

  async function playAudioEntry(entry, item, runId, startWordIndex = 0, expectedPlayRequestId = state.playRequestId) {
    if (runId !== state.queueRunId) {
      return;
    }
    clearCurrentAudio();
    const audio = await createAudioPlayer(entry);
    checkExtensionContext();
    if (signal.aborted || runId !== state.queueRunId || expectedPlayRequestId !== state.playRequestId) {
      audio.dispose();
      return;
    }
    const revision = reconcilePendingQueue(state.queueIndex, startWordIndex);
    if (revision.status !== "unchanged" || runId !== state.queueRunId) {
      audio.dispose();
      if (revision.status === "changed" && runId === state.queueRunId) playQueueIndex(revision.queueIndex ?? state.queueIndex, runId, revision.startWordIndex);
      return;
    }
    if (item.skipHighlight) {
      prepareUnhighlightedMessage(item);
    } else {
      prepareMessageHighlight(item, entry);
    }
    audio.playbackRate = currentPlaybackSpeed();
    state.currentAudio = audio;
    state.currentEntry = entry;
    state.currentItem = item;
    state.currentMessage = item.message;
    state.playbackStartLocalWordIndex = startWordIndex;
    state.playbackState = "starting";
    updatePauseButton();

    audio.onended = () => {
      if (runId !== state.queueRunId || state.currentAudio !== audio) {
        return;
      }
      state.currentAudio = null;
      state.currentEntry = null;
      state.currentItem = null;
      state.playbackState = "idle";
      stopTimer();
      const nextIndex = state.queueIndex + 1;
      const pauseAfterMs = Math.max(0, Number(item.pauseAfterMs || 0));
      if (pauseAfterMs) {
        const playRequestId = state.playRequestId;
        window.setTimeout(() => {
          if (runId === state.queueRunId && playRequestId === state.playRequestId && state.currentAudio === null && state.queue[state.queueIndex] === item) {
            playQueueIndex(nextIndex, runId, 0, { continuous: true });
          }
        }, pauseAfterMs);
        return;
      }
      playQueueIndex(nextIndex, runId, 0, { continuous: true });
    };
    audio.onerror = () => {
      if (runId === state.queueRunId && state.currentAudio === audio) {
        const errorMessage = audioPlaybackErrorMessage(audio);
        const diagnostics = audioDiagnostics(audio, entry);
        debugLog("audio-playback-error", {
          error: errorMessage,
          ...diagnostics,
          textChars: item.text.length,
          text: item.text
        });
        reportClientDiagnostic("audio-playback-error", {
          error: errorMessage,
          ...diagnostics,
          messageLabel: messageLabel(item.message),
          playbackState: state.playbackState,
          queueIndex: state.queueIndex,
          queueLength: state.queue.length,
          text: item.text
        });
        stopPlayback(errorMessage, "error");
      }
    };
    audio.onpause = () => {
      if (runId === state.queueRunId && state.currentAudio === audio && !audio.ended) {
        clearTransientLoadingSuppression();
        state.playbackState = "paused";
        updatePauseButton();
        setStatus("Paused", "paused");
      }
    };
    audio.onplaying = () => {
      if (runId === state.queueRunId && state.currentAudio === audio) {
        clearTransientLoadingSuppression();
        state.playbackState = "playing";
        updatePauseButton();
        setStatus(readingStatus(item), "reading");
      }
    };

    try {
      await waitForMetadata(audio);
    } catch (error) {
      if (runId !== state.queueRunId || state.currentAudio !== audio) {
        return;
      }
      throw error;
    }
    if (runId !== state.queueRunId || state.currentAudio !== audio) {
      return;
    }
    entry.duration = Number.isFinite(audio.duration) ? audio.duration : entry.duration;
    updatePlayerProgress();
    const alignment = entry.metadata && entry.metadata.alignment;
    const expectedWordCount = (item.timingWords || []).length;
    if (
      entry.wordTimeline.length < expectedWordCount
      && (!alignment || alignment.skipped || alignment.enabled === false || !entry.wordTimeline.length)
    ) {
      entry.estimatedTimeline = true;
      entry.wordTimeline = buildEstimatedTimeline(item, entry.duration, entry.speechStart, entry.speechEnd || entry.duration);
    }

    if (state.options.developerMode) {
      traceTimeline({
        surface: "website", run: runId, chunk: state.queueIndex, message: item.message.index,
        startWord: item.messageWordStartIndex, endWord: item.messageWordEndIndex,
        fromWord: messageWordIndexForLocalWord(item, startWordIndex), rate: audio.playbackRate,
        lagMs: playbackPosition.wordHighlightLagSeconds(audio.playbackRate) * 1000
      }, entry, index => messageWordIndexForLocalWord(item, index), Boolean(entry.estimatedTimeline), item.timingWords || []);
    }
    const firstLocalWordIndex = firstTimedWordIndex(entry.wordTimeline, startWordIndex);
    state.playbackStartLocalWordIndex = firstLocalWordIndex;
    const startSeconds = secondsForWord(entry.wordTimeline, firstLocalWordIndex);
    if (Number.isFinite(startSeconds) && startSeconds > 0) {
      const maxTime = Number.isFinite(audio.duration) ? Math.max(0, audio.duration - 0.05) : startSeconds;
      audio.currentTime = Math.max(0, Math.min(maxTime, startSeconds));
    }
    if (!item.skipHighlight) {
      const wordIndex = messageWordIndexForLocalWord(item, firstLocalWordIndex);
      if (wordIndex >= 0) {
        setActiveWord(item.message, wordIndex, "chunkStart");
      }
    }

    if (runId !== state.queueRunId || expectedPlayRequestId !== state.playRequestId || state.playbackState === "paused") {
      return;
    }

    const playRequestId = ++state.playRequestId;
    state.playbackState = "starting";
    startTimer();
    try {
      await audio.play();
    } catch (error) {
      if (runId === state.queueRunId && playRequestId === state.playRequestId) {
        error.localTtsPlayRequestId = playRequestId;
        throw error;
      }
      return;
    }
    if (runId !== state.queueRunId || playRequestId !== state.playRequestId) {
      return;
    }
    state.playbackState = audio.paused ? "paused" : "playing";
    clearTransientLoadingSuppression();
    updatePauseButton();
    setStatus(readingStatus(item), state.playbackState === "paused" ? "paused" : "reading");
  }

  function suppressTransientLoading(runId) {
    clearTransientLoadingSuppression();
    state.suppressTransientLoading = true;
    state.transientLoadingTimer = window.setTimeout(() => {
      state.transientLoadingTimer = null;
      if (runId !== state.queueRunId || !state.suppressTransientLoading || !isPlaybackLoadingState()) {
        return;
      }
      state.suppressTransientLoading = false;
      updatePauseButton();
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

  function readingStatus(item) {
    return `Reading ${messageLabel(item.message)}`;
  }

  function messageLabel(message) {
    return message.label || `${message.role} message ${message.index + 1}`;
  }

  function waitForMetadata(audio) {
    if (audio.readyState >= 1 && Number.isFinite(audio.duration)) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      audio.addEventListener("loadedmetadata", resolve, { once: true });
      audio.addEventListener("error", () => reject(new Error(audioPlaybackErrorMessage(audio, "Audio metadata failed to load"))), { once: true });
    });
  }

  async function createAudioPlayer(entry) {
    return createHighQualityAudioPlayer(entry, () => webAudioContext());
  }

  function webAudioContext() {
    if (state.audioContext) {
      return state.audioContext;
    }
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) {
      throw new Error("This browser does not support Web Audio playback.");
    }
    state.audioContext = new AudioContextConstructor();
    return state.audioContext;
  }

  function audioPlaybackErrorMessage(audio, fallback = "Audio playback error") {
    const detail = mediaErrorDescription(audio && audio.error);
    return detail ? `${fallback}: ${detail}` : fallback;
  }

  function mediaErrorDescription(error) {
    if (!error) {
      return "";
    }
    if (!Number.isFinite(error.code)) {
      return error.message || "";
    }
    const codeNames = {
      1: "playback aborted",
      2: "network error",
      3: "decode error",
      4: "source not supported"
    };
    const codeName = codeNames[error.code] || `media error ${error.code}`;
    return error.message ? `${codeName} (${error.message})` : codeName;
  }

  function audioDiagnostics(audio, entry) {
    const metadata = entry && entry.metadata ? entry.metadata : {};
    return {
      mediaErrorCode: audio && audio.error ? audio.error.code : 0,
      networkState: audio ? audio.networkState : 0,
      readyState: audio ? audio.readyState : 0,
      playbackEngine: audio instanceof DecodedAudioPlayer ? "web-audio" : "media-element",
      contentType: metadata.contentType || "",
      audioBytes: metadata.audioBytes || 0,
      format: metadata.format || ""
    };
  }

  function reportClientDiagnostic(kind, details = {}) {
    if (!state.options.developerMode) {
      return;
    }
    sendMessage({
      type: "clientDiagnostic",
      payload: {
        kind,
        clientSessionId: state.sessionId,
        pageUrl: location.href,
        userAgent: navigator.userAgent,
        ...details
      }
    })
      .then(response => debugLog("client-diagnostic-saved", response.diagnostic || {}))
      .catch(error => debugLog("client-diagnostic-error", { error: error.message || String(error) }));
  }

  function reportQueueDiagnostic(messages) {
    if (!state.options.developerMode) {
      return;
    }
    reportClientDiagnostic("queue-start", {
      queueIndex: state.queueIndex,
      queueLength: state.queue.length,
      playbackState: state.playbackState,
      details: {
        messageCount: messages.length,
        speechItemCount: state.queue.filter(item => item.type === "speech").length,
        codeStopCount: state.queue.filter(item => item.type === "code-stop").length,
        messages: messages.slice(0, 20).map(message => ({
          id: message.id,
          role: message.role,
          label: messageLabel(message),
          speechWordCount: state.queuePlan && state.queuePlan.items
            ? Math.max(0, ...state.queuePlan.items.filter(item => item.message === message).map(item => item.messageWordCount || 0))
            : 0,
          speechTextWordCount: ReaderCore.wordRangesFromText(state.queuePlan && state.queuePlan.items
            ? (state.queuePlan.items.find(item => item.message === message && item.messageHighlightText) || {}).messageHighlightText || ""
            : "").length
        })),
        items: state.queue.slice(0, 80).map(item => queueItemDiagnostic(item))
      }
    });
  }

  function queueItemDiagnostic(item) {
    if (item.type === "code-stop") {
      return {
        type: item.type,
        messageId: item.message && item.message.id,
        messageWordIndex: item.messageWordIndex,
        codeStopIndex: item.codeStopIndex
      };
    }
    const indexes = Array.isArray(item.messageWordIndexes) ? item.messageWordIndexes : [];
    return {
      type: item.type,
      messageId: item.message && item.message.id,
      textChars: String(item.text || "").length,
      timingWordCount: item.timingWords ? item.timingWords.length : 0,
      text: item.text,
      messageWordStartIndex: item.messageWordStartIndex,
      messageWordEndIndex: item.messageWordEndIndex,
      messageWordIndexCount: indexes.length,
      mappedMessageWordIndexCount: indexes.filter(index => index >= 0).length,
      unmappedMessageWordIndexCount: indexes.filter(index => index < 0).length,
      skipHighlight: Boolean(item.skipHighlight)
    };
  }

  function pauseOrResume() {
    if (state.queue[state.queueIndex] && state.queue[state.queueIndex].type === "code-stop" && state.playbackState === "paused") {
      clearTransientLoadingSuppression();
      clearCodeStop();
      playQueueIndex(state.queueIndex + 1, state.queueRunId);
      return;
    }

    const audio = state.currentAudio;
    if (state.playbackState === "generating") {
      cancelLiveQueueWait();
      clearTransientLoadingSuppression();
      state.playRequestId += 1;
      state.playbackState = "paused";
      updatePauseButton();
      setStatus("Paused", "paused");
      return;
    }
    if (!audio) {
      if (state.playbackState === "paused" && state.queue.length) {
        clearTransientLoadingSuppression();
        state.autoFollow = Boolean(state.options.autoFollow);
        updateFollowButton();
        setStatus("Resuming...", "busy");
        playQueueIndex(state.queueIndex, state.queueRunId, state.queueStartWordIndex || 0);
        return;
      }
      return;
    }
    if (state.playbackState === "starting") {
      clearTransientLoadingSuppression();
      state.playRequestId += 1;
      state.playbackState = "paused";
      audio.pause();
      updatePauseButton();
      setStatus("Paused", "paused");
      return;
    }
    if (state.playbackState === "paused" || audio.paused) {
      clearTransientLoadingSuppression();
      state.autoFollow = Boolean(state.options.autoFollow);
      updateFollowButton();
      const playRequestId = ++state.playRequestId;
      state.playbackState = "starting";
      updatePauseButton();
      setStatus("Resuming...", "busy");
      audio.play()
        .then(() => {
          if (state.currentAudio === audio && state.playRequestId === playRequestId) {
            state.playbackState = audio.paused ? "paused" : "playing";
            updatePauseButton();
            setStatus(state.currentItem ? readingStatus(state.currentItem) : "Reading", state.playbackState === "paused" ? "paused" : "reading");
          }
        })
        .catch(error => {
          if (state.currentAudio === audio && state.playRequestId === playRequestId) {
            setStatus(error.message || "Resume failed", "error");
          }
        });
      return;
    }
    state.playRequestId += 1;
    clearTransientLoadingSuppression();
    state.playbackState = "paused";
    audio.pause();
    updatePauseButton();
    setStatus("Paused", "paused");
  }

  function stopPlayback(status = "Stopped", statusState = "idle", options = {}) {
    startedAt = 0;
    state.manualRead?.abort();
    state.manualRead = null;
    state.voiceSetupAbort?.abort();
    debugLog("stop", { status });
    if (!options.hidePlayer) {
      captureProgressSnapshot();
    }
    cancelPreemptivePrepare();
    cancelLiveQueueWait();
    clearTransientLoadingSuppression();
    state.queueRunId += 1;
    state.playRequestId += 1;
    clearCurrentAudio();
    clearActiveHighlight();
    clearCodeStop();
    replaceQueue(PlaybackQueue.empty());
    state.queueIndex = 0;
    state.queueStartWordIndex = 0;
    state.playbackState = "idle";
    state.autoFollow = Boolean(state.options.autoFollow);
    stopTimer();
    updatePauseButton();
    updateFollowButton();
    setStatus(status, statusState);
    if (options.hidePlayer) {
      hidePlayer();
    } else {
      updatePlayerProgress();
    }
  }

  function clearCurrentAudio() {
    if (state.currentAudio) {
      const audio = state.currentAudio;
      state.currentAudio = null;
      audio.pause();
      if (typeof audio.dispose === "function") {
        audio.dispose();
      } else {
        audio.src = "";
      }
    }
    state.currentEntry = null;
    state.currentItem = null;
    state.playbackStartLocalWordIndex = -1;
  }

  function updatePauseButton() {
    controls.updatePauseButton();
  }

  function updatePlayerProgress() {
    controls.renderProgress();
  }

  function showPlayer() {
    if (!playerEvents) {
      playerEvents = new AbortController();
      const { signal } = playerEvents;
      controls.bindFloatingPlayerTracking(signal);
      controls.bindGlobalScrollDetection(signal);
      bindReaderWordSeeking({ signal, state, seekToMessageWord });
    }
    controls.showPlayer();
  }

  function hidePlayer() {
    playerEvents?.abort();
    playerEvents = null;
    controls.hidePlayer();
  }

  function captureProgressSnapshot() {
    controls.captureProgressSnapshot();
  }

  function updateFollowButton() {
    controls.updateFollowButton();
  }

  function startTimer() {
    playbackPosition.startTimer();
  }

  function stopTimer() {
    playbackPosition.stopTimer();
  }

  function secondsForWord(timeline, wordIndex) {
    return playbackPosition.secondsForWord(timeline, wordIndex);
  }

  function seekToMessageWord(wordIndex) {
    playbackPosition.seekToMessageWord(wordIndex);
  }

  function prepareMessageHighlight(item, entry) {
    highlighter.prepareMessageHighlight(item, entry);
  }

  function prepareUnhighlightedMessage(item) {
    highlighter.prepareUnhighlightedMessage(item);
  }

  function messageWordIndexForLocalWord(item, localWordIndex) {
    return highlighter.messageWordIndexForLocalWord(item, localWordIndex);
  }

  function timelineFromAlignedWords(item, wordTimings, durationSeconds = 0) {
    return ReaderCore.timelineFromAlignedWords(item, wordTimings, durationSeconds);
  }

  function buildEstimatedTimeline(item, durationSeconds, speechStartSeconds = 0, speechEndSeconds = durationSeconds) {
    return ReaderCore.buildEstimatedTimeline(item, durationSeconds, speechStartSeconds, speechEndSeconds);
  }

  function firstTimedWordIndex(timeline, minWordIndex = 0) {
    return ReaderCore.firstTimedWordIndex(timeline, minWordIndex);
  }

  function setActiveWord(message, wordIndex, cause = "clock") {
    const previous = state.activeWordIndex;
    highlighter.setActiveWord(message, wordIndex);
    if (state.options.developerMode && previous !== wordIndex) {
      traceHighlight("word", {
        surface: "website", run: state.queueRunId, chunk: state.queueIndex, message: message.index,
        previous, cause, word: wordIndex, sentence: state.activeSentenceIndex,
        mediaMs: state.currentAudio ? state.currentAudio.currentTime * 1000 : null
      });
    }
  }

  function clearActiveHighlight(range) {
    if (state.options.developerMode && state.activeWordIndex >= 0) {
      traceHighlight("word", {
        surface: "website", run: state.queueRunId, chunk: state.queueIndex, message: state.currentMessage?.index,
        previous: state.activeWordIndex, cause: "clear", word: -1, sentence: -1,
        mediaMs: state.currentAudio ? state.currentAudio.currentTime * 1000 : null
      });
    }
    highlighter.clearActiveHighlight(range);
  }

  function highlightCodeStop(item) {
    highlighter.highlightCodeStop(item);
  }

  function clearCodeStop() {
    highlighter.clearCodeStop();
  }

  function clearAudioCache() {
    state.cache.clear();
  }

  function bindKeyboardShortcuts(signal) {
    bindReaderKeyboardShortcuts({
      signal,
      state,
      currentPageKind,
      allowShortcut: action => {
        const plugin = activePlugin();
        if (plugin.onDemandOnly) return action !== "read-latest" && Boolean(state.queue.length);
        return Boolean(state.messages.length || state.queue.length);
      },
      stepSpeed,
      resetSpeed,
      readLatestMessage,
      pauseOrResume,
      stopPlayback,
      setStatus
    });
  }

  function currentPageKind() {
    return activePlugin().id;
  }

  function isGithubIssuePage() {
    const plugin = activePlugin();
    return Boolean(plugin.id === "github" && plugin.isIssuePage && plugin.isIssuePage(location));
  }
})();
