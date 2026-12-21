import PageHighlights from "./page-highlights.mjs";

const ReaderCore = globalThis.LocalTtsReaderCore;
const SitePlugins = globalThis.LocalTtsSitePlugins;
const PluginConstants = SitePlugins.constants;
const DomExtraction = SitePlugins.domExtraction;

export default class MessageHighlighter {
  constructor({
    state,
    activePlugin,
    pluginForMessage,
    extractMessageSegments,
    reportClientDiagnostic,
    messageLabel,
    queueItemDiagnostic,
    updatePlayerProgress,
    sentenceHighlightName,
    mutateDom = callback => callback()
  }) {
    this.state = state;
    this.mutateDom = mutateDom;
    this.activePlugin = activePlugin;
    this.pluginForMessage = pluginForMessage;
    this.extractMessageSegments = extractMessageSegments;
    this.reportClientDiagnostic = reportClientDiagnostic;
    this.messageLabel = messageLabel;
    this.queueItemDiagnostic = queueItemDiagnostic;
    this.updatePlayerProgress = updatePlayerProgress;
    this.sentenceHighlightName = sentenceHighlightName;
  }

  prepareMessageHighlight(item, entry = null) {
    return this.mutateDom(() => this.prepareMessageHighlightDom(item, entry));
  }

  refreshDetachedHighlight(item, entry) {
    const current = this.state.currentMessage;
    if (!current || item.skipHighlight) return;
    const { element } = item.message;
    const detached = span => span && !element.contains(span);
    if (current === item.message && !current.wordSpans?.some(span =>
      Array.isArray(span) ? span.some(detached) : detached(span))) return;

    const wordIndex = this.state.activeWordIndex;
    this.prepareMessageHighlight(item, entry);
    this.state.currentMessage = item.message;
    if (wordIndex >= 0) this.setActiveWord(item.message, wordIndex);
  }

  prepareMessageHighlightDom(item, entry) {
    const message = item.message;
    // A narration-only segment clears the ranges but keeps the message.
    // Reuse a manual read's seek targets only while they are installed.
    if ((message.selectionSegments || message.pageHighlights) && this.state.currentMessage === message) return;
    this.clearActiveHighlight();
    if (message.pageRegion) {
      message.sentenceWordRanges = ReaderCore.sentenceWordRangesFromText(item.messageHighlightText, item.messageWordCount, {
        locale: this.state.options.language
      });
      message.pageHighlights = new PageHighlights(item.messageSourceWords, {
        sentenceName: this.sentenceHighlightName, panel: this.state.ui.panel, frame: this.state.options.currentWordFrame
      });
      this.applyHighlightPalette(message);
      return;
    }
    const plugin = this.pluginForMessage(message);
    if (!message.selectionSegments) unwrapCopiedWords(message.element);
    this.state.activeWordIndex = -1;
    this.state.activeSentenceIndex = -1;
    let targetText = this.originalHighlightTextForItem(item);
    let sourceWords = item.messageSourceWords;
    if (!validSourceWords(message.element, targetText, sourceWords)) {
      // Matching text elsewhere in the containing block is outside our scope.
      if (message.selectionSegments) {
        message.wordSpans = [];
        return;
      }
      const current = this.currentMessageHighlightSource(message, item.codeBehavior);
      if (current.text && validSourceWords(message.element, current.text, current.sourceWords)) {
        if (current.text !== targetText) this.remapQueuedMessageWordIndexes(message, targetText, current.text);
        targetText = current.text;
        sourceWords = current.sourceWords;
      } else {
        targetText = this.highlightTargetTextForItem(message, item);
        sourceWords = null;
      }
    }
    message.element.classList.add("local-tts-active-message");
    message.highlightBoundarySelector = plugin.highlightBoundarySelector(item.codeBehavior);
    const roots = message.selectionSegments ? null : plugin.readableBodies?.(message.element).roots;
    message.highlightRoots = roots?.length > 1 ? roots : null;
    const wrapStats = sourceWords
      ? this.wrapSourceWords(message, targetText, sourceWords)
      : this.wrapMessageWords(message, targetText || this.state.queuePlan.highlightTextFor(item), item.codeBehavior);
    if (message.wordSpans.some(Array.isArray) && typeof window.ResizeObserver === "function") {
      this.wordLayoutObserver = new window.ResizeObserver(() => {
        if (this.state.currentMessage === message) {
          updateWordJoins(wordSpansFor(message, this.state.activeWordIndex));
        }
      });
      this.wordLayoutObserver.observe(message.element);
    }
    if (plugin.interactionZIndex) {
      for (const span of message.wordSpans.flat()) {
        span.style.position = "relative";
        span.style.zIndex = plugin.interactionZIndex;
      }
    }
    this.applyHighlightPalette(message);
    this.reportHighlightDiagnostic(item, entry, wrapStats);
  }

