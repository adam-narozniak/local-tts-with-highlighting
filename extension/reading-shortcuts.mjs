export function bindWordSeeking({ signal, state, seekToMessageWord }) {
  document.addEventListener("click", event => {
    if (event.isTrusted === false) return;
    const target = event.target instanceof Element ? event.target : null;
    const page = state.currentMessage?.pageHighlights;
    if (page) {
      if (!target || !state.currentMessage.element.contains(target) || event.defaultPrevented ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !document.getSelection()?.isCollapsed ||
          target.closest("a[href], button, [role=button], [contenteditable], .local-tts-message-toolbar")) return;
      const index = page.wordAtPoint(event.clientX, event.clientY);
      if (index < 0) return;
      event.preventDefault();
      event.stopPropagation();
      seekToMessageWord(index);
      return;
    }
    const wordNode = target ? target.closest(".local-tts-word[data-local-tts-word-index]") : null;
    if (!wordNode || !state.currentMessage || !state.currentMessage.element.contains(wordNode)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    seekToMessageWord(Number(wordNode.dataset.localTtsWordIndex));
  }, { capture: true, signal });
}

export function bindKeyboardShortcuts({ signal, state, currentPageKind, allowShortcut = () => true, stepSpeed, resetSpeed, readLatestMessage, pauseOrResume, stopPlayback, setStatus }) {
  document.addEventListener("keydown", event => {
    if (event.isTrusted === false) return;
    const action = keyboardShortcutAction(event, { state, currentPageKind });
    if (!action || !allowShortcut(action)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    runKeyboardShortcut(action, {
      stepSpeed,
      resetSpeed,
      readLatestMessage,
      pauseOrResume,
      stopPlayback
    }).catch(error => setStatus(error.message || "Keyboard shortcut failed", "error"));
  }, { capture: true, signal });
}

function keyboardShortcutAction(event, { state, currentPageKind }) {
  if (!state.optionsReady || state.options.keyboardShortcutsEnabled === false || currentPageKind() === "unsupported" || event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || editableShortcutTarget(event.target)) {
    return "";
  }
  const key = normalizeShortcutKey(event.key === " " ? "space" : event.key);
  const actions = shortcutActionsByKey(state.options);
  return actions.get(key) || "";
}

function editableShortcutTarget(target) {
  const element = target instanceof Element ? target : null;
  return Boolean(element && element.closest("input, textarea, select, button, [contenteditable], .local-tts-panel"));
}

function shortcutActionsByKey(options) {
  const actions = new Map();
  addShortcutAction(actions, options.shortcutSlow, "speed-slower");
  addShortcutAction(actions, options.shortcutFast, "speed-faster");
  addShortcutAction(actions, options.shortcutResetSpeed, "speed-reset");
  addShortcutAction(actions, options.shortcutReadLatest, "read-latest");
  addShortcutAction(actions, options.shortcutPause, "pause");
  addShortcutAction(actions, options.shortcutStop, "stop");
  return actions;
}

function addShortcutAction(actions, key, action) {
  const normalized = normalizeShortcutKey(key);
  if (normalized && !actions.has(normalized)) {
    actions.set(normalized, action);
  }
}

function normalizeShortcutKey(value) {
  return String(value || "").trim().toLowerCase();
}

async function runKeyboardShortcut(action, { stepSpeed, resetSpeed, readLatestMessage, pauseOrResume, stopPlayback }) {
  if (action === "speed-slower") {
    await stepSpeed(-1);
  } else if (action === "speed-faster") {
    await stepSpeed(1);
  } else if (action === "speed-reset") {
    await resetSpeed();
  } else if (action === "read-latest") {
    await readLatestMessage();
  } else if (action === "pause") {
    pauseOrResume();
  } else if (action === "stop") {
    stopPlayback("Stopped");
  }
}
