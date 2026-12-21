(() => {
  const TABLE_READING_DEFAULTS = {
    announceTableSize: false,
    announceTableRowNumbers: false,
    repeatTableColumnNames: false
  };
  const TABLE_READING_FIELDS = Object.keys(TABLE_READING_DEFAULTS);
  const DEFAULT_OPTIONS = {
    optionsVersion: 1,
    modelId: "",
    voiceId: "",
    language: "en-US",
    speed: 1,
    useGpu: false,
    preemptiveGeneration: true,
    speedStep: 0.05,
    wordHighlightLagMs: 0,
    sentenceHighlightColor: "#facc15",
    wordHighlightColor: "#ea580c",
    wordHighlightTextColor: "#ffffff",
    includeUser: true,
    includeAssistant: true,
    codeBehavior: "stop",
    ...TABLE_READING_DEFAULTS,
    autoFollow: true,
    currentWordFrame: false,
    developerMode: false,
    playerPlacement: "top",
    audioFormat: "wav",
    keyboardShortcutsEnabled: true,
    shortcutSlow: "s",
    shortcutFast: "d",
    shortcutResetSpeed: "a",
    shortcutReadLatest: "l",
    shortcutPause: "p",
    shortcutStop: "x"
  };
  const SUPPORTED_LANGUAGES = new Set(["en-US", "en-GB", "es-ES", "fr-FR", "hi-IN", "it-IT", "pt-BR", "ja-JP", "zh-CN"]);
  const SUPPORTED_PLAYER_PLACEMENTS = new Set(["top", "bottom", "left", "right"]);
  const SHORTCUT_FIELDS = ["shortcutSlow", "shortcutFast", "shortcutResetSpeed", "shortcutReadLatest", "shortcutPause", "shortcutStop"];

  function tableReadingChanged(previous, next) {
    return TABLE_READING_FIELDS.some(field => previous[field] !== next[field]);
  }

  function normalizeShortcutKey(value) {
    return String(value || "").trim().toLowerCase();
  }

  function validateShortcuts(options, changes = options) {
    const editingShortcutField = SHORTCUT_FIELDS.some(field => Object.hasOwn(changes, field));
    const enablingShortcuts = Object.hasOwn(changes, "keyboardShortcutsEnabled") && options.keyboardShortcutsEnabled !== false;
    if (!editingShortcutField && !enablingShortcuts) return;
    const assigned = new Set();
    for (const field of SHORTCUT_FIELDS) {
      const key = normalizeShortcutKey(options[field]);
      if (!key) continue;
      if (key !== "space" && Array.from(key).length !== 1) {
        throw new Error(`Shortcut "${key}" must be one key, for example "s" or "space".`);
      }
      if (assigned.has(key)) {
        throw new Error(`Shortcut "${key}" is assigned to multiple actions.`);
      }
      assigned.add(key);
    }
  }

  function normalizeWordHighlightLagMs(value) {
    if (typeof value === "string" && !value.trim()) {
      return DEFAULT_OPTIONS.wordHighlightLagMs;
    }
    const ms = Number(value ?? DEFAULT_OPTIONS.wordHighlightLagMs);
    if (!Number.isFinite(ms)) {
      return DEFAULT_OPTIONS.wordHighlightLagMs;
    }
    return Math.min(500, Math.max(-250, Math.round(ms))) || 0;
  }

  function readStoredOptions(stored) {
    const options = { ...DEFAULT_OPTIONS, ...stored };
    // Do not carry retired server endpoints into browser-only preferences.
    delete options.serverUrl;
    const lag = normalizeWordHighlightLagMs(options.wordHighlightLagMs);
    // Older releases saved the 100 ms default on every preferences update.
    // Versioned records preserve a deliberate 100 ms choice after upgrading.
    options.wordHighlightLagMs = stored?.optionsVersion == null && lag === 100 ? DEFAULT_OPTIONS.wordHighlightLagMs : lag;
    return options;
  }

  function normalizeHighlightColor(value, fallback = "#facc15") {
    const color = String(value || "").trim();
    return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : fallback;
  }

  function normalizeLanguage(value) {
    const language = String(value || DEFAULT_OPTIONS.language);
    return SUPPORTED_LANGUAGES.has(language) ? language : DEFAULT_OPTIONS.language;
  }

  function normalizePlayerPlacement(value) {
    const placement = String(value || DEFAULT_OPTIONS.playerPlacement);
    return SUPPORTED_PLAYER_PLACEMENTS.has(placement) ? placement : DEFAULT_OPTIONS.playerPlacement;
  }

  globalThis.LocalTtsConfig = {
    // Site choices stay local, separate from the synced reader options.
    DEFAULT_SITE_MODE: "blacklist",
    DEFAULT_OPTIONS,
    TABLE_READING_FIELDS,
    tableReadingChanged,
    SHORTCUT_FIELDS,
    readStoredOptions,
    normalizeShortcutKey,
    validateShortcuts,
    normalizeLanguage,
    normalizePlayerPlacement,
    normalizeWordHighlightLagMs,
    normalizeHighlightColor
  };
})();