  prepareUnhighlightedMessage(item) {
    this.clearActiveHighlight();
    this.state.activeWordIndex = -1;
    this.state.activeSentenceIndex = -1;
    item.message.element.classList.add("local-tts-active-message");
  }

  setActiveWord(message, wordIndex) {
    if (message.pageHighlights) {
      const index = this.sentenceIndexForWord(message, wordIndex);
      if (index !== this.state.activeSentenceIndex) message.pageHighlights.showSentence(message.sentenceWordRanges[index]);
      this.state.activeSentenceIndex = index;
      this.state.activeWordIndex = wordIndex;
      message.pageHighlights.showWord(wordIndex, this.state.autoFollow);
      this.updatePlayerProgress?.();
      return;
    }
    toggleWordSpanClass(message, this.state.activeWordIndex, "is-current", false);
    this.setActiveSentence(message, this.sentenceIndexForWord(message, wordIndex));
    this.state.activeWordIndex = wordIndex;
    updateWordJoins(wordSpansFor(message, wordIndex));
    toggleWordSpanClass(message, wordIndex, "is-current", true);
    const current = firstWordSpan(message, wordIndex);
    if (current) {
      if (this.state.autoFollow) {
        // The Play button may be at the end of a long reply. A multi-screen
        // smooth scroll can keep restarting at every word before it arrives.
        const rect = current.getBoundingClientRect();
        const offscreen = rect.bottom < 0 || rect.top > window.innerHeight;
        current.scrollIntoView({
          block: offscreen ? "center" : "nearest",
          inline: "nearest",
          behavior: offscreen ? "instant" : "smooth"
        });
      }
    }
    if (typeof this.updatePlayerProgress === "function") {
      this.updatePlayerProgress();
    }
  }

  messageWordIndexForLocalWord(item, localWordIndex) {
    return this.state.queuePlan.messageWordIndexForLocalWord(item, localWordIndex);
  }

  highlightTargetTextForItem(message, item) {
    const queuedText = this.originalHighlightTextForItem(item);
    const queuedWordCount = ReaderCore.wordRangesFromText(queuedText).length;
    if (!this.pluginForMessage(message).liveUpdates) {
      message.highlightTargetDiagnostic = {
        source: "queued",
        queuedWordCount,
        currentWordCount: 0,
        remapped: false
      };
      return queuedText;
    }

    const currentText = this.currentMessageHighlightText(message, item.codeBehavior);
    if (!currentText) {
      message.highlightTargetDiagnostic = {
        source: "queued-empty-current",
        queuedWordCount,
        currentWordCount: 0,
        remapped: false
      };
      return queuedText;
    }

    const currentWordCount = ReaderCore.wordRangesFromText(currentText).length;
    if (currentText === queuedText) {
      message.highlightTargetDiagnostic = {
        source: "queued-current-match",
        queuedWordCount,
        currentWordCount,
        remapped: false
      };
      return queuedText;
    }

    const remapStats = this.remapQueuedMessageWordIndexes(message, queuedText, currentText);
    message.highlightTargetDiagnostic = {
      source: "current-dom",
      queuedWordCount,
      currentWordCount,
      remapped: true,
      remap: remapStats,
      queuedText,
      currentText
    };
    return currentText;
  }

  originalHighlightTextForItem(item) {
    if (!Object.prototype.hasOwnProperty.call(item, "originalMessageHighlightText")) {
      item.originalMessageHighlightText = this.state.queuePlan.highlightTextFor(item);
    }
    return item.originalMessageHighlightText || item.messageHighlightText || item.text || "";
  }

  remapQueuedMessageWordIndexes(message, fromText, toText) {
    const fromWords = ReaderCore.wordRangesFromText(fromText);
    const toWords = ReaderCore.wordRangesFromText(toText);
    const oldToCurrentIndexes = ReaderCore.mapWordSequenceIndexes(fromWords, toWords);
    const stats = {
      fromWordCount: fromWords.length,
      toWordCount: toWords.length,
      speechItemCount: 0,
      localWordCount: 0,
      mappedLocalWordCount: 0,
      unmappedLocalWordCount: 0
    };

    for (const queueItem of this.state.queue) {
      if (queueItem.type !== "speech" || queueItem.message !== message) {
        continue;
      }

      if (!Object.prototype.hasOwnProperty.call(queueItem, "originalMessageHighlightText")) {
        queueItem.originalMessageHighlightText = queueItem.messageHighlightText || "";
      }
      const previousIndexes = this.originalQueueItemMessageWordIndexes(queueItem);
      const remappedIndexes = previousIndexes.map(index => {
        if (index < 0) {
          return -1;
        }
        const remapped = oldToCurrentIndexes[index];
        return remapped >= 0 ? remapped : -1;
      });
      const mappedIndexes = remappedIndexes.filter(index => index >= 0);
      queueItem.messageHighlightText = toText;
      queueItem.messageWordCount = toWords.length;
      queueItem.messageWordIndexes = remappedIndexes;
      queueItem.messageWordStartIndex = mappedIndexes.length ? Math.min(...mappedIndexes) : 0;
      queueItem.messageWordEndIndex = mappedIndexes.length ? Math.max(...mappedIndexes) + 1 : 0;

      stats.speechItemCount += 1;
      stats.localWordCount += remappedIndexes.length;
      stats.mappedLocalWordCount += mappedIndexes.length;
      stats.unmappedLocalWordCount += remappedIndexes.length - mappedIndexes.length;
    }

    message.speechWordCount = toWords.length;
    return stats;
  }

