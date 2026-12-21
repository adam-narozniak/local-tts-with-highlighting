import {
  createFloatingPlayer,
  normalizeSpeed,
  normalizeSpeedStep,
  normalizePlayerPlacement,
  renderFloatingPlayerProgress,
  formatSpeed,
  unionRects,
  clamp
} from "./floating-player-ui.mjs";

const { DEFAULT_OPTIONS } = globalThis.LocalTtsConfig;

export { normalizeSpeed };

export default class ReaderControlsUI {
  constructor({ state, pauseOrResume, stopPlayback, saveOptions, schedulePreemptivePrepare, applyPlaybackSpeed, debugLog }) {
    this.state = state;
    this.pauseOrResume = pauseOrResume;
    this.stopPlayback = stopPlayback;
    this.saveOptions = saveOptions;
    this.schedulePreemptivePrepare = schedulePreemptivePrepare;
    this.applyPlaybackSpeed = applyPlaybackSpeed;
    this.debugLog = debugLog;
  }

  injectPanel() {
    if (this.state.ui.panel?.isConnected) return;

    const player = createFloatingPlayer({
      onAction: (action, button, event) => {
        // The panel shares the page DOM. Host scripts must not change synced
        // preferences (such as Follow) by simulating clicks on our controls.
        if (event.isTrusted) this.handlePlayerAction(action);
      }
    });
    this.state.ui.floatingPlayer = player;
    this.state.ui.panel = player.panel;
    this.state.ui.statusRow = player.statusRow;
    this.state.ui.status = player.status;
    this.state.ui.pauseButton = player.pauseButton;
    this.state.ui.followButton = player.followButton;
    this.state.ui.speedValue = player.speedValue;
    this.state.ui.timeProgress = player.timeProgress;
    this.state.ui.wordProgress = player.wordProgress;
    this.state.ui.session = player.session;
    this.state.ui.sessionId = player.sessionId;
    this.renderDeveloperInfo();
    this.renderPlayerPlacement();
    this.renderProgress();
  }

  handlePlayerAction(action) {
    if (action === "pause") {
      this.pauseOrResume();
    } else if (action === "speed-decrease") {
      this.stepSpeed(-1).catch(error => this.setStatus(error.message || "Could not change speed", "error"));
    } else if (action === "speed-increase") {
      this.stepSpeed(1).catch(error => this.setStatus(error.message || "Could not change speed", "error"));
    } else if (action === "toggle-follow") {
      this.toggleAutoFollowPreference().catch(error => this.setStatus(error.message || "Could not save follow setting", "error"));
    } else if (action === "close") {
      this.closePlayer();
    }
  }

  renderModelControls() {
    this.updateFollowButton();
    this.renderIncludeCodeControl();
    this.renderSpeedControl();
    this.renderPlayerPlacement();
    this.updatePauseButton();
    this.renderProgress();
    this.renderDeveloperInfo();
  }

  setStatus(value, statusState = "idle") {
    if (this.state.ui.status) {
      this.state.ui.status.textContent = value;
    }
    this.setStatusState(statusState);
    this.renderProgress();
    this.debugLog("status", { value });
  }

  setStatusState(value) {
    const statusState = value || "idle";
    if (this.state.ui.statusRow) {
      this.state.ui.statusRow.dataset.state = statusState;
    }
    if (this.state.ui.panel) {
      this.state.ui.panel.setAttribute("aria-busy", statusState === "busy" ? "true" : "false");
      this.state.ui.panel.classList.toggle("is-busy", statusState === "busy");
      this.state.ui.panel.classList.toggle("is-reading", statusState === "reading");
      this.state.ui.panel.classList.toggle("is-paused", statusState === "paused");
      this.state.ui.panel.classList.toggle("is-error", statusState === "error");
      this.state.ui.panel.classList.toggle("is-notice", statusState === "notice");
    }
  }

  renderDeveloperInfo() {
    if (this.state.ui.session) {
      const visible = Boolean(this.state.options.developerMode);
      this.state.ui.session.hidden = !visible;
      this.state.ui.session.style.display = visible ? "" : "none";
    }
    if (this.state.ui.sessionId) {
      this.state.ui.sessionId.textContent = this.state.sessionId;
    }
  }

  renderSpeedControl() {
    const step = normalizeSpeedStep(this.state.options.speedStep);
    const defaultSpeed = normalizeSpeed(this.state.options.speed);
    this.state.options.speedStep = step;
    this.state.options.speed = defaultSpeed;
    if (!Number.isFinite(Number(this.state.playbackSpeed))) {
      this.state.playbackSpeed = defaultSpeed;
    }
    if (this.state.ui.speedValue) {
      this.state.ui.speedValue.textContent = formatSpeed(this.currentSpeed());
    }
    this.renderProgress();
  }

