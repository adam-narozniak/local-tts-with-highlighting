import { ensureOfflineVoice, voiceStatusText, voiceDownloadLabel } from "./voice-setup.mjs";

const HIGHLIGHT_PRESETS = {
  classic: {
    sentenceHighlightColor: "#facc15",
    wordHighlightColor: "#ea580c",
    wordHighlightTextColor: "#ffffff"
  },
  ocean: {
    sentenceHighlightColor: "#bae6fd",
    wordHighlightColor: "#0369a1",
    wordHighlightTextColor: "#ffffff"
  },
  violet: {
    sentenceHighlightColor: "#ddd6fe",
    wordHighlightColor: "#7c3aed",
    wordHighlightTextColor: "#ffffff"
  },
  forest: {
    sentenceHighlightColor: "#bbf7d0",
    wordHighlightColor: "#15803d",
    wordHighlightTextColor: "#ffffff"
  },
  mono: {
    sentenceHighlightColor: "#e5e7eb",
    wordHighlightColor: "#111827",
    wordHighlightTextColor: "#ffffff"
  }
};

export function createOptionsController({
  document = globalThis.document,
  window = globalThis.window,
  chrome = globalThis.chrome,
  config = globalThis.LocalTtsConfig,
  confirm = globalThis.confirm,
  ensureVoice = ensureOfflineVoice,
  statusText = voiceStatusText,
  downloadLabel = voiceDownloadLabel,
  saveDebounceMs = 150,
  voicePollMs = 1000
} = {}) {
  const {
    DEFAULT_OPTIONS,
    SHORTCUT_FIELDS,
    TABLE_READING_FIELDS,
    normalizeHighlightColor,
    normalizeLanguage,
    normalizePlayerPlacement,
    normalizeShortcutKey,
    normalizeWordHighlightLagMs,
    validateShortcuts
  } = config;
  const SHORTCUT_OPTION_FIELDS = new Set(["keyboardShortcutsEnabled", ...SHORTCUT_FIELDS]);

  const els = {
    status: document.querySelector("#status"),
    useGpu: document.querySelector("#useGpu"),
    preemptiveGeneration: document.querySelector("#preemptiveGeneration"),
    modelId: document.querySelector("#modelId"),
    voiceId: document.querySelector("#voiceId"),
    voicePrev: document.querySelector("#voicePrev"),
    voiceNext: document.querySelector("#voiceNext"),
    voiceCard: document.querySelector("#voiceCard"),
    voicePreviewAudio: document.querySelector("#voicePreviewAudio"),
    voicePreviewStateLabel: document.querySelector("#voicePreviewState"),
    voiceCurrentName: document.querySelector("#voiceCurrentName"),
    voiceCurrentMeta: document.querySelector("#voiceCurrentMeta"),
    voiceSetupStatus: document.querySelector("#voiceSetupStatus"),
    voiceDownloadProgress: document.querySelector("#voiceDownloadProgress"),
    language: document.querySelector("#language"),
    speed: document.querySelector("#speed"),
    speedValue: document.querySelector("#speedValue"),
    speedStep: document.querySelector("#speedStep"),
    wordHighlightLagMs: document.querySelector("#wordHighlightLagMs"),
    sentenceHighlightColor: document.querySelector("#sentenceHighlightColor"),
    wordHighlightColor: document.querySelector("#wordHighlightColor"),
    wordHighlightTextColor: document.querySelector("#wordHighlightTextColor"),
    highlightPresetButtons: [...document.querySelectorAll("[data-highlight-preset]")],
    highlightReset: document.querySelector("#highlightReset"),
    speedDecrease: document.querySelector("#speedDecrease"),
    speedIncrease: document.querySelector("#speedIncrease"),
    roles: document.querySelector("#roles"),
    codeBehavior: document.querySelector("#codeBehavior"),
    audioFormat: document.querySelector("#audioFormat"),
    tableReading: TABLE_READING_FIELDS.map(field => document.querySelector(`#${field}`)),
    autoFollow: document.querySelector("#autoFollow"),
    playerPlacement: document.querySelector("#playerPlacement"),
    playerPlacementPreview: document.querySelector("#playerPlacementPreview"),
    currentWordFrame: document.querySelector("#currentWordFrame"),
    developerMode: document.querySelector("#developerMode"),
    keyboardShortcutsEnabled: document.querySelector("#keyboardShortcutsEnabled"),
    shortcutStatus: document.querySelector("#shortcutStatus"),
    shortcutSlow: document.querySelector("#shortcutSlow"),
    shortcutFast: document.querySelector("#shortcutFast"),
    shortcutResetSpeed: document.querySelector("#shortcutResetSpeed"),
    shortcutReadLatest: document.querySelector("#shortcutReadLatest"),
    shortcutPause: document.querySelector("#shortcutPause"),
    shortcutStop: document.querySelector("#shortcutStop"),
    highlightPreview: document.querySelector("#highlightPreview"),
    highlightPreviewAnimate: document.querySelector("#highlightPreviewAnimate"),
    downloadVoices: document.querySelector("#downloadVoices"),
    cancelDownload: document.querySelector("#cancelDownload"),
    removeVoices: document.querySelector("#removeVoices")
  };

  let savedOptions = { ...DEFAULT_OPTIONS };
  let inFlightOptionChanges = {};
  let pendingOptionChanges = {};
  let pendingShortcutChanges = {};
  let options = { ...DEFAULT_OPTIONS };
  let catalog = { models: [] };
  let selectionSaveTimer = null;
  let savingOptions = Promise.resolve();
  let optionEditRevision = 0;
  let voicePreviewRequestId = 0;
  let voicePreviewAbort;
  let voicePreviewVoiceId = "";
  let voicePreviewState = "idle";
  let highlightPreviewTimer = null;
  let voiceSetupPollTimer = null;
  let storageChangeListener = null;
  let warmedForGpu = null;

  function recomputeOptions() {
    options = {
      ...DEFAULT_OPTIONS,
      ...savedOptions,
      ...inFlightOptionChanges,
      ...pendingOptionChanges,
      ...pendingShortcutChanges
    };
    return options;
  }

  function applyEffectiveOptions() {
    const previous = options;
    recomputeOptions();
    const voiceChanged = ["modelId", "language", "voiceId"].some(field => previous[field] !== options[field]);
    fillForm();
    if (voiceChanged && (catalog.models || []).length) {
      renderModels();
    }
  }

  function hasShortcutFields(changes) {
    return Object.keys(changes).some(field => SHORTCUT_OPTION_FIELDS.has(field));
  }

  function splitShortcutChanges(changes) {
    const shortcutChanges = {};
    const otherChanges = {};
    for (const [key, value] of Object.entries(changes)) {
      if (SHORTCUT_OPTION_FIELDS.has(key)) shortcutChanges[key] = value;
      else otherChanges[key] = value;
    }
    return { shortcutChanges, otherChanges };
  }

  function isShortcutValidationError(error) {
    return Boolean(error && /^Shortcut "/.test(error.message || ""));
  }

  async function init() {
    const response = await sendMessage({ type: "getOptions" });
    savedOptions = { ...DEFAULT_OPTIONS, ...(response.options || {}) };
    recomputeOptions();
    fillForm();
    bindEvents();
    bindStorageUpdates();
    refreshVoiceSetup();
    if (voicePollMs > 0) {
      voiceSetupPollTimer = window.setInterval(refreshVoiceSetup, voicePollMs);
    }
    try {
      await loadCatalog();
      if (els.status.textContent === "Loading...") {
        setStatus("");
      }
    } catch (error) {
      setStatus(`Could not load offline voices: ${error.message}`);
    }
  }

  function destroy() {
    window.clearTimeout(selectionSaveTimer);
    selectionSaveTimer = null;
    window.clearInterval(highlightPreviewTimer);
    highlightPreviewTimer = null;
    window.clearInterval(voiceSetupPollTimer);
    voiceSetupPollTimer = null;
    voicePreviewAbort?.abort();
    if (storageChangeListener && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.removeListener(storageChangeListener);
      storageChangeListener = null;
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

  function bindStorageUpdates() {
    if (!chrome.storage || !chrome.storage.onChanged) {
      return;
    }
    storageChangeListener = (changes, area) => {
      if (area !== "sync" || !changes.options || !changes.options.newValue) {
        return;
      }
      savedOptions = { ...DEFAULT_OPTIONS, ...changes.options.newValue };
      applyEffectiveOptions();
    };
    chrome.storage.onChanged.addListener(storageChangeListener);
  }

  function bindEvents() {
    for (const field of ["useGpu", "preemptiveGeneration"]) {
      els[field].addEventListener("change", () => {
        if (field === "useGpu") { stopVoicePreview(); }
        scheduleOptionSave({ [field]: els[field].checked });
      });
    }
    els.downloadVoices.onclick = () => sendMessage({ type: "voiceDownload" }).then(refreshVoiceSetup).catch(error => setStatus(error.message));
    els.cancelDownload.onclick = () => sendMessage({ type: "voiceCancel" }).then(refreshVoiceSetup).catch(error => setStatus(error.message));
    els.removeVoices.onclick = () => {
      if (confirm("Remove the model? You’ll need to download it again to read.")) {
        sendMessage({ type: "voiceRemove" }).then(refreshVoiceSetup).catch(error => setStatus(error.message));
      }
    };

    els.modelId.addEventListener("change", () => {
      options.modelId = els.modelId.value;
      options.voiceId = "";
      renderLanguages();
      renderVoices();
      scheduleOptionSave({ modelId: options.modelId, language: options.language, voiceId: options.voiceId });
    });

    els.voiceId.addEventListener("change", () => {
      options.voiceId = els.voiceId.value;
      renderVoiceCarousel();
      scheduleOptionSave({ language: options.language, voiceId: options.voiceId });
    });

    els.voicePrev.addEventListener("click", () => selectAdjacentVoice(-1));
    els.voiceNext.addEventListener("click", () => selectAdjacentVoice(1));
    els.voiceCard.addEventListener("click", () => toggleSelectedVoicePreview());
    els.voicePreviewAudio.addEventListener("ended", () => finishVoicePreview());
    els.voicePreviewAudio.addEventListener("pause", () => {
      if (voicePreviewState === "playing") {
        finishVoicePreview();
      }
    });

    els.language.addEventListener("change", () => {
      options.language = els.language.value;
      options.voiceId = "";
      renderVoices();
      scheduleOptionSave({ language: options.language, voiceId: options.voiceId });
    });

    els.speed.addEventListener("input", () => {
      setSpeed(els.speed.value);
      scheduleOptionSave({ speed: options.speed });
    });

    els.speedDecrease.addEventListener("click", () => {
      setSpeed(normalizeSpeed(options.speed) - normalizeSpeedStep(options.speedStep));
      scheduleOptionSave({ speed: options.speed });
    });

    els.speedIncrease.addEventListener("click", () => {
      setSpeed(normalizeSpeed(options.speed) + normalizeSpeedStep(options.speedStep));
      scheduleOptionSave({ speed: options.speed });
    });

    els.speedStep.addEventListener("change", () => {
      const speedStep = normalizeSpeedStep(els.speedStep.value);
      scheduleOptionSave({ speedStep });
      renderSpeedControls();
    });

    els.wordHighlightLagMs.addEventListener("change", () => {
      const wordHighlightLagMs = normalizeWordHighlightLagMs(els.wordHighlightLagMs.value);
      scheduleOptionSave({ wordHighlightLagMs });
      renderTimingControls();
    });

    for (const field of ["sentenceHighlightColor", "wordHighlightColor", "wordHighlightTextColor"]) {
      els[field].addEventListener("change", () => {
        const value = normalizeHighlightColor(els[field].value, DEFAULT_OPTIONS[field]);
        scheduleOptionSave({ [field]: value });
        renderHighlightControls();
      });
    }

    els.highlightPresetButtons.forEach(button => {
      button.addEventListener("click", () => {
        applyHighlightPreset(button.dataset.highlightPreset);
      });
    });

    els.highlightReset.addEventListener("click", resetHighlightDefaults);

    els.currentWordFrame.addEventListener("change", () => {
      scheduleOptionSave({ currentWordFrame: els.currentWordFrame.checked });
      renderHighlightControls();
    });

    els.highlightPreviewAnimate.addEventListener("click", animateHighlightPreview);

    els.keyboardShortcutsEnabled.addEventListener("change", handleKeyboardShortcutsToggle);

    els.roles.addEventListener("change", () => {
      const roles = els.roles.value;
      scheduleOptionSave({ includeUser: roles !== "assistant", includeAssistant: roles !== "user" });
    });
    for (const field of ["codeBehavior", "audioFormat"]) {
      els[field].addEventListener("change", () => scheduleOptionSave({ [field]: els[field].value }));
    }
    for (const input of [...els.tableReading, els.autoFollow, els.developerMode]) {
      input.addEventListener("change", () => scheduleOptionSave({ [input.id]: input.checked }));
    }

    els.playerPlacement.addEventListener("change", () => {
      const playerPlacement = normalizePlayerPlacement(els.playerPlacement.value);
      scheduleOptionSave({ playerPlacement });
      renderPlayerPlacementControls();
    });

    for (const field of SHORTCUT_FIELDS) {
      els[field].addEventListener("change", () => {
        const value = normalizeShortcutKey(els[field].value);
        els[field].value = value;
        commitShortcutChanges({ [field]: value });
      });
    }
  }

  function handleKeyboardShortcutsToggle() {
    const enabled = els.keyboardShortcutsEnabled.checked;
    if (!enabled) {
      // Discard any unsaved invalid shortcut draft so stored shortcuts stay valid when re-enabled.
      pendingShortcutChanges = {};
      setShortcutStatus("");
      scheduleOptionSave({ keyboardShortcutsEnabled: false });
      renderShortcutControls();
      return;
    }
    commitShortcutChanges({ keyboardShortcutsEnabled: true });
  }

  function commitShortcutChanges(changes) {
    const candidatePending = { ...pendingShortcutChanges, ...changes };
    const candidateOptions = {
      ...DEFAULT_OPTIONS,
      ...savedOptions,
      ...inFlightOptionChanges,
      ...pendingOptionChanges,
      ...candidatePending
    };
    try {
      validateShortcuts(candidateOptions, candidatePending);
    } catch (error) {
      pendingShortcutChanges = candidatePending;
      recomputeOptions();
      renderShortcutControls();
      setShortcutStatus(error.message);
      return;
    }
    pendingShortcutChanges = {};
    setShortcutStatus("");
    scheduleOptionSave(candidatePending);
    renderShortcutControls();
  }

  async function loadCatalog() {
    const response = await sendMessage({ type: "models" });
    catalog = response.catalog || { models: [] };
    renderModels();
  }

  function fillForm() {
    els.useGpu.checked = options.useGpu === true;
    els.preemptiveGeneration.checked = options.preemptiveGeneration !== false;
    options.language = normalizeLanguage(options.language);
    renderSpeedControls();
    renderTimingControls();
    els.codeBehavior.value = options.codeBehavior;
    els.audioFormat.value = options.audioFormat;
    for (const input of els.tableReading) {
      input.checked = options[input.id] === true;
    }
    els.autoFollow.checked = Boolean(options.autoFollow);
    renderPlayerPlacementControls();
    els.currentWordFrame.checked = Boolean(options.currentWordFrame);
    renderHighlightControls();
    els.developerMode.checked = Boolean(options.developerMode);
    renderShortcutControls();
    els.roles.value = options.includeUser && options.includeAssistant
      ? "both"
      : options.includeAssistant
        ? "assistant"
        : "user";
  }

  function renderModels() {
    els.modelId.innerHTML = "";
    for (const model of catalog.models || []) {
      const option = document.createElement("option");
      option.value = model.id;
      option.disabled = !model.available;
      option.textContent = `${model.name}${model.available ? "" : " (unavailable)"}`;
      els.modelId.append(option);
    }
    const model = selectedModel();
    if (model) {
      options.modelId = model.id;
      els.modelId.value = model.id;
    }
    renderLanguages();
    renderVoices();
  }

  function renderLanguages() {
    const model = selectedModel();
    const languages = modelLanguages(model);
    const previous = normalizeLanguage(options.language);
    els.language.innerHTML = "";

    for (const language of languages) {
      const option = document.createElement("option");
      option.value = language.code;
      option.textContent = language.name;
      els.language.append(option);
    }

    if (languages.some(language => language.code === previous)) {
      options.language = previous;
    } else if (languages[0]) {
      options.language = languages[0].code;
    } else {
      options.language = DEFAULT_OPTIONS.language;
    }
    els.language.value = options.language;
  }

  function renderVoices() {
    els.voiceId.innerHTML = "";
    const model = selectedModel();
    const voices = visibleVoices(model);
    for (const voice of voices) {
      const option = document.createElement("option");
      option.value = voice.id;
      option.textContent = `${voice.name} (${voice.locale || "local"})`;
      els.voiceId.append(option);
    }
    const voice = selectedVoice();
    if (voice) {
      options.voiceId = voice.id;
      els.voiceId.value = voice.id;
    }
    renderVoiceCarousel();
  }

  function modelLanguages(model) {
    const languages = model && Array.isArray(model.languages) ? model.languages : [];
    return languages
      .map(language => typeof language === "string" ? { code: language, name: language } : language)
      .filter(language => language && language.code);
  }

  function selectedLanguage() {
    return modelLanguages(selectedModel()).find(language => language.code === options.language) || null;
  }

  function visibleVoices(model = selectedModel()) {
    if (!model || !Array.isArray(model.voices)) {
      return [];
    }
    return model.voices.filter(voice => voice.locale === options.language);
  }

  function selectedModel() {
    const models = catalog.models || [];
    return models.find(model => model.id === options.modelId)
      || models.find(model => model.id === catalog.defaultModelId)
      || models.find(model => model.available)
      || models[0]
      || null;
  }

  function selectedVoice() {
    const model = selectedModel();
    const voices = visibleVoices(model);
    if (!voices.length) {
      return null;
    }
    return voices.find(voice => voice.id === options.voiceId) || voices[0] || null;
  }

  function renderVoiceCarousel() {
    const voices = visibleVoices();
    const voice = selectedVoice();
    const language = selectedLanguage();
    const hasMultipleVoices = voices.length > 1;
    els.voicePrev.disabled = !hasMultipleVoices;
    els.voiceNext.disabled = !hasMultipleVoices;
    els.voiceCard.disabled = !voice;
    els.voiceCard.classList.toggle("is-loading", Boolean(voice && voicePreviewVoiceId === voice.id && voicePreviewState === "loading"));
    els.voiceCard.classList.toggle("is-playing", Boolean(voice && voicePreviewVoiceId === voice.id && voicePreviewState === "playing"));
    renderVoicePreviewStateLabel(voice);
    if (!voice) {
      els.voiceCurrentName.textContent = "No voices";
      els.voiceCurrentMeta.textContent = language ? `No ${language.name} voices in this catalog` : "Select a language";
      els.voiceCard.setAttribute("aria-label", "No voice available");
      return;
    }

    const index = Math.max(0, voices.findIndex(candidate => candidate.id === voice.id));
    els.voiceCurrentName.textContent = voice.name;
    els.voiceCurrentMeta.textContent = `${index + 1} of ${voices.length}`;
    const action = voicePreviewVoiceId === voice.id && voicePreviewState !== "idle" ? "Stop preview" : "Preview";
    els.voiceCard.setAttribute("aria-label", `${action} ${voice.name}, ${index + 1} of ${voices.length}`);
  }

  function renderVoicePreviewStateLabel(voice) {
    const previewingSelectedVoice = Boolean(voice && voicePreviewVoiceId === voice.id && voicePreviewState !== "idle");
    const stateText = previewingSelectedVoice
      ? voicePreviewState === "loading" ? "Loading" : "Playing"
      : "";
    els.voicePreviewStateLabel.textContent = stateText;
    els.voicePreviewStateLabel.dataset.state = previewingSelectedVoice ? voicePreviewState : "idle";
  }

  function selectAdjacentVoice(direction) {
    const voices = visibleVoices();
    if (!voices.length) {
      return;
    }
    stopVoicePreview();
    const currentIndex = Math.max(0, voices.findIndex(voice => voice.id === options.voiceId));
    const nextIndex = (currentIndex + direction + voices.length) % voices.length;
    const nextVoiceId = voices[nextIndex].id;
    scheduleOptionSave({ language: options.language, voiceId: nextVoiceId });
    els.voiceId.value = options.voiceId;
    renderVoiceCarousel();
  }

  function toggleSelectedVoicePreview() {
    const voice = selectedVoice();
    if (voice && voicePreviewVoiceId === voice.id && voicePreviewState !== "idle") {
      stopVoicePreview({ clearStatus: true });
      return;
    }
    previewSelectedVoice();
  }

  async function previewSelectedVoice() {
    const model = selectedModel();
    const voice = selectedVoice();
    const language = selectedLanguage();
    if (!model || !voice) {
      setStatus("Select a voice to preview");
      return;
    }

    voicePreviewAbort?.abort();
    voicePreviewAbort = new AbortController();
    const requestId = ++voicePreviewRequestId;
    voicePreviewVoiceId = voice.id;
    voicePreviewState = "loading";
    renderVoiceCarousel();
    try {
      els.voicePreviewAudio.pause();
      els.voicePreviewAudio.removeAttribute("src");
      if (!await ensureVoice(sendMessage, { signal: voicePreviewAbort.signal })) {
        if (requestId === voicePreviewRequestId) finishVoicePreview();
        return;
      }
      if (requestId !== voicePreviewRequestId) return;
      const response = await sendMessage({
        type: "synthesizeReader",
        payload: {
          text: language && language.sampleText ? language.sampleText : "This is a short preview of the selected voice.",
          modelId: model.id,
          voiceId: voice.id,
          language: options.language,
          rateWpm: Math.round(model.baseWpm || 175),
          audioFormat: "wav"
        }
      });
      if (requestId !== voicePreviewRequestId) {
        return;
      }
      els.voicePreviewAudio.src = `data:${response.contentType || "audio/wav"};base64,${response.audioBase64 || ""}`;
      await els.voicePreviewAudio.play();
      if (requestId !== voicePreviewRequestId) {
        return;
      }
      voicePreviewState = "playing";
      renderVoiceCarousel();
      setStatus("");
    } catch (error) {
      if (requestId === voicePreviewRequestId) {
        finishVoicePreview();
        setStatus(error.message || "Voice preview failed");
      }
    } finally {
      renderVoiceCarousel();
    }
  }

  function stopVoicePreview(previewOptions = {}) {
    voicePreviewAbort?.abort();
    voicePreviewRequestId += 1;
    els.voicePreviewAudio.pause();
    els.voicePreviewAudio.removeAttribute("src");
    finishVoicePreview();
    if (previewOptions.clearStatus) {
      setStatus("");
    }
  }

  function finishVoicePreview() {
    voicePreviewVoiceId = "";
    voicePreviewState = "idle";
    els.voicePreviewAudio.pause();
    els.voicePreviewAudio.removeAttribute("src");
    els.voicePreviewAudio.load();
    renderVoiceCarousel();
  }

  async function savePendingOptions(revision) {
    if (revision !== optionEditRevision || !Object.keys(pendingOptionChanges).length) return;
    const changes = pendingOptionChanges;
    pendingOptionChanges = {};
    inFlightOptionChanges = changes;
    let response;
    try {
      response = await sendMessage({ type: "saveOptions", options: changes });
    } catch (error) {
      inFlightOptionChanges = {};
      if (isShortcutValidationError(error) && hasShortcutFields(changes)) {
        const { shortcutChanges, otherChanges } = splitShortcutChanges(changes);
        pendingShortcutChanges = { ...shortcutChanges, ...pendingShortcutChanges };
        pendingOptionChanges = { ...otherChanges, ...pendingOptionChanges };
        recomputeOptions();
        setShortcutStatus(error.message);
        if (Object.keys(otherChanges).length) {
          schedulePendingFlush();
        }
        return;
      }
      pendingOptionChanges = { ...changes, ...pendingOptionChanges };
      recomputeOptions();
      throw error;
    }
    inFlightOptionChanges = {};
    savedOptions = { ...DEFAULT_OPTIONS, ...(response.options || {}) };
    if (Object.hasOwn(changes, "useGpu")) {
      warmedForGpu = null;
    }
    if (revision !== optionEditRevision) {
      recomputeOptions();
      return;
    }
    applyEffectiveOptions();
    setStatus("");
    if (!Object.keys(pendingShortcutChanges).length) {
      setShortcutStatus("");
    }
  }

  function schedulePendingFlush() {
    const revision = ++optionEditRevision;
    window.clearTimeout(selectionSaveTimer);
    selectionSaveTimer = window.setTimeout(() => {
      selectionSaveTimer = null;
      savingOptions = savingOptions.then(() => savePendingOptions(revision))
        .catch(error => { if (revision === optionEditRevision) setStatus(error.message); });
    }, saveDebounceMs);
  }

  function scheduleOptionSave(changes) {
    Object.assign(pendingOptionChanges, changes);
    recomputeOptions();
    schedulePendingFlush();
  }

  function setStatus(value) {
    els.status.textContent = value;
  }

  function setShortcutStatus(value) {
    if (els.shortcutStatus) {
      els.shortcutStatus.textContent = value;
    }
  }

  function normalizeSpeed(value) {
    const speed = Number(value || DEFAULT_OPTIONS.speed);
    if (!Number.isFinite(speed)) {
      return DEFAULT_OPTIONS.speed;
    }
    return Math.min(9, Math.max(0.05, Number(speed.toFixed(2))));
  }

  function normalizeSpeedStep(value) {
    const step = Number(value || DEFAULT_OPTIONS.speedStep);
    if (!Number.isFinite(step) || step <= 0) {
      return DEFAULT_OPTIONS.speedStep;
    }
    return Math.min(0.5, Math.max(0.01, Number(step.toFixed(2))));
  }

  function renderSpeedControls() {
    options.speed = normalizeSpeed(options.speed);
    options.speedStep = normalizeSpeedStep(options.speedStep);
    els.speed.step = String(options.speedStep);
    els.speed.value = String(options.speed);
    els.speedValue.textContent = `${options.speed.toFixed(2)}x`;
    els.speedStep.value = String(options.speedStep);
  }

  function renderTimingControls() {
    options.wordHighlightLagMs = normalizeWordHighlightLagMs(options.wordHighlightLagMs);
    els.wordHighlightLagMs.value = String(options.wordHighlightLagMs);
  }

  function renderPlayerPlacementControls() {
    options.playerPlacement = normalizePlayerPlacement(options.playerPlacement);
    els.playerPlacement.value = options.playerPlacement;
    els.playerPlacementPreview.dataset.placement = options.playerPlacement;
  }

  function renderHighlightControls() {
    options.sentenceHighlightColor = normalizeHighlightColor(options.sentenceHighlightColor, DEFAULT_OPTIONS.sentenceHighlightColor);
    options.wordHighlightColor = normalizeHighlightColor(options.wordHighlightColor, DEFAULT_OPTIONS.wordHighlightColor);
    options.wordHighlightTextColor = normalizeHighlightColor(options.wordHighlightTextColor, DEFAULT_OPTIONS.wordHighlightTextColor);
    els.sentenceHighlightColor.value = options.sentenceHighlightColor;
    els.wordHighlightColor.value = options.wordHighlightColor;
    els.wordHighlightTextColor.value = options.wordHighlightTextColor;
    renderHighlightPresetState();
    syncHighlightPreviewStyles();
  }

  function renderHighlightPresetState() {
    const activePreset = matchingHighlightPreset();
    els.highlightPresetButtons.forEach(button => {
      const active = button.dataset.highlightPreset === activePreset;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function matchingHighlightPreset() {
    return Object.entries(HIGHLIGHT_PRESETS).find(([, preset]) => {
      return preset.sentenceHighlightColor === options.sentenceHighlightColor
        && preset.wordHighlightColor === options.wordHighlightColor
        && preset.wordHighlightTextColor === options.wordHighlightTextColor;
    })?.[0] || "";
  }

  function applyHighlightPreset(name) {
    const preset = HIGHLIGHT_PRESETS[name];
    if (!preset) {
      return;
    }
    scheduleOptionSave(preset);
    renderHighlightControls();
  }

  function resetHighlightDefaults() {
    const { sentenceHighlightColor, wordHighlightColor, wordHighlightTextColor, currentWordFrame } = DEFAULT_OPTIONS;
    const changes = { sentenceHighlightColor, wordHighlightColor, wordHighlightTextColor, currentWordFrame };
    scheduleOptionSave(changes);
    els.currentWordFrame.checked = options.currentWordFrame;
    renderHighlightControls();
  }

  function syncHighlightPreviewStyles() {
    const sentence = normalizeHighlightColor(options.sentenceHighlightColor, DEFAULT_OPTIONS.sentenceHighlightColor);
    const word = normalizeHighlightColor(options.wordHighlightColor, DEFAULT_OPTIONS.wordHighlightColor);
    const wordInk = normalizeHighlightColor(options.wordHighlightTextColor, DEFAULT_OPTIONS.wordHighlightTextColor);
    els.highlightPreview.style.setProperty("--preview-sentence-bg", hexToRgba(sentence, 0.46));
    els.highlightPreview.style.setProperty("--preview-word-bg", word);
    els.highlightPreview.style.setProperty("--preview-word-ink", wordInk);
    els.highlightPreview.style.setProperty(
      "--preview-word-shadow",
      els.currentWordFrame.checked ? `0 0 0 1px ${hexToRgba(wordInk, 0.72)}, 0 0 0 3px ${hexToRgba(word, 0.26)}` : "none"
    );
  }

  function hexToRgba(value, alpha) {
    const color = normalizeHighlightColor(value, "#000000");
    const red = Number.parseInt(color.slice(1, 3), 16);
    const green = Number.parseInt(color.slice(3, 5), 16);
    const blue = Number.parseInt(color.slice(5, 7), 16);
    return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
  }

  function animateHighlightPreview() {
    const words = [...els.highlightPreview.querySelectorAll(".highlight-preview-word")];
    if (!words.length) {
      return;
    }
    if (highlightPreviewTimer) {
      window.clearInterval(highlightPreviewTimer);
      highlightPreviewTimer = null;
    }

    let index = 0;
    els.highlightPreviewAnimate.disabled = true;
    els.highlightPreviewAnimate.textContent = "Animating";
    setHighlightPreviewWord(words, index);
    highlightPreviewTimer = window.setInterval(() => {
      index += 1;
      if (index >= words.length) {
        window.clearInterval(highlightPreviewTimer);
        highlightPreviewTimer = null;
        els.highlightPreviewAnimate.disabled = false;
        els.highlightPreviewAnimate.textContent = "Animate preview";
        return;
      }
      setHighlightPreviewWord(words, index);
    }, 420);
  }

  function setHighlightPreviewWord(words, activeIndex) {
    words.forEach((word, index) => {
      word.classList.toggle("is-current", index === activeIndex);
    });
  }

  function renderShortcutControls() {
    const enabled = options.keyboardShortcutsEnabled !== false;
    els.keyboardShortcutsEnabled.checked = enabled;
    for (const field of SHORTCUT_FIELDS) {
      if (!enabled || document.activeElement !== els[field]) {
        els[field].value = normalizeShortcutKey(options[field]);
      }
      els[field].disabled = !enabled;
    }
  }

  function setSpeed(value) {
    options.speed = normalizeSpeed(value);
    renderSpeedControls();
  }

  async function refreshVoiceSetup() {
    try {
      const { state } = await sendMessage({ type: "voiceStatus" });
      els.voiceSetupStatus.textContent = statusText(state);
      const active = ["downloading", "loading"].includes(state.phase);
      const saved = ["ready", "downloaded"].includes(state.phase);
      els.downloadVoices.hidden = active || saved;
      els.downloadVoices.textContent = downloadLabel(state);
      els.cancelDownload.hidden = state.phase !== "downloading";
      els.removeVoices.hidden = active || !state.completedBytes;
      els.voiceDownloadProgress.hidden = !active;
      if (state.phase === "downloading") els.voiceDownloadProgress.value = state.completedBytes / state.totalBytes;
      else els.voiceDownloadProgress.removeAttribute("value");
      const stateUseGpu = Boolean(state.useGpu);
      if (state.phase === "ready") {
        warmedForGpu = stateUseGpu;
      } else if (state.phase === "downloaded" && warmedForGpu !== stateUseGpu) {
        warmedForGpu = stateUseGpu;
        sendMessage({ type: "warm" }).catch(() => {});
      } else if (!active && !saved) {
        warmedForGpu = null;
      }
    } catch (error) {
      els.voiceSetupStatus.textContent = error.message;
    }
  }

  return {
    init,
    destroy,
    refreshVoiceSetup,
    getOptions: () => ({ ...options })
  };
}