  queueItemMessageWordIndexes(item) {
    if (Array.isArray(item.messageWordIndexes)) {
      return item.messageWordIndexes.slice();
    }
    const wordCount = item.timingWords ? item.timingWords.length : 0;
    return Array.from({ length: wordCount }, (_, index) => item.messageWordStartIndex + index);
  }

  originalQueueItemMessageWordIndexes(item) {
    if (!Array.isArray(item.originalMessageWordIndexes)) {
      item.originalMessageWordIndexes = this.queueItemMessageWordIndexes(item);
    }
    return item.originalMessageWordIndexes.slice();
  }

  currentMessageHighlightText(message, codeBehavior) {
    return this.currentMessageHighlightSource(message, codeBehavior).text;
  }

  currentMessageHighlightSource(message, codeBehavior) {
    if (typeof this.extractMessageSegments !== "function") {
      return { text: "", sourceWords: null };
    }
    const parts = [];
    const sourceWords = [];
    let mapped = true;
    for (const segment of this.extractMessageSegments(message, codeBehavior)) {
      if (segment.type !== "text" || segment.skipHighlight) {
        continue;
      }
      const highlightText = segment.highlightText || segment.text;
      if (highlightText && ReaderCore.wordRangesFromText(highlightText).length) {
        parts.push(highlightText);
        if (Array.isArray(segment.sourceWords)) sourceWords.push(...segment.sourceWords);
        else mapped = false;
      }
    }
    return { text: parts.join("\n").trim(), sourceWords: mapped ? sourceWords : null };
  }

  reportHighlightDiagnostic(item, entry, wrapStats) {
    if (!this.state.options.developerMode || typeof this.reportClientDiagnostic !== "function") {
      return;
    }
    this.reportClientDiagnostic("highlight-prepared", {
      messageLabel: typeof this.messageLabel === "function" ? this.messageLabel(item.message) : "",
      playbackState: this.state.playbackState,
      queueIndex: this.state.queueIndex,
      queueLength: this.state.queue.length,
      details: {
        item: typeof this.queueItemDiagnostic === "function" ? this.queueItemDiagnostic(item) : {},
        target: item.message.highlightTargetDiagnostic || {},
        wrap: wrapStats || {},
        audio: {
          duration: entry && Number.isFinite(entry.duration) ? entry.duration : 0,
          wordTimelineCount: entry && Array.isArray(entry.wordTimeline) ? entry.wordTimeline.length : 0,
          alignment: entry && entry.metadata ? entry.metadata.alignment || {} : {}
        }
      }
    });
  }

  clearActiveHighlight(range) {
    return this.mutateDom(() => this.clearActiveHighlightDom(range));
  }

  clearActiveHighlightDom(range) {
    this.wordLayoutObserver?.disconnect();
    this.wordLayoutObserver = null;
    this.clearCssSentenceHighlight();
    if (!this.state.currentMessage) {
      return;
    }
    const message = this.state.currentMessage;
    message.pageHighlights?.clear();
    message.pageHighlights = null;
    this.clearActiveSentence(message);
    if (Array.isArray(message.unwrap)) {
      for (const unwrap of message.unwrap.reverse()) {
        unwrap(range);
      }
    }
    // On disable there will be no further discovery pass to reconcile a
    // copied row. Restore tracked text first, then unwrap only copies.
    const disabled = this.state.signal?.aborted || this.state.siteReader?.signal.aborted;
    const copies = disabled ? document.querySelectorAll(".local-tts-active-message") : [];
    for (const root of copies) unwrapCopiedWords(root);
    this.restorePalette?.(copies);
    this.restorePalette = null;
    message.element.classList.remove("local-tts-active-message");
    message.wordSpans = [];
    message.sentenceWordRanges = [];
    message.unwrap = [];
    message.highlightBoundarySelector = "";
    message.highlightRoots = null;
    this.state.currentMessage = null;
    this.state.activeWordIndex = -1;
    this.state.activeSentenceIndex = -1;
  }

  highlightCodeStop(item) {
    this.clearActiveHighlight();
    this.clearCodeStop();
    item.message.element.classList.add("local-tts-active-message");
    if (item.element) {
      item.element.classList.add("local-tts-code-stop");
      if (this.state.autoFollow) {
        item.element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      }
    }
  }