  renderIncludeCodeControl() {
    if (this.state.ui.codeSelect) {
      this.state.ui.codeSelect.value = this.state.options.codeBehavior || DEFAULT_OPTIONS.codeBehavior;
    }
  }

  renderPlayerPlacement() {
    if (!this.state.ui.panel) {
      return;
    }
    this.state.ui.panel.dataset.placement = normalizePlayerPlacement(this.state.options.playerPlacement);
    this.updateReadableCenter();
  }

  showPlayer() {
    this.injectPanel();
    this.state.ui.playerVisible = true;
    this.state.ui.progressSnapshot = null;
    this.syncPageVisibility();
    this.renderModelControls();
  }

  hidePlayer() {
    this.state.ui.playerVisible = false;
    this.state.ui.progressSnapshot = null;
    this.syncPageVisibility();
  }

  closePlayer() {
    if (typeof this.stopPlayback === "function") {
      this.stopPlayback("Stopped", "idle", { hidePlayer: true });
      return;
    }
    this.hidePlayer();
  }

  captureProgressSnapshot() {
    if (!this.state.ui.playerVisible) {
      return;
    }
    this.state.ui.progressSnapshot = this.playerProgress({ ignoreSnapshot: true });
  }

  renderProgress() {
    this.updateReadableCenter();
    renderFloatingPlayerProgress(this.state.ui, this.playerProgress());
  }

  async setSpeed(value, options = {}) {
    this.state.playbackSpeed = normalizeSpeed(value);
    if (!this.state.queue.length) {
      this.state.pendingDefaultSpeed = null;
    }
    this.renderSpeedControl();
    this.applyPlaybackSpeed();
    this.renderProgress();
    if (options.saveDefault) {
      this.state.options.speed = this.state.playbackSpeed;
      await this.saveOptions({ speed: this.state.options.speed });
    }
  }

  async stepSpeed(direction) {
    const speed = this.currentSpeed();
    const step = normalizeSpeedStep(this.state.options.speedStep);
    await this.setSpeed(speed + direction * step);
  }

  async resetSpeed() {
    await this.setSpeed(this.state.options.speed || DEFAULT_OPTIONS.speed);
  }

  currentSpeed() {
    return normalizeSpeed(this.state.playbackSpeed ?? this.state.options.speed);
  }

  updatePauseButton() {
    const label = this.playbackToggleLabel();
    const icon = this.playbackToggleIcon();
    if (this.state.ui.pauseButton) {
      this.state.ui.pauseButton.dataset.localTtsIcon = icon;
      this.state.ui.pauseButton.classList.toggle("is-loading", icon === "loading");
      this.state.ui.pauseButton.title = label;
      this.state.ui.pauseButton.setAttribute("aria-label", label);
      this.state.ui.pauseButton.disabled = !this.canTogglePlayback();
    }
    this.renderProgress();
  }

  canTogglePlayback() {
    if (this.state.playbackState === "starting" && !this.state.currentAudio) return false;
    return this.state.playbackState !== "idle" || this.state.queue.length > 0;
  }

  playbackToggleIcon() {
    if (this.state.suppressTransientLoading && (this.state.playbackState === "generating" || this.state.playbackState === "starting")) {
      return "pause";
    }
    if (this.state.playbackState === "generating" || this.state.playbackState === "starting") {
      return "loading";
    }
    return this.state.playbackState === "paused" ? "play" : "pause";
  }

  playbackToggleLabel() {
    if (this.state.suppressTransientLoading && (this.state.playbackState === "generating" || this.state.playbackState === "starting")) {
      return "Pause reading";
    }
    if (this.state.playbackState === "generating") {
      return "Preparing audio";
    }
    if (this.state.playbackState === "starting") {
      return "Starting playback";
    }
    if (this.state.playbackState === "paused") {
      return this.state.queue[this.state.queueIndex] && this.state.queue[this.state.queueIndex].type === "code-stop" ? "Continue reading" : "Resume reading";
    }
    return "Pause reading";
  }

  async toggleAutoFollowPreference() {
    if (!this.state.optionsReady) {
      this.updateFollowButton();
      this.setStatus("Options are still loading", "busy");
      return;
    }
    const shouldFollow = !(this.state.options.autoFollow && this.state.autoFollow);
    this.state.options.autoFollow = shouldFollow;
    this.state.autoFollow = shouldFollow;
    this.updateFollowButton();
    await this.saveOptions({ autoFollow: shouldFollow });
  }

