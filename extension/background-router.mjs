import { CATALOG, VOICES } from "./kokoro-assets.mjs";

export function createBackgroundRouter({
  chrome = globalThis.chrome,
  config = globalThis.LocalTtsConfig,
  catalog = CATALOG,
  voices = VOICES
} = {}) {
  const {
    DEFAULT_OPTIONS,
    SHORTCUT_FIELDS,
    readStoredOptions,
    normalizeHighlightColor,
    normalizeLanguage,
    normalizePlayerPlacement,
    normalizeShortcutKey,
    validateShortcuts
  } = config;

  let pendingOptionSave = Promise.resolve();
  // One offscreen page owns downloads and inference across all tabs. The service
  // worker may restart without dropping the saved model or the running worker.
  let creatingOffscreen;

  async function requestVoice(type, payload = {}) {
    if (!chrome.offscreen) {
      throw new Error("This Chrome version does not support offline voices. Update Chrome and reload the extension.");
    }
    if (!creatingOffscreen) {
      creatingOffscreen = (async () => {
        const contexts = await chrome.runtime.getContexts({
          contextTypes: ["OFFSCREEN_DOCUMENT"],
          documentUrls: [chrome.runtime.getURL("offscreen.html")]
        });
        if (!contexts.length) {
          await chrome.offscreen.createDocument({
            url: "offscreen.html",
            reasons: ["WORKERS"],
            justification: "Download and run the offline Kokoro speech model in a shared worker."
          });
        }
      })().finally(() => { creatingOffscreen = null; });
    }
    await creatingOffscreen;
    const response = await chrome.runtime.sendMessage({ target: "voice-engine", type, payload });
    if (!response?.ok) throw new Error(response?.error || "The offline voice engine is unavailable.");
    return response.result;
  }

  function normalizeOptions(stored) {
    const options = readStoredOptions(stored);
    options.language = normalizeLanguage(options.language);
    options.playerPlacement = normalizePlayerPlacement(options.playerPlacement);
    options.sentenceHighlightColor = normalizeHighlightColor(options.sentenceHighlightColor, DEFAULT_OPTIONS.sentenceHighlightColor);
    options.wordHighlightColor = normalizeHighlightColor(options.wordHighlightColor, DEFAULT_OPTIONS.wordHighlightColor);
    options.wordHighlightTextColor = normalizeHighlightColor(options.wordHighlightTextColor, DEFAULT_OPTIONS.wordHighlightTextColor);
    for (const field of SHORTCUT_FIELDS) {
      options[field] = normalizeShortcutKey(options[field]);
    }
    options.modelId = "kokoro-browser";
    options.audioFormat = "wav";
    if (!["en-US", "en-GB"].includes(options.language)) options.language = "en-US";
    options.voiceId = voices.find(voice => voice.id === options.voiceId && voice.locale === options.language)?.id
      || voices.find(voice => voice.locale === options.language).id;
    return options;
  }

  async function getOptions() {
    const stored = await chrome.storage.sync.get("options");
    return normalizeOptions(stored.options);
  }

  function saveOptions(changes) {
    // Keep the read and write together when two extension surfaces save at once.
    const save = pendingOptionSave.then(async () => {
      const current = await getOptions();
      const options = normalizeOptions({ ...current, ...changes });
      validateShortcuts(options, changes);
      await chrome.storage.sync.set({ options });
      return options;
    });
    pendingOptionSave = save.catch(() => {});
    return save;
  }

  function tabAudioState(sender) {
    const mutedInfo = sender && sender.tab && sender.tab.mutedInfo;
    return {
      muted: Boolean(mutedInfo && mutedInfo.muted),
      reason: mutedInfo && mutedInfo.reason ? mutedInfo.reason : ""
    };
  }

  async function handleMessage(message, sender) {
    const type = message && message.type;
    if (type === "getOptions") {
      return { options: await getOptions() };
    }
    if (type === "saveOptions") {
      return { options: await saveOptions(message.options || {}) };
    }
    if (type === "models") {
      return { catalog };
    }
    if (type === "warm") {
      return { result: await requestVoice("warm") };
    }
    if (type === "readerStarted") {
      // Only already-loaded readers in the sender's tab receive this. No
      // host access, text, URL or new injection is needed to stop prior audio.
      if (Number.isInteger(sender.tab?.id)) {
        await chrome.tabs.sendMessage(sender.tab.id, {
          type, sessionId: message.sessionId, startedAt: message.startedAt
        }).catch(() => {});
      }
      return {};
    }
    if (type === "tabAudioState") {
      return tabAudioState(sender);
    }
    if (type === "synthesizeReader") {
      return requestVoice("synthesize", message.payload || {});
    }
    if (type === "prepareReader") {
      return requestVoice("prepareSpeech", message.payload || {});
    }
    if (type === "clientDiagnostic") {
      return { diagnostic: { stored: false } };
    }
    if (["voiceStatus", "voiceDownload", "voiceCancel", "voiceRemove"].includes(type)) {
      return {
        state: await requestVoice(
          ({ voiceStatus: "status", voiceDownload: "download", voiceCancel: "cancel", voiceRemove: "remove" })[type]
        )
      };
    }
    throw new Error(`Unknown extension message: ${type}`);
  }

  function onMessage(message, sender, sendResponse) {
    if (message?.target) return false;
    handleMessage(message, sender)
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error.message || "Extension request failed." }));
    return true;
  }

  function onStorageChanged(changes, area) {
    if (area !== "sync" || !changes.options) return;
    const { useGpu, preemptiveGeneration } = readStoredOptions(changes.options.newValue);
    chrome.runtime.sendMessage({ target: "voice-engine", type: "configure", options: { useGpu, preemptiveGeneration } })
      .catch(() => {}); // No offscreen document is needed until the reader is used.
  }

  function onActionClicked(tab) {
    if (chrome.sidePanel && chrome.sidePanel.open && tab && Number.isInteger(tab.windowId)) {
      chrome.sidePanel.open({ windowId: tab.windowId })
        .catch(() => chrome.runtime.openOptionsPage());
      return;
    }
    chrome.runtime.openOptionsPage();
  }

  return { handleMessage, onMessage, onStorageChanged, onActionClicked };
}
