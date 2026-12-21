const FALLBACK_OPTIONS = {
  speed: 1,
  speedStep: 0.05,
  playerPlacement: "top"
};

export function createFloatingPlayer({ root = document.documentElement, onAction = () => {} } = {}) {
  const panel = document.createElement("section");
  panel.className = "local-tts-panel";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Local TTS playback controls");
  panel.innerHTML = `
    <button class="local-tts-button local-tts-icon-button local-tts-pause-button" data-action="pause" data-local-tts-icon="pause" type="button" aria-label="Pause reading" title="Pause reading" disabled></button>
    <div class="local-tts-progress-block">
      <div class="local-tts-time-progress" data-field="time-progress">0:00 / 0:00</div>
      <div class="local-tts-word-progress" data-field="word-progress">0 / 0 words</div>
      <div class="local-tts-status-row" data-state="idle" role="status" aria-live="polite">
        <span class="local-tts-status-indicator" aria-hidden="true"></span>
        <span class="local-tts-status">Ready</span>
      </div>
      <div class="local-tts-session" data-field="session" hidden>Session <code data-field="session-id"></code></div>
    </div>
    <div class="local-tts-player-actions">
      <div class="local-tts-speed-cluster" aria-label="Playback speed">
        <button class="local-tts-button local-tts-speed-step-button" data-action="speed-decrease" type="button" aria-label="Decrease speed">-</button>
        <output class="local-tts-speed-value" data-field="speed-value">1.00x</output>
        <button class="local-tts-button local-tts-speed-step-button" data-action="speed-increase" type="button" aria-label="Increase speed">+</button>
      </div>
      <button class="local-tts-button local-tts-follow-button" data-action="toggle-follow" type="button">Follow on</button>
      <button class="local-tts-button local-tts-icon-button local-tts-close-button" data-action="close" data-local-tts-icon="close" type="button" aria-label="Stop and close player" title="Stop and close player"></button>
    </div>
  `;
  root.append(panel);

  const refs = floatingPlayerRefs(panel);
  const api = {
    ...refs,
    show() {
      panel.hidden = false;
      updateFloatingPlayerReadableCenter(panel);
    },
    hide() {
      panel.hidden = true;
    },
    setStatus(value, statusState = "idle") {
      setFloatingPlayerStatus(refs, value, statusState);
    },
    setStatusState(statusState = "idle") {
      setFloatingPlayerStatusState(refs, statusState);
    },
    setProgress(progress) {
      renderFloatingPlayerProgress(refs, progress);
    },
    setPlaybackButton(options) {
      renderFloatingPlayerPlaybackButton(refs, options);
    },
    setSpeed(value) {
      renderFloatingPlayerSpeed(refs, value);
    },
    setFollow(options) {
      renderFloatingPlayerFollow(refs, options);
    },
    setSession(options) {
      renderFloatingPlayerSession(refs, options);
    },
    setPlacement(value) {
      renderFloatingPlayerPlacement(refs, value);
    },
    updateReadableCenter(rect) {
      updateFloatingPlayerReadableCenter(panel, rect);
    }
  };

  panel.addEventListener("click", event => {
    const button = event.target.closest("button[data-action]");
    if (!button) {
      return;
    }
    onAction(button.dataset.action, button, event);
  });

  return api;
}

export function floatingPlayerRefs(panel) {
  return {
    panel,
    statusRow: panel.querySelector(".local-tts-status-row"),
    status: panel.querySelector(".local-tts-status"),
    pauseButton: panel.querySelector('[data-action="pause"]'),
    closeButton: panel.querySelector('[data-action="close"]'),
    followButton: panel.querySelector('[data-action="toggle-follow"]'),
    speedValue: panel.querySelector('[data-field="speed-value"]'),
    timeProgress: panel.querySelector('[data-field="time-progress"]'),
    wordProgress: panel.querySelector('[data-field="word-progress"]'),
    session: panel.querySelector('[data-field="session"]'),
    sessionId: panel.querySelector('[data-field="session-id"]')
  };
}

export function setFloatingPlayerStatus(refs, value, statusState = "idle") {
  if (refs.status) {
    refs.status.textContent = value;
  }
  setFloatingPlayerStatusState(refs, statusState);
}

export function setFloatingPlayerStatusState(refs, value = "idle") {
  const statusState = value || "idle";
  if (refs.statusRow) {
    refs.statusRow.dataset.state = statusState;
  }
  if (refs.panel) {
    refs.panel.setAttribute("aria-busy", statusState === "busy" ? "true" : "false");
    refs.panel.classList.toggle("is-busy", statusState === "busy");
    refs.panel.classList.toggle("is-reading", statusState === "reading");
    refs.panel.classList.toggle("is-paused", statusState === "paused");
    refs.panel.classList.toggle("is-error", statusState === "error");
  }
}

