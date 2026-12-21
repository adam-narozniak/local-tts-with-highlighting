const LIVE_QUEUE_EXTENSION_STABLE_MS = 1800;
const LIVE_QUEUE_EXTENSION_MAX_WAIT_MS = 12000;
const LIVE_QUEUE_EXTENSION_POLL_MS = 300;

export default class LiveQueueExtension {
  constructor({ state, scanMessages, activePlugin, includeRole, buildQueue, stopPlayback, extractMessageSegments, messageLabel, debugLog, setStatus, updatePauseButton }) {
    this.state = state;
    this.scanMessages = scanMessages;
    this.activePlugin = activePlugin;
    this.includeRole = includeRole;
    this.buildQueue = buildQueue;
    this.stopPlayback = stopPlayback;
    this.extractMessageSegments = extractMessageSegments;
    this.messageLabel = messageLabel;
    this.debugLog = debugLog;
    this.setStatus = setStatus;
    this.updatePauseButton = updatePauseButton;
  }

  extendQueueFromLiveMessage(runId) {
    if (runId !== this.state.queueRunId) {
      return false;
    }
    const lastItem = this.state.queue[this.state.queue.length - 1];
    if (!lastItem || (lastItem.type !== "speech" && lastItem.type !== "code-stop")) {
      return false;
    }
    const fallbackConsumedWordCount = lastItem.type === "speech" ? lastItem.messageWordEndIndex : lastItem.messageWordIndex;

    this.scanMessages();
    if (runId !== this.state.queueRunId) {
      return false;
    }
    if (!this.shouldWaitForLiveQueueExtension()) {
      return false;
    }
    const message = this.findLiveMessageForQueuedMessage(lastItem.message, fallbackConsumedWordCount);
    if (!message || !this.includeRole(message.role)) {
      return false;
    }

    const previousLength = this.state.queue.length;
    const revision = this.state.queuePlan.reconcilePendingMessage(previousLength, this.buildQueue([message]));
    if (revision.status === "conflict") {
      this.stopPlayback("Previously read text changed. Restart this message to continue.");
      return false;
    }
    const addedItemCount = this.state.queue.length - previousLength;
    if (!addedItemCount) {
      return false;
    }

    this.debugLog("queue-extended", {
      messageLabel: this.messageLabel(message),
      consumedWordCount: fallbackConsumedWordCount,
      addedItemCount,
      queueLength: this.state.queue.length
    });
    return true;
  }

  shouldWaitForLiveQueueExtension() {
    const lastItem = this.state.queue[this.state.queue.length - 1];
    if (!lastItem || !this.activePlugin().liveUpdates || lastItem.message.role !== "assistant") {
      return false;
    }
    const includedMessages = this.state.messages.filter(message => this.includeRole(message.role));
    const latestIncludedMessage = includedMessages[includedMessages.length - 1];
    return Boolean(latestIncludedMessage && (
      this.isSameLiveMessage(latestIncludedMessage, lastItem.message)
      || this.canReconnectLiveMessageByPrefix(latestIncludedMessage, lastItem)
    ));
  }

  findLiveMessageForQueuedMessage(queuedMessage, consumedWordCount = 0) {
    const exact = this.state.messages.find(candidate => candidate.id === queuedMessage.id);
    if (exact) {
      // A node token alone cannot identify a recycled post or anonymous
      // chat turn. While queued, its opening must still match the source.
      if (exact.stable === false && consumedWordCount > 0
          && !this.liveMessagePrefixMatches(exact, queuedMessage.id, consumedWordCount)) return null;
      return exact;
    }
    if (!this.activePlugin().liveUpdates) {
      return null;
    }
    if (this.isStable(queuedMessage)) {
      return null;
    }
    const candidate = this.state.messages.find(message => message.role === queuedMessage.role
      && (message.element === queuedMessage.element || message.index === queuedMessage.index)
      && this.liveMessagePrefixMatches(message, queuedMessage.id, consumedWordCount));
    if (!candidate) return null;
    // A streamed turn may gain a stable ID or remount. Adopt the verified ID
    // on the queue, leaving discovery and its button keyed to the live DOM.
    for (const item of this.state.queue) {
      if (item.message.id === queuedMessage.id) item.message = candidate;
    }
    return candidate;
  }

  isStable(message) {
    return message.stable ?? this.activePlugin().isStableMessageId?.(message.id);
  }

  canReconnectLiveMessageByPrefix(candidate, queuedItem) {
    if (!candidate || !queuedItem || this.isStable(queuedItem.message)) {
      return false;
    }
    const consumedWordCount = queuedItem.type === "speech" ? queuedItem.messageWordEndIndex : queuedItem.messageWordIndex;
    return candidate.role === queuedItem.message.role
      && candidate.index === queuedItem.message.index
      && this.liveMessagePrefixMatches(candidate, queuedItem.message.id, consumedWordCount);
  }

  liveMessagePrefixMatches(candidate, queuedMessageId, consumedWordCount) {
    if (consumedWordCount <= 0) {
      return false;
    }
    return this.state.queuePlan.consumedPrefixMatches(queuedMessageId, consumedWordCount, this.buildQueue([candidate]));
  }

  isSameLiveMessage(candidate, queuedMessage) {
    if (!candidate || !queuedMessage) {
      return false;
    }
    return candidate.id === queuedMessage.id;
  }

  async waitForLiveQueueExtension(runId) {
    const startedAt = Date.now();
    const waitId = ++this.state.liveQueueWaitId;
    let lastSignature = this.liveQueueMessageSignature();
    let stableSince = Date.now();
    this.state.playbackState = "generating";
    this.updatePauseButton();
    this.setStatus("Waiting for more text...", "busy");
    while (Date.now() - startedAt < LIVE_QUEUE_EXTENSION_MAX_WAIT_MS) {
      await delay(LIVE_QUEUE_EXTENSION_POLL_MS);
      if (runId !== this.state.queueRunId || waitId !== this.state.liveQueueWaitId) {
        return "cancelled";
      }
      if (this.state.playbackState === "paused") {
        return "paused";
      }
      if (this.extendQueueFromLiveMessage(runId)) {
        return "extended";
      }
      const signature = this.liveQueueMessageSignature();
      if (signature !== lastSignature) {
        lastSignature = signature;
        stableSince = Date.now();
        continue;
      }
      if (Date.now() - stableSince >= LIVE_QUEUE_EXTENSION_STABLE_MS) {
        return "timeout";
      }
    }
    return "timeout";
  }

  liveQueueMessageSignature() {
    const lastItem = this.state.queue[this.state.queue.length - 1];
    if (!lastItem) {
      return "";
    }
    const consumedWordCount = lastItem.type === "speech" ? lastItem.messageWordEndIndex : lastItem.messageWordIndex;
    this.scanMessages();
    const message = this.findLiveMessageForQueuedMessage(lastItem.message, consumedWordCount);
    if (!message || !this.includeRole(message.role)) {
      return "";
    }
    return this.extractMessageSegments(message, "include")
      .filter(segment => segment.type === "text")
      .map(segment => segment.text)
      .join("\n");
  }

  cancel() {
    this.state.liveQueueWaitId += 1;
  }
}

function delay(ms) {
  return new Promise(resolve => window.setTimeout(resolve, ms));
}
