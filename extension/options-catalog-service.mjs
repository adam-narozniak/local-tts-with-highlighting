import { normalizeSpeed } from "./floating-player-ui.mjs";

const { DEFAULT_OPTIONS, readStoredOptions, normalizeLanguage, tableReadingChanged } = globalThis.LocalTtsConfig;

export default class OptionsCatalogService {
  constructor({ state, sendMessage, shouldWarm = () => true, renderModelControls, renderSpeedControl, renderIncludeCodeControl, renderPlayerPlacement, updateFollowButton, renderDeveloperInfo, stopPlayback, clearCurrentAudio, clearAudioCache, schedulePreemptivePrepare, onCodeBehaviorChange, setStatus, debugLog }) {
    this.state = state;
    this.shouldWarm = shouldWarm;
    this.sendMessage = sendMessage;
    this.renderModelControls = renderModelControls;
    this.renderSpeedControl = renderSpeedControl;
    this.renderIncludeCodeControl = renderIncludeCodeControl;
    this.renderPlayerPlacement = renderPlayerPlacement;
    this.updateFollowButton = updateFollowButton;
    this.renderDeveloperInfo = renderDeveloperInfo;
    this.stopPlayback = stopPlayback;
    this.clearCurrentAudio = clearCurrentAudio;
    this.clearAudioCache = clearAudioCache;
    this.schedulePreemptivePrepare = schedulePreemptivePrepare;
    this.onCodeBehaviorChange = onCodeBehaviorChange;
    this.setStatus = setStatus;
    this.debugLog = debugLog;
  }

  bindOptionUpdates() {
    if (this.listening || !chrome.storage?.onChanged) {
      return;
    }
    this.listening = true;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync" || !changes.options || !changes.options.newValue) {
        return;
      }
      const nextOptions = this.normalizeOptionsForCatalog(changes.options.newValue);
      const previousOptions = this.normalizeOptionsForCatalog(this.state.options || DEFAULT_OPTIONS);
      const wasDeveloperMode = Boolean(this.state.options.developerMode);
      const voiceChanged = previousOptions.modelId !== nextOptions.modelId
        || previousOptions.voiceId !== nextOptions.voiceId
        || previousOptions.language !== nextOptions.language
        || previousOptions.audioFormat !== nextOptions.audioFormat
        || previousOptions.useGpu !== nextOptions.useGpu;
      const codeBehaviorChanged = previousOptions.codeBehavior !== nextOptions.codeBehavior;
      const queueOptionsChanged = voiceChanged
        || previousOptions.includeUser !== nextOptions.includeUser
        || previousOptions.includeAssistant !== nextOptions.includeAssistant
        || codeBehaviorChanged
        || tableReadingChanged(previousOptions, nextOptions);
      const speedChanged = previousOptions.speed !== nextOptions.speed;
      this.state.options = nextOptions;
      if (codeBehaviorChanged) this.onCodeBehaviorChange();
      if (speedChanged) {
        const speed = normalizeSpeed(nextOptions.speed);
        if (this.state.queue.length) {
          this.state.pendingDefaultSpeed = speed;
        } else {
          this.state.playbackSpeed = speed;
          this.state.pendingDefaultSpeed = null;
        }
      }
      if (this.state.catalog) {
        this.renderModelControls();
      } else {
        this.renderSpeedControl();
        this.renderIncludeCodeControl();
        this.renderPlayerPlacement();
        this.updateFollowButton();
        this.renderDeveloperInfo();
      }
      if (voiceChanged) {
        if (this.state.currentAudio || this.state.queue.length || this.state.playbackState !== "idle") {
          this.stopPlayback("Voice changed");
        } else {
          this.clearCurrentAudio();
        }
        this.clearAudioCache();
        this.warmSelectedVoice().catch(error => this.setStatus(error.message, "error"));
      }
      if (previousOptions.preemptiveGeneration !== nextOptions.preemptiveGeneration
          && this.state.playbackState === "idle" && !this.state.queue.length) {
        this.clearAudioCache();
      }
      if (queueOptionsChanged || previousOptions.preemptiveGeneration !== nextOptions.preemptiveGeneration) {
        this.schedulePreemptivePrepare();
      }
      if (!wasDeveloperMode && this.state.options.developerMode) {
        this.debugLog("developer-mode-enabled");
      }
    });
  }

  async loadOptionsAndCatalog() {
    const optionsResponse = await this.sendMessage({ type: "getOptions" });
    this.state.options = readStoredOptions(optionsResponse.options);
    this.state.optionsReady = true;
    this.renderDeveloperInfo();
    const modelsResponse = await this.sendMessage({ type: "models" });
    this.state.catalog = modelsResponse.catalog || { models: [] };
    this.state.options = this.normalizeOptionsForCatalog(this.state.options);
    this.state.playbackSpeed = normalizeSpeed(this.state.options.speed);
    this.renderModelControls();
    // Prepare saved model files without delaying the page's reading controls.
    // The engine's warm request never downloads or synthesizes page text.
    this.warmSelectedVoice().catch(() => {});
  }

  async ensureOptionsAndCatalog() {
    if (this.state.optionsReady && this.state.catalog) {
      return;
    }
    if (!this.state.loadPromise) {
      this.bindOptionUpdates();
      this.state.loadPromise = this.loadOptionsAndCatalog().finally(() => {
        this.state.loadPromise = null;
      });
    }
    await this.state.loadPromise;
  }

  selectedModel() {
    const models = this.state.catalog && Array.isArray(this.state.catalog.models) ? this.state.catalog.models : [];
    return models.find(model => model.id === this.state.options.modelId)
      || models.find(model => model.id === this.state.catalog.defaultModelId)
      || models.find(model => model.available)
      || models[0]
      || null;
  }

  selectedVoice() {
    const model = this.selectedModel();
    const voices = this.visibleVoices(model);
    if (!voices.length) {
      return null;
    }
    return voices.find(voice => voice.id === this.state.options.voiceId) || voices[0] || null;
  }

  visibleVoices(model = this.selectedModel()) {
    if (!model || !Array.isArray(model.voices)) {
      return [];
    }
    return model.voices.filter(voice => voice.locale === this.state.options.language);
  }

  normalizeOptionsForCatalog(options) {
    const normalized = readStoredOptions(options);
    normalized.language = normalizeLanguage(normalized.language);
    const models = this.state.catalog && Array.isArray(this.state.catalog.models) ? this.state.catalog.models : [];
    if (!models.length) {
      return normalized;
    }
    const model = models.find(candidate => candidate.id === normalized.modelId)
      || models.find(candidate => candidate.id === this.state.catalog.defaultModelId)
      || models.find(candidate => candidate.available)
      || models[0]
      || null;
    if (model) {
      normalized.modelId = model.id;
      const voices = Array.isArray(model.voices)
        ? model.voices.filter(candidate => candidate.locale === normalized.language)
        : [];
      const voice = voices.find(candidate => candidate.id === normalized.voiceId) || voices[0] || null;
      normalized.voiceId = voice ? voice.id : "";
    }
    return normalized;
  }

  async warmSelectedVoice() {
    if (!this.shouldWarm()) return;
    const model = this.selectedModel();
    const voice = this.selectedVoice();
    if (!model || !model.available) {
      return;
    }
    await this.sendMessage({
      type: "warm",
      payload: {
        modelId: model.id,
        voiceId: voice ? voice.id : "default",
        language: this.state.options.language || DEFAULT_OPTIONS.language
      }
    });
  }
}