  clearCodeStop() {
    for (const element of document.querySelectorAll(".local-tts-code-stop")) {
      element.classList.remove("local-tts-code-stop");
    }
    for (const element of document.querySelectorAll(".local-tts-active-message")) {
      element.classList.remove("local-tts-active-message");
    }
  }

  applyHighlightPalette(message) {
    const sample = firstMessageWordSpan(message) || message.element;
    const palette = customHighlightPalette(this.state.options) || highlightPaletteForBackground(closestBackgroundColor(sample));
    const frame = this.state.options.currentWordFrame ? palette.wordFrame : "transparent";
    const glow = this.state.options.currentWordFrame ? palette.wordGlow : "transparent";
    const original = message.pageRegion ? document.documentElement : message.element;
    const restorePage = applyTemporaryStyles(document.documentElement, {
      "--local-tts-sentence-highlight": palette.sentenceBg
    });
    const restoreMessage = applyTemporaryStyles(original, {
      "--local-tts-sentence-bg": palette.sentenceBg,
      "--local-tts-sentence-ring": palette.sentenceRing,
      "--local-tts-word-bg": palette.wordBg,
      "--local-tts-word-ink": palette.wordInk,
      "--local-tts-word-shadow": `0 0 0 1px ${frame}, 0 0 0 ${palette.wordGlowSize}px ${glow}`,
      "--local-tts-word-frame": frame,
      "--local-tts-word-glow": glow,
      "--local-tts-word-glow-size": `${palette.wordGlowSize}px`
    });
    this.restorePalette = copies => {
      // Discovery may have rebound the same message to a replacement row.
      if (message.pageRegion) restoreMessage();
      else for (const root of new Set([original, message.element, ...copies])) restoreMessage(root);
      restorePage();
    };
  }

  wrapSourceWords(message, targetText, sourceWords) {
    message.wordSpans = [];
    message.unwrap = [];
    message.sentenceWordRanges = ReaderCore.sentenceWordRangesFromText(targetText, sourceWords.length, {
      locale: this.state.options.language || "en-US"
    });
    const byNode = new Map();
    sourceWords.forEach((spans, wordIndex) => {
      for (const span of spans) {
        if (!byNode.has(span.node)) byNode.set(span.node, []);
        byNode.get(span.node).push({ ...span, wordIndex });
      }
    });
    for (const [textNode, ranges] of byNode) {
      const fragment = document.createDocumentFragment();
      const original = textNode.nodeValue;
      let cursor = 0;
      for (const range of ranges.sort((a, b) => a.startOffset - b.startOffset)) {
        if (cursor < range.startOffset) fragment.append(document.createTextNode(original.slice(cursor, range.startOffset)));
        const span = document.createElement("span");
        span.className = "local-tts-word";
        span.dataset.localTtsWordIndex = String(range.wordIndex);
        span.textContent = original.slice(range.startOffset, range.endOffset);
        fragment.append(span);
        addWordSpan(message, range.wordIndex, span);
        cursor = range.endOffset;
      }
      if (cursor < original.length) fragment.append(document.createTextNode(original.slice(cursor)));
      replaceTextWithHighlight(message, textNode, fragment);
    }
    return { source: "extraction-spans", targetWordCount: sourceWords.length, wrappedTargetWordCount: sourceWords.length, missingTargetWordCount: 0, textNodeCount: byNode.size };
  }