  updateFollowButton() {
    if (!this.state.ui.followButton) {
      return;
    }
    this.state.ui.followButton.disabled = !this.state.optionsReady;
    const enabled = Boolean(this.state.options.autoFollow);
    this.state.ui.followButton.classList.toggle("is-active", enabled && this.state.autoFollow);
    this.state.ui.followButton.textContent = enabled ? "Follow" : "Follow off";
    this.state.ui.followButton.title = enabled && !this.state.autoFollow ? "Resume following highlighted text" : "Toggle highlighted text following";
  }

  bindFloatingPlayerTracking(signal) {
    window.addEventListener("resize", () => {
      this.updateReadableCenter();
    }, { signal });
    document.addEventListener("transitionend", () => this.updateReadableCenter(), { passive: true, capture: true, signal });
  }

  bindGlobalScrollDetection(signal) {
    window.addEventListener("wheel", () => this.disableAutoFollow(), { passive: true, signal });
    window.addEventListener("touchmove", () => this.disableAutoFollow(), { passive: true, signal });
    window.addEventListener("keydown", event => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && target.closest(".local-tts-panel")) {
        return;
      }
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
        this.disableAutoFollow();
      }
    }, { signal });
  }

  disableAutoFollow() {
    if (this.state.currentAudio) {
      this.state.autoFollow = false;
      this.updateFollowButton();
    }
  }

  syncPageVisibility() {
    if (this.state.ui.panel) {
      this.state.ui.panel.hidden = !this.state.ui.playerVisible;
      if (!this.state.ui.panel.hidden) {
        this.updateReadableCenter();
      }
    }
  }

  updateReadableCenter() {
    const panel = this.state.ui.panel;
    if (!panel || panel.hidden) {
      return;
    }
    const center = this.readableCenterX();
    if (Number.isFinite(center)) {
      panel.style.setProperty("--local-tts-readable-center-x", `${Math.round(center)}px`);
    }
  }

  readableCenterX() {
    const viewportCenter = window.innerWidth / 2;
    const rect = this.readableAreaRect();
    if (!rect) {
      return viewportCenter;
    }
    const panelWidth = this.state.ui.panel ? this.state.ui.panel.offsetWidth || 560 : 560;
    return clamp(rect.left + rect.width / 2, panelWidth / 2 + 14, window.innerWidth - panelWidth / 2 - 14);
  }

  readableAreaRect() {
    const messageRects = (this.state.messages || [])
      .map(message => message && message.element ? message.element.getBoundingClientRect() : null)
      .filter(rect => rect && rect.width >= 160 && rect.height > 0 && rect.bottom >= 0 && rect.top <= window.innerHeight);
    if (messageRects.length) {
      return unionRects(messageRects);
    }
    const fallback = document.querySelector("main") || document.body;
    if (!fallback || typeof fallback.getBoundingClientRect !== "function") {
      return null;
    }
    const rect = fallback.getBoundingClientRect();
    return rect.width >= 160 ? rect : null;
  }

  playerProgress(options = {}) {
    if (!options.ignoreSnapshot && !this.state.queue.length && this.state.ui.progressSnapshot) {
      return this.state.ui.progressSnapshot;
    }

    const speed = this.currentSpeed();
    const page = this.pageDurations();
    const rawTotalSeconds = page?.at(-1) ?? this.queueRawDurationSeconds();
    const rawElapsedSeconds = clamp(this.queueRawElapsedSeconds(page), 0, rawTotalSeconds || Infinity);
    const wordProgress = this.queueWordProgress();
    return {
      elapsedSeconds: speed ? rawElapsedSeconds / speed : rawElapsedSeconds,
      totalSeconds: speed ? rawTotalSeconds / speed : rawTotalSeconds,
      currentWords: wordProgress.current,
      totalWords: wordProgress.total
    };
  }

  // A page is one fixed queue. Avoid walking a book's worth of sentences
  // on every animation frame, including after jumping to the last paragraph.
  pageDurations() {
    const queue = this.state.queue;
    if (!queue?.[0]?.message?.pageRegion) return null;
    this.pageTimes ||= new WeakMap();
    if (!this.pageTimes.has(queue)) {
      const starts = [0];
      for (const item of queue) starts.push(starts.at(-1) + this.itemRawDurationSeconds(item));
      this.pageTimes.set(queue, starts);
    }
    return this.pageTimes.get(queue);
  }

  queueRawDurationSeconds() {
    return (this.state.queue || []).reduce((total, item) => total + this.itemRawDurationSeconds(item), 0);
  }

  queueRawElapsedSeconds(page) {
    const queue = this.state.queue || [];
    let elapsed = page?.[this.state.queueIndex] || 0;
    for (let index = 0; !page && index < queue.length && index < this.state.queueIndex; index += 1) {
      elapsed += this.itemRawDurationSeconds(queue[index]);
    }
    const item = queue[this.state.queueIndex];
    if (!item || item.type !== "speech") {
      return elapsed;
    }
    const audio = this.state.currentAudio;
    if (audio && Number.isFinite(audio.currentTime)) {
      return elapsed + Math.max(0, audio.currentTime);
    }
    const localWordIndex = this.localWordIndexForActiveMessageWord(item);
    if (localWordIndex > 0) {
      const ratio = Math.min(1, localWordIndex / Math.max(1, (item.timingWords || []).length));
      return elapsed + this.itemRawDurationSeconds(item, { includePause: false }) * ratio;
    }
    return elapsed;
  }

  itemRawDurationSeconds(item, options = {}) {
    if (!item || item.type !== "speech") {
      return 0;
    }
    const includePause = options.includePause !== false;
    const currentEntryDuration = item === this.state.currentItem && this.state.currentEntry && Number.isFinite(this.state.currentEntry.duration)
      ? this.state.currentEntry.duration
      : 0;
    const wordCount = item.timingWords ? item.timingWords.length : 0;
    const estimatedDuration = wordCount ? (wordCount / this.estimatedWordsPerMinute()) * 60 : 0;
    const pauseSeconds = includePause ? Math.max(0, Number(item.pauseAfterMs || 0)) / 1000 : 0;
    return (currentEntryDuration || estimatedDuration) + pauseSeconds;
  }

  estimatedWordsPerMinute() {
    const models = this.state.catalog && Array.isArray(this.state.catalog.models) ? this.state.catalog.models : [];
    const model = models.find(candidate => candidate.id === this.state.options.modelId) || null;
    const wpm = model && Number(model.baseWpm);
    return Number.isFinite(wpm) && wpm > 0 ? wpm : 175;
  }

  queueWordProgress() {
    const queue = this.state.queue || [];
    if (queue[0]?.message?.pageRegion) {
      const total = queue[0].messageWordCount;
      return { current: this.activeMessageWordProgress(queue[this.state.queueIndex], queue[0].message), total };
    }
    const messages = [];
    const counts = new Map();
    for (const item of queue) {
      if (!item || !item.message) {
        continue;
      }
      const id = item.message.id;
      if (!counts.has(id)) {
        messages.push(item.message);
        counts.set(id, 0);
      }
      const count = Number(item.messageWordCount || item.messageWordEndIndex || item.messageWordIndex || 0);
      counts.set(id, Math.max(counts.get(id), count));
    }

    const total = messages.reduce((sum, message) => sum + (counts.get(message.id) || 0), 0);
    const activeItem = queue[this.state.queueIndex] || this.state.currentItem || null;
    const activeMessage = this.state.currentMessage || (activeItem && activeItem.message) || null;
    if (!activeMessage) {
      return { current: 0, total };
    }

    let current = 0;
    for (const message of messages) {
      const count = counts.get(message.id) || 0;
      if (message === activeMessage || message.id === activeMessage.id) {
        current += clamp(this.activeMessageWordProgress(activeItem, activeMessage), 0, count);
        break;
      }
      current += count;
    }
    return { current: Math.min(current, total), total };
  }

  activeMessageWordProgress(activeItem, activeMessage) {
    if (this.state.currentMessage && this.state.currentMessage.id === activeMessage.id && this.state.activeWordIndex >= 0) {
      return this.state.activeWordIndex + 1;
    }
    if (activeItem && activeItem.type === "code-stop") {
      return Number(activeItem.messageWordIndex || 0);
    }
    if (activeItem && activeItem.type === "speech") {
      return Number(activeItem.messageWordStartIndex || 0);
    }
    return 0;
  }

  localWordIndexForActiveMessageWord(item) {
    if (!item || this.state.activeWordIndex < 0) {
      return -1;
    }
    if (Array.isArray(item.messageWordIndexes)) {
      return item.messageWordIndexes.findIndex(index => index === this.state.activeWordIndex);
    }
    return this.state.activeWordIndex >= item.messageWordStartIndex && this.state.activeWordIndex < item.messageWordEndIndex
      ? this.state.activeWordIndex - item.messageWordStartIndex
      : -1;
  }
}