export function renderFloatingPlayerProgress(refs, progress = {}) {
  const elapsedSeconds = Number(progress.elapsedSeconds || 0);
  const totalSeconds = Number(progress.totalSeconds || 0);
  const currentWords = Math.max(0, Math.round(Number(progress.currentWords || 0)));
  const totalWords = Math.max(0, Math.round(Number(progress.totalWords || 0)));
  if (refs.timeProgress) {
    const elapsedText = formatDurationSeconds(elapsedSeconds);
    const totalText = formatDurationSeconds(totalSeconds);
    const timeWidth = stableProgressWidth(elapsedText, totalText);
    renderStableProgressLine(refs.timeProgress, [
      { text: elapsedText, width: timeWidth, align: "end" },
      " / ",
      { text: totalText, width: timeWidth }
    ]);
  }
  if (refs.wordProgress) {
    const currentWordsText = String(currentWords);
    const totalWordsText = String(totalWords);
    const wordWidth = stableProgressWidth(currentWordsText, totalWordsText);
    renderStableProgressLine(refs.wordProgress, [
      { text: currentWordsText, width: wordWidth, align: "end" },
      " / ",
      { text: totalWordsText, width: wordWidth },
      " words"
    ]);
  }
}

function renderStableProgressLine(element, parts) {
  element.textContent = "";
  for (const part of parts) {
    if (typeof part === "string") {
      element.append(document.createTextNode(part));
      continue;
    }
    const value = document.createElement("span");
    value.className = "local-tts-progress-value";
    value.textContent = part.text;
    value.style.setProperty("--local-tts-progress-width", part.width);
    if (part.align) {
      value.dataset.align = part.align;
    }
    element.append(value);
  }
}

function stableProgressWidth(...values) {
  const maxLength = Math.max(1, ...values.map(value => String(value).length));
  return `${maxLength}ch`;
}

export function renderFloatingPlayerPlaybackButton(refs, { icon = "pause", label = "Pause reading", disabled = false } = {}) {
  if (!refs.pauseButton) {
    return;
  }
  refs.pauseButton.dataset.localTtsIcon = icon;
  refs.pauseButton.classList.toggle("is-loading", icon === "loading");
  refs.pauseButton.title = label;
  refs.pauseButton.setAttribute("aria-label", label);
  refs.pauseButton.disabled = Boolean(disabled);
}

export function renderFloatingPlayerSpeed(refs, value) {
  if (refs.speedValue) {
    refs.speedValue.textContent = formatSpeed(normalizeSpeed(value));
  }
}

export function renderFloatingPlayerFollow(refs, { enabled = true, active = true, disabled = false } = {}) {
  if (!refs.followButton) {
    return;
  }
  refs.followButton.disabled = Boolean(disabled);
  refs.followButton.classList.toggle("is-active", Boolean(enabled && active));
  refs.followButton.textContent = enabled ? "Follow" : "Follow off";
  refs.followButton.title = enabled && !active ? "Resume following highlighted text" : "Toggle highlighted text following";
}

export function renderFloatingPlayerSession(refs, { visible = false, sessionId = "" } = {}) {
  if (refs.session) {
    refs.session.hidden = !visible;
    refs.session.style.display = visible ? "" : "none";
  }
  if (refs.sessionId) {
    refs.sessionId.textContent = sessionId;
  }
}

export function renderFloatingPlayerPlacement(refs, value) {
  if (refs.panel) {
    refs.panel.dataset.placement = normalizePlayerPlacement(value);
  }
}

export function updateFloatingPlayerReadableCenter(panel, rect) {
  if (!panel || panel.hidden) {
    return;
  }
  const center = readableCenterX(panel, rect);
  if (Number.isFinite(center)) {
    panel.style.setProperty("--local-tts-readable-center-x", `${Math.round(center)}px`);
  }
}

export function readableCenterX(panel, rect) {
  const viewportCenter = window.innerWidth / 2;
  if (!rect) {
    return viewportCenter;
  }
  const panelWidth = panel ? panel.offsetWidth || 560 : 560;
  return clamp(rect.left + rect.width / 2, panelWidth / 2 + 14, window.innerWidth - panelWidth / 2 - 14);
}

export function normalizeSpeed(value) {
  const speed = Number(value || optionsDefaults().speed || FALLBACK_OPTIONS.speed);
  if (!Number.isFinite(speed)) {
    return optionsDefaults().speed || FALLBACK_OPTIONS.speed;
  }
  return Math.min(9, Math.max(0.05, Number(speed.toFixed(2))));
}

export function normalizeSpeedStep(value) {
  const defaults = optionsDefaults();
  const fallback = defaults.speedStep || FALLBACK_OPTIONS.speedStep;
  const step = Number(value || fallback);
  if (!Number.isFinite(step) || step <= 0) {
    return fallback;
  }
  return Math.min(0.5, Math.max(0.01, Number(step.toFixed(2))));
}

export function normalizePlayerPlacement(value) {
  const fallback = optionsDefaults().playerPlacement || FALLBACK_OPTIONS.playerPlacement;
  return ["top", "bottom", "left", "right"].includes(value) ? value : fallback;
}

export function formatSpeed(speed) {
  return `${normalizeSpeed(speed).toFixed(2)}x`;
}

export function formatDurationSeconds(seconds) {
  const totalSeconds = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainingSeconds = totalSeconds % 60;
  if (hours) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

export function unionRects(rects) {
  const left = Math.min(...rects.map(rect => rect.left));
  const right = Math.max(...rects.map(rect => rect.right));
  const top = Math.min(...rects.map(rect => rect.top));
  const bottom = Math.max(...rects.map(rect => rect.bottom));
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function optionsDefaults() {
  return globalThis.LocalTtsConfig && globalThis.LocalTtsConfig.DEFAULT_OPTIONS
    ? globalThis.LocalTtsConfig.DEFAULT_OPTIONS
    : FALLBACK_OPTIONS;
}