  wrapMessageWords(message, targetText, codeBehavior = "stop") {
    const plugin = this.pluginForMessage(message);
    const hooks = plugin.hooks || SitePlugins.unsupportedPlugin.hooks;
    message.wordSpans = [];
    message.sentenceWordRanges = [];
    message.unwrap = [];
    const targetWords = ReaderCore.wordsFromText(targetText);
    message.sentenceWordRanges = ReaderCore.sentenceWordRangesFromText(targetText, targetWords.length, {
      locale: this.state.options.language || "en-US"
    });
    const includeNode = plugin.highlightFilter?.(message.element);
    const walker = document.createTreeWalker(message.element, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || (includeNode && !includeNode(node)) || parent.closest(hooks.skipSelector || PluginConstants.SKIP_SELECTOR)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (DomExtraction.isInsideSourceContent(node, hooks)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (codeBehavior !== "include" && parent.closest("pre")) {
          return NodeFilter.FILTER_REJECT;
        }
        if (parent.closest("table") && !parent.closest("td, th")) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      textNodes.push(node);
    }

    const domWords = [];
    for (const textNode of textNodes) {
      const wordPattern = ReaderCore.createWordPattern();
      let match;
      while ((match = wordPattern.exec(textNode.nodeValue))) {
        domWords.push(match[0]);
      }
    }
    const targetWordIndexes = ReaderCore.mapWordSequenceIndexes(domWords, targetWords);
    const wrappedTargetIndexes = new Set();
    const wrappedApostropheTextNodes = new Set();
    let wrappedDomWordCount = 0;

    let domWordIndex = 0;
    for (let textNodeIndex = 0; textNodeIndex < textNodes.length; textNodeIndex += 1) {
      const textNode = textNodes[textNodeIndex];
      const original = textNode.nodeValue;
      const wordPattern = ReaderCore.createWordPattern();
      let match;
      let cursor = 0;
      const fragment = document.createDocumentFragment();
      let changed = false;
      while ((match = wordPattern.exec(original))) {
        const word = match[0];
        const targetIndex = targetWordIndexes[domWordIndex];
        domWordIndex += 1;
        if (targetIndex < 0 || targetIndex >= targetWords.length) {
          continue;
        }
        wrappedDomWordCount += 1;
        wrappedTargetIndexes.add(targetIndex);
        wrapPreviousApostropheTextNode(message, textNodes, textNodeIndex, word, targetWords[targetIndex], targetIndex, wrappedApostropheTextNodes);
        if (match.index > cursor) {
          const leadingText = original.slice(cursor, match.index);
          if (!isSplitApostropheSuffix(leadingText, word, targetWords[targetIndex])) {
            fragment.append(document.createTextNode(leadingText));
          }
        }
        const span = document.createElement("span");
        span.className = "local-tts-word";
        const leadingText = original.slice(cursor, match.index);
        span.textContent = isSplitApostropheSuffix(leadingText, word, targetWords[targetIndex]) ? leadingText + word : word;
        span.dataset.localTtsWordIndex = String(targetIndex);
        fragment.append(span);
        addWordSpan(message, targetIndex, span);
        cursor = match.index + word.length;
        changed = true;
      }
      if (!changed) {
        continue;
      }
      if (cursor < original.length) {
        fragment.append(document.createTextNode(original.slice(cursor)));
      }
      replaceTextWithHighlight(message, textNode, fragment);
    }
    return {
      targetWordCount: targetWords.length,
      domWordCount: domWords.length,
      wrappedDomWordCount,
      unmappedDomWordCount: Math.max(0, domWords.length - wrappedDomWordCount),
      wrappedTargetWordCount: wrappedTargetIndexes.size,
      missingTargetWordCount: Math.max(0, targetWords.length - wrappedTargetIndexes.size),
      missingTargetText: targetWords.filter((word, index) => !wrappedTargetIndexes.has(index)).slice(0, 40),
      unmappedDomText: domWords.filter((word, index) => {
        const targetIndex = targetWordIndexes[index];
        return targetIndex < 0 || targetIndex >= targetWords.length;
      }).slice(0, 40),
      textNodeCount: textNodes.length,
      sentenceRangeCount: message.sentenceWordRanges.length
    };
  }

  sentenceIndexForWord(message, wordIndex) {
    const ranges = message.sentenceWordRanges || [];
    return ranges.findIndex(range => wordIndex >= range.startWordIndex && wordIndex < range.endWordIndex);
  }

  setActiveSentence(message, sentenceIndex) {
    if (this.state.activeSentenceIndex === sentenceIndex) {
      return;
    }
    this.toggleSentenceClass(message, this.state.activeSentenceIndex, false);
    this.state.activeSentenceIndex = sentenceIndex;
    if (!this.updateSentenceHighlight(message, sentenceIndex)) {
      this.toggleSentenceClass(message, sentenceIndex, true);
    }
  }

  toggleSentenceClass(message, sentenceIndex, enabled) {
    const range = message.sentenceWordRanges && message.sentenceWordRanges[sentenceIndex];
    if (!range) {
      return;
    }
    for (let wordIndex = range.startWordIndex; wordIndex < range.endWordIndex; wordIndex += 1) {
      toggleWordSpanClass(message, wordIndex, "is-current-sentence", enabled);
    }
  }

  updateSentenceHighlight(message, sentenceIndex) {
    this.clearCssSentenceHighlight();
    const range = message.sentenceWordRanges && message.sentenceWordRanges[sentenceIndex];
    if (!range || !("Highlight" in window) || !window.CSS || !window.CSS.highlights) {
      return false;
    }
    try {
      const highlightRanges = [];
      let groupStart = firstWordSpan(message, range.startWordIndex);
      for (let i = range.startWordIndex; i < range.endWordIndex; i += 1) {
        const end = lastWordSpan(message, i);
        const next = firstWordSpan(message, i + 1);
        const last = i + 1 === range.endWordIndex;
        if (!groupStart || !end || (!last && !next)) return false;

        // Extend to the next word to include punctuation, but never paint
        // across separate readable bodies (e.g. a byline after a headline).
        const body = message.highlightRoots?.find(root => root.contains(end));
        const nextInBody = body && next && !body.contains(next) ? null : next;
        const boundary = nextInBody && this.highlightBoundaryBetween(message, end, nextInBody);
        if (last || boundary || !nextInBody) {
          highlightRanges.push(createSentenceHighlightRange(groupStart, end, boundary || nextInBody));
          groupStart = next;
        }
      }
      if (!highlightRanges.length) {
        return false;
      }
      window.CSS.highlights.set(this.sentenceHighlightName, new window.Highlight(...highlightRanges));
      return true;
    } catch (error) {
      this.clearCssSentenceHighlight();
      return false;
    }
  }

  highlightBoundaryBetween(message, leftNode, rightNode) {
    const selector = message.highlightBoundarySelector;
    if (!selector) {
      return null;
    }
    const range = document.createRange();
    range.setStartAfter(leftNode);
    range.setEndBefore(rightNode);
    const root = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    if (!root) {
      return null;
    }
    for (const element of root.querySelectorAll(selector)) {
      if (range.intersectsNode(element) && this.isHighlightBoundaryElement(element)) {
        return element;
      }
    }
    return null;
  }

  isHighlightBoundaryElement(element) {
    return element.matches("pre") || this.isSourceBoundaryElement(element);
  }

  isSourceBoundaryElement(element) {
    const plugin = this.state.currentMessage ? this.pluginForMessage(this.state.currentMessage) : this.activePlugin();
    const hooks = plugin.hooks || SitePlugins.unsupportedPlugin.hooks;
    return element.matches(hooks.skipSelector) || DomExtraction.isSourceBoundaryElement(element, hooks);
  }

  clearActiveSentence(message) {
    this.toggleSentenceClass(message, this.state.activeSentenceIndex, false);
    this.state.activeSentenceIndex = -1;
    this.clearCssSentenceHighlight();
  }

  clearCssSentenceHighlight() {
    if (window.CSS && window.CSS.highlights) {
      window.CSS.highlights.delete(this.sentenceHighlightName);
    }
  }
}

// Validate concrete identity and offsets, including DOM-only replacements.
function validSourceWords(root, text, sourceWords) {
  const words = ReaderCore.wordsFromText(text);
  if (!Array.isArray(sourceWords) || sourceWords.length !== words.length) return false;
  const ends = new Map();
  return sourceWords.every((spans, index) => {
    if (!spans.length || ReaderCore.normalizeWord(spans.map(span => span.text).join("")) !== ReaderCore.normalizeWord(words[index])) return false;
    return spans.every(span => {
      const { node, startOffset, endOffset } = span;
      if (!node || node.nodeType !== 3 || !root.contains(node) || startOffset < (ends.get(node) || 0) || endOffset <= startOffset || endOffset > node.nodeValue.length || node.nodeValue.slice(startOffset, endOffset) !== span.text) return false;
      ends.set(node, endOffset);
      return true;
    });
  });
}

// A new selection may start or end inside the temporary DOM for one Text
// node. Count UTF-16 units from its first fragment before removing any of it.
function originalOffset(inserted, container, offset) {
  if (!inserted[0].isConnected) return null;
  const prefix = document.createRange();
  prefix.setStartBefore(inserted[0]);
  prefix.setEndAfter(inserted.at(-1));
  if (prefix.comparePoint(container, offset) !== 0) return null;
  prefix.setEnd(container, offset);
  return prefix.toString().length;
}

// Restore only properties we still own. A site may edit styles during playback.
function applyTemporaryStyles(element, properties) {
  const { style } = element;
  const hadStyle = element.hasAttribute("style");
  const changes = Object.entries(properties).map(([name, value]) => {
    const previous = style.getPropertyValue(name);
    const priority = style.getPropertyPriority?.(name);
    style.setProperty(name, value);
    return { name, previous, priority, applied: style.getPropertyValue(name) };
  });
  return (target = element) => {
    const { style } = target;
    for (const { name, previous, priority, applied } of changes) {
      if (style.getPropertyValue(name) !== applied || style.getPropertyPriority?.(name)) continue;
      if (previous) style.setProperty(name, previous, priority);
      else style.removeProperty(name);
    }
    if (!hadStyle && !style.length) target.removeAttribute("style");
  };
}

// Copied wrappers have no undo callbacks. Preserve any edits inside them.
function unwrapCopiedWords(root) {
  for (const clone of root.querySelectorAll(".local-tts-word[data-local-tts-word-index]")) {
    clone.replaceWith(...clone.childNodes);
  }
}

function replaceTextWithHighlight(message, textNode, fragment) {
  const parent = textNode.parentNode;
  const original = textNode.nodeValue;
  const inserted = [...fragment.childNodes];
  message.unwrap.push(range => {
    const intact = inserted.every((node, index) => node.parentNode === parent && (!index || inserted[index - 1].nextSibling === node))
      && inserted.map(node => node.textContent).join("") === original;
    if (intact) {
      const start = range && originalOffset(inserted, range.startContainer, range.startOffset);
      const end = range && originalOffset(inserted, range.endContainer, range.endOffset);
      parent.insertBefore(textNode, inserted[0]);
      inserted.forEach(node => node.remove());
      if (start != null) range.setStart(textNode, start);
      if (end != null) range.setEnd(textNode, end);
    } else {
      // A site edit wins over our snapshot. Remove only our wrappers, keeping live text.
      for (const node of inserted) {
        if (node.parentNode && node.nodeType === 1 && node.classList.contains("local-tts-word")) node.replaceWith(...node.childNodes);
      }
    }
  });
  parent.replaceChild(fragment, textNode);
}

function addWordSpan(message, wordIndex, span) {
  const existing = message.wordSpans[wordIndex];
  if (!existing) {
    message.wordSpans[wordIndex] = span;
  } else if (Array.isArray(existing)) {
    existing.push(span);
  } else {
    message.wordSpans[wordIndex] = [existing, span];
  }
}

function wordSpansFor(message, wordIndex) {
  const value = message && message.wordSpans && message.wordSpans[wordIndex];
  if (!value) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

// Only join touching fragments on the same line. Physical edges also work for
// RTL text; separate lines and deliberately spaced elements keep their own caps.
function updateWordJoins(spans) {
  for (const span of spans) {
    span.classList.remove("local-tts-join-left", "local-tts-join-right");
  }
  if (spans.length < 2) return;
  const fragments = spans.flatMap(span => {
    const rects = typeof span.getClientRects === "function" ? [...span.getClientRects()] : [];
    return rects.length === 1 && rects[0].width > 0 ? [{ span, rect: rects[0] }] : [];
  }).sort((a, b) => Math.abs(a.rect.top - b.rect.top) > 0.5
    ? a.rect.top - b.rect.top : a.rect.left - b.rect.left);
  for (let index = 1; index < fragments.length; index += 1) {
    const left = fragments[index - 1];
    const right = fragments[index];
    if (Math.abs(left.rect.right - right.rect.left) > 0.5
      || Math.abs(left.rect.top - right.rect.top) > 0.5
      || Math.abs(left.rect.bottom - right.rect.bottom) > 0.5) continue;
    left.span.classList.add("local-tts-join-right");
    right.span.classList.add("local-tts-join-left");
  }
}

function firstWordSpan(message, wordIndex) {
  const spans = wordSpansFor(message, wordIndex);
  return spans[0] || null;
}

function lastWordSpan(message, wordIndex) {
  const spans = wordSpansFor(message, wordIndex);
  return spans[spans.length - 1] || null;
}

function firstMessageWordSpan(message) {
  for (const value of message.wordSpans || []) {
    if (Array.isArray(value) && value[0]) {
      return value[0];
    }
    if (value) {
      return value;
    }
  }
  return null;
}

function toggleWordSpanClass(message, wordIndex, className, enabled) {
  for (const span of wordSpansFor(message, wordIndex)) {
    span.classList.toggle(className, enabled);
  }
}

function wrapPreviousApostropheTextNode(message, textNodes, textNodeIndex, word, targetWord, targetIndex, wrappedTextNodes) {
  if (textNodeIndex <= 0 || wrappedTextNodes.has(textNodes[textNodeIndex - 1])) {
    return;
  }
  const textNode = textNodes[textNodeIndex - 1];
  if (!textNode || !textNode.parentNode || !isSplitApostropheSuffix(textNode.nodeValue, word, targetWord)) {
    return;
  }
  const span = document.createElement("span");
  span.className = "local-tts-word";
  span.textContent = textNode.nodeValue;
  span.dataset.localTtsWordIndex = String(targetIndex);
  const fragment = document.createDocumentFragment();
  fragment.append(span);
  replaceTextWithHighlight(message, textNode, fragment);
  wrappedTextNodes.add(textNode);
  addWordSpan(message, targetIndex, span);
}

function isSplitApostropheSuffix(leadingText, word, targetWord) {
  if (!/^[\u0027\u2019]+$/u.test(leadingText)) {
    return false;
  }
  if (!/[\u0027\u2019]/u.test(String(targetWord || ""))) {
    return false;
  }
  return /^(s|ll|re|ve|m|d)$/i.test(String(word || ""));
}

function customHighlightPalette(options = {}) {
  const defaults = globalThis.LocalTtsConfig && globalThis.LocalTtsConfig.DEFAULT_OPTIONS
    ? globalThis.LocalTtsConfig.DEFAULT_OPTIONS
    : {};
  const normalize = globalThis.LocalTtsConfig && globalThis.LocalTtsConfig.normalizeHighlightColor
    ? globalThis.LocalTtsConfig.normalizeHighlightColor
    : normalizeHexColor;
  const sentence = normalize(options.sentenceHighlightColor, defaults.sentenceHighlightColor || "#facc15");
  const word = normalize(options.wordHighlightColor, defaults.wordHighlightColor || "#ea580c");
  const wordInk = normalize(options.wordHighlightTextColor, defaults.wordHighlightTextColor || "#ffffff");
  return {
    sentenceBg: hexToRgba(sentence, 0.46),
    sentenceRing: `0 0 0 2px ${hexToRgba(sentence, 0.36)}`,
    wordBg: word,
    wordInk,
    wordFrame: hexToRgba(wordInk, 0.72),
    wordGlow: hexToRgba(word, 0.26),
    wordGlowSize: 3
  };
}

function normalizeHexColor(value, fallback) {
  const color = String(value || "").trim();
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : fallback;
}

function hexToRgba(value, alpha) {
  const color = normalizeHexColor(value, "#000000");
  const red = Number.parseInt(color.slice(1, 3), 16);
  const green = Number.parseInt(color.slice(3, 5), 16);
  const blue = Number.parseInt(color.slice(5, 7), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function createSentenceHighlightRange(startSpan, endSpan, endBeforeNode) {
  const sentenceRange = document.createRange();
  sentenceRange.setStartBefore(startSpan);
  if (endBeforeNode) {
    sentenceRange.setEndBefore(endBeforeNode);
  } else {
    sentenceRange.setEndAfter(endSpan);
  }
  return sentenceRange;
}

function closestBackgroundColor(element) {
  let current = element instanceof Element ? element : null;
  while (current && current !== document.documentElement) {
    const color = parseCssRgb(getComputedStyle(current).backgroundColor);
    if (color && color.alpha > 0.05) {
      return color;
    }
    current = current.parentElement;
  }
  const bodyColor = parseCssRgb(getComputedStyle(document.body).backgroundColor);
  return bodyColor && bodyColor.alpha > 0.05 ? bodyColor : null;
}

function parseCssRgb(value) {
  const match = String(value || "").trim().match(/^rgba?\((.*)\)$/i);
  if (!match) {
    return null;
  }
  const [channelsPart, slashAlpha] = match[1].split("/").map(part => part.trim());
  const channels = channelsPart.split(/[,\s]+/).filter(Boolean);
  if (channels.length < 3) {
    return null;
  }
  const red = parseCssChannel(channels[0]);
  const green = parseCssChannel(channels[1]);
  const blue = parseCssChannel(channels[2]);
  const alpha = slashAlpha ? parseCssAlpha(slashAlpha) : parseCssAlpha(channels[3]);
  if (![red, green, blue, alpha].every(Number.isFinite)) {
    return null;
  }
  return {
    red: clamp(red, 0, 255),
    green: clamp(green, 0, 255),
    blue: clamp(blue, 0, 255),
    alpha: clamp(alpha, 0, 1)
  };
}

function parseCssChannel(value) {
  const number = Number.parseFloat(value);
  return String(value || "").trim().endsWith("%") ? (number / 100) * 255 : number;
}

function parseCssAlpha(value) {
  if (value === undefined) {
    return 1;
  }
  const number = Number.parseFloat(value);
  return String(value || "").trim().endsWith("%") ? number / 100 : number;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function highlightPaletteForBackground(color) {
  const luminance = color ? relativeLuminance(color) : 1;
  if (luminance < 0.35) {
    return {
      sentenceBg: "rgba(251, 191, 36, 0.34)",
      sentenceRing: "0 0 0 2px rgba(251, 191, 36, 0.24)",
      wordBg: "rgba(251, 146, 60, 0.96)",
      wordInk: "#111827",
      wordFrame: "rgba(255, 255, 255, 0.38)",
      wordGlow: "rgba(251, 191, 36, 0.2)",
      wordGlowSize: 4
    };
  }
  if (luminance < 0.65) {
    return {
      sentenceBg: "rgba(254, 240, 138, 0.48)",
      sentenceRing: "0 0 0 2px rgba(254, 240, 138, 0.34)",
      wordBg: "rgba(249, 115, 22, 0.95)",
      wordInk: "#ffffff",
      wordFrame: "rgba(255, 255, 255, 0.5)",
      wordGlow: "rgba(249, 115, 22, 0.22)",
      wordGlowSize: 4
    };
  }
  return {
    sentenceBg: "rgba(250, 204, 21, 0.46)",
    sentenceRing: "0 0 0 2px rgba(250, 204, 21, 0.36)",
    wordBg: "rgba(234, 88, 12, 0.95)",
    wordInk: "#ffffff",
    wordFrame: "rgba(255, 255, 255, 0.72)",
    wordGlow: "rgba(234, 88, 12, 0.26)",
    wordGlowSize: 3
  };
}

function relativeLuminance(color) {
  const channel = value => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : Math.pow((normalized + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue);
}
