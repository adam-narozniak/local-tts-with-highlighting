const readerCore = globalThis.LocalTtsReaderCore;

if (!readerCore) {
  throw new Error("LocalTtsReaderCore must be loaded before PlaybackQueue.");
}

const DEFAULT_LOCALE = "en-US";

export default class PlaybackQueue {
  static empty() {
    return new PlaybackQueue();
  }

  static fromMessages(messages, context = {}) {
    if (typeof context.extractSegments !== "function") {
      throw new Error("Playback queue planning requires an extractSegments(message, codeBehavior) function.");
    }

    const codeBehavior = context.codeBehavior || "stop";
    const locale = context.locale || context.language || DEFAULT_LOCALE;
    const items = [];

    for (const message of messages || []) {
      const messageItems = [];
      const segments = context.extractSegments(message, codeBehavior) || [];
      const highlightParts = [];
      const messageSourceWords = [];
      let hasSourceWords = true;
      let messageWordIndex = 0;
      let messageCodeStopIndex = 0;

      for (const segment of segments) {
        if (segment.type === "code-stop") {
          const item = {
            type: "code-stop",
            message,
            element: segment.element,
            sourceText: segment.sourceText || "",
            messageWordIndex,
            codeStopIndex: messageCodeStopIndex
          };
          items.push(item);
          messageItems.push(item);
          messageCodeStopIndex += 1;
          continue;
        }

        const highlightText = segment.highlightText || segment.text;
        const highlightWords = segment.skipHighlight ? [] : readerCore.wordRangesFromText(highlightText);
        let speechWordIndexes = [];
        if (!segment.skipHighlight && Array.isArray(segment.speechWordOffsets)) {
          speechWordIndexes = segment.speechWordOffsets.map(offset => offset >= 0 ? messageWordIndex + offset : -1);
        } else if (!segment.skipHighlight) {
          speechWordIndexes = segment.text === highlightText
            ? highlightWords.map((_, index) => messageWordIndex + index)
            : readerCore.speechWordToMessageWordIndexes(segment.text, highlightText, messageWordIndex);
        }
        const chunks = readerCore.chunkText(segment.text, { locale, maxWords: context.maxChunkWords, maxChars: context.maxChunkChars });
        let localSpeechWordOffset = 0;
        let emittedSpeechChunk = false;

        for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
          const text = chunks[chunkIndex];
          const timingWords = readerCore.wordRangesFromText(text);
          const wordCount = timingWords.length;
          if (!wordCount) {
            continue;
          }

          const messageWordIndexes = speechWordIndexes.slice(localSpeechWordOffset, localSpeechWordOffset + wordCount);
          const bounds = speechItemMessageWordBounds(messageWordIndex, speechWordIndexes, localSpeechWordOffset, wordCount);
          const item = {
            type: "speech",
            message,
            text,
            timingWords,
            messageWordStartIndex: bounds.start,
            messageWordEndIndex: bounds.end,
            messageWordIndexes: messageWordIndexes.length ? messageWordIndexes : null,
            codeBehavior,
            skipHighlight: Boolean(segment.skipHighlight),
            pauseAfterMs: chunkIndex === chunks.length - 1 ? segment.pauseAfterMs || 0 : segment.chunkPauseAfterMs || 0,
            messageHighlightText: ""
          };
          items.push(item);
          messageItems.push(item);
          emittedSpeechChunk = true;
          localSpeechWordOffset += wordCount;
        }

        if (!segment.skipHighlight && emittedSpeechChunk) {
          highlightParts.push(highlightText);
          if (Array.isArray(segment.sourceWords) && segment.sourceWords.length === highlightWords.length) {
            // A whole chapter can be one segment. Avoid the argument limit.
            for (const word of segment.sourceWords) messageSourceWords.push(word);
          } else if (message.pageRegion) {
            // An unmappable transformation must not disable every other
            // paragraph's original seek targets or trigger a page-wide search.
            for (const word of highlightWords) messageSourceWords.push([]);
          } else {
            hasSourceWords = false;
          }
          messageWordIndex += highlightWords.length;
        }
      }

      const messageHighlightText = highlightParts.join("\n").trim();
      for (const item of messageItems) {
        item.messageHighlightText = messageHighlightText;
        item.messageSourceWords = hasSourceWords ? messageSourceWords : null;
        item.messageWordCount = messageWordIndex;
      }
    }

    return new PlaybackQueue(items);
  }

  constructor(items = []) {
    this.items = items;
  }

  highlightTextFor(item) {
    return item && item.messageHighlightText ? item.messageHighlightText : item && item.text ? item.text : "";
  }

  // The currently playing chunk owns its snapshot. Call at playback boundaries,
  // including after async synthesis, to replace only the not-yet-played suffix.
  // If already-consumed speech changed, no unambiguous cursor remains.
  reconcilePendingMessage(queueIndex, rebuiltQueue, startWordIndex = 0) {
    const anchor = this.items[queueIndex] || this.items[queueIndex - 1];
    if (!anchor) return { status: "unchanged", startWordIndex };
    const messageId = anchor.message.id;
    const consumedItems = this.items.slice(0, queueIndex).filter(item => item.message.id === messageId);
    const consumed = consumedItems.flatMap(playbackTokens);
    const precedingTokenCount = consumed.length;
    if (startWordIndex > 0 && this.items[queueIndex]?.type === "speech") {
      consumed.push(...playbackTokens(this.items[queueIndex]).slice(0, startWordIndex));
    }
    const rebuilt = playbackQueueItems(rebuiltQueue);
    const tokens = rebuilt.flatMap(playbackTokens);
    if (consumed.length > tokens.length || consumed.some((token, index) => token !== tokens[index])) {
      return { status: "conflict", startWordIndex };
    }
    let remainingConsumed = precedingTokenCount;
    const pending = [];
    for (const item of rebuilt) {
      const count = playbackTokens(item).length;
      if (remainingConsumed >= count) { remainingConsumed -= count; continue; }
      pending.push(remainingConsumed ? trimSpeechItemAtLocalWord(item, remainingConsumed) : item);
      remainingConsumed = 0;
    }
    // Keep the full pending chunk seekable, even when playback starts midway.
    let resumeIndex = queueIndex;
    let resumeWord = startWordIndex;
    for (const item of pending) {
      const count = playbackTokens(item).length;
      if (resumeWord < count || !resumeWord) break;
      resumeWord -= count;
      resumeIndex += 1;
    }
    const position = { queueIndex: resumeIndex, startWordIndex: resumeWord };
    let end = queueIndex;
    while (end < this.items.length && this.items[end].message.id === messageId) end += 1;
    const previous = this.items.slice(queueIndex, end);
    if (previous.length === pending.length && previous.every((item, i) => samePlaybackItem(item, pending[i]))) {
      previous.forEach((item, i) => {
        Object.assign(item, pending[i]);
        delete item.originalMessageHighlightText;
        delete item.originalMessageWordIndexes;
      });
      return { status: "unchanged", ...position };
    }
    this.items.splice(queueIndex, end - queueIndex, ...pending);
    return { status: "changed", ...position };
  }

  extendFromRebuiltMessage(messageId, fallbackConsumedWordCount, rebuiltQueue) {
    const rebuiltItems = playbackQueueItems(rebuiltQueue);
    const consumedCodeStops = consumedCodeStopMarkers(this.items, messageId);
    const consumedWordCount = adjustedConsumedWordCount(this.items, messageId, fallbackConsumedWordCount, rebuiltItems);
    if (consumedWordCount < fallbackConsumedWordCount) {
      return {
        consumedWordCount,
        addedItemCount: 0,
        items: []
      };
    }
    const newItems = rebuiltItems
      .map(item => unreadQueueItem(item, consumedWordCount, consumedCodeStops))
      .filter(Boolean);

    this.items.push(...newItems);
    return {
      consumedWordCount,
      addedItemCount: newItems.length,
      items: newItems
    };
  }

  consumedPrefixMatches(messageId, consumedWordCount, rebuiltQueue) {
    return adjustedConsumedWordCount(this.items, messageId, consumedWordCount, playbackQueueItems(rebuiltQueue)) === consumedWordCount;
  }

  itemForMessageWord(message, wordIndex) {
    let target = null;
    for (let index = 0; index < this.items.length; index += 1) {
      const item = this.items[index];
      if (item.type !== "speech" || item.message.id !== message.id) {
        continue;
      }
      const localWordIndex = localWordIndexForMessageWord(item, wordIndex);
      if (localWordIndex >= 0) {
        target = { item, queueIndex: index, localWordIndex };
      }
    }
    return target;
  }

  messageWordIndexForLocalWord(item, localWordIndex) {
    return messageWordIndexForLocalWord(item, localWordIndex);
  }
}

function playbackTokens(item) {
  if (item.type === "code-stop") return [`code:${item.sourceText || ""}`];
  if (item.type !== "speech") return [];
  return item.timingWords.map((word, index, words) => {
    const start = index ? word.start : 0;
    const end = words[index + 1] ? words[index + 1].start : item.text.length;
    return `speech:${item.text.slice(start, end).replace(/\s+/g, " ").trim()}`;
  });
}

function samePlaybackItem(a, b) {
  return a.type === b.type && a.text === b.text && a.sourceText === b.sourceText
    && a.pauseAfterMs === b.pauseAfterMs && a.codeBehavior === b.codeBehavior
    && a.skipHighlight === b.skipHighlight
    && JSON.stringify(a.messageWordIndexes) === JSON.stringify(b.messageWordIndexes);
}

function trimSpeechItemAtLocalWord(item, localWordIndex) {
  const text = item.text.slice(item.timingWords[localWordIndex].start).trim();
  const messageWordIndexes = item.messageWordIndexes?.slice(localWordIndex) || null;
  const mapped = (messageWordIndexes || []).filter(index => index >= 0);
  return { ...item, text, timingWords: readerCore.wordRangesFromText(text), messageWordIndexes,
    messageWordStartIndex: mapped.length ? Math.min(...mapped) : item.messageWordStartIndex,
    messageWordEndIndex: mapped.length ? Math.max(...mapped) + 1 : item.messageWordEndIndex };
}

function playbackQueueItems(queue) {
  return queue instanceof PlaybackQueue ? queue.items : queue || [];
}

function speechItemMessageWordBounds(messageWordIndex, speechWordIndexes, localSpeechWordOffset, wordCount) {
  const indexes = speechWordIndexes.slice(localSpeechWordOffset, localSpeechWordOffset + wordCount);
  const mappedIndexes = indexes.filter(index => index >= 0);
  if (mappedIndexes.length) {
    return { start: Math.min(...mappedIndexes), end: Math.max(...mappedIndexes) + 1 };
  }

  const nextMappedIndex = speechWordIndexes.slice(localSpeechWordOffset + wordCount).find(index => index >= 0);
  if (nextMappedIndex >= 0) {
    return { start: nextMappedIndex, end: nextMappedIndex + 1 };
  }

  for (let index = localSpeechWordOffset - 1; index >= 0; index -= 1) {
    const previousMappedIndex = speechWordIndexes[index];
    if (previousMappedIndex >= 0) {
      return { start: previousMappedIndex, end: previousMappedIndex + 1 };
    }
  }

  return { start: messageWordIndex, end: messageWordIndex };
}

function consumedCodeStopMarkers(items, messageId) {
  const codeStops = (items || []).filter(item => item.type === "code-stop" && item.message.id === messageId);
  return {
    elements: new Set(codeStops.filter(item => item.element).map(item => item.element)),
    keys: new Set(codeStops.map(codeStopKey))
  };
}

function codeStopKey(item) {
  return `${item.messageWordIndex}:${item.codeStopIndex}`;
}

function adjustedConsumedWordCount(items, messageId, fallbackWordCount, rebuiltItems) {
  if (fallbackWordCount <= 0) {
    return 0;
  }
  const queuedWords = consumedQueueWords(items, messageId, fallbackWordCount);
  const liveWords = consumedRebuiltWords(rebuiltItems, fallbackWordCount);
  const compareLength = Math.min(fallbackWordCount, queuedWords.length, liveWords.length);
  for (let index = 0; index < compareLength; index += 1) {
    if (queuedWords[index] !== liveWords[index]) {
      return index;
    }
  }
  return compareLength < fallbackWordCount ? compareLength : fallbackWordCount;
}

function consumedQueueWords(items, messageId, wordLimit) {
  const words = [];
  for (const item of items || []) {
    if (item.type !== "speech" || item.message.id !== messageId || item.messageWordStartIndex >= wordLimit) {
      continue;
    }
    writeNormalizedItemWords(words, item, wordLimit);
  }
  return words;
}

function consumedRebuiltWords(items, wordLimit) {
  const words = [];
  for (const item of items || []) {
    if (item.type !== "speech" || item.messageWordStartIndex >= wordLimit) {
      continue;
    }
    writeNormalizedItemWords(words, item, wordLimit);
  }
  return words;
}

function writeNormalizedItemWords(words, item, wordLimit) {
  if (Array.isArray(item.messageWordIndexes)) {
    for (let localWordIndex = 0; localWordIndex < item.messageWordIndexes.length; localWordIndex += 1) {
      const messageWordIndex = item.messageWordIndexes[localWordIndex];
      const word = item.timingWords && item.timingWords[localWordIndex];
      if (messageWordIndex >= 0 && messageWordIndex < wordLimit && word) {
        words[messageWordIndex] = readerCore.normalizeWord(word.text);
      }
    }
    return;
  }

  const count = Math.min(item.messageWordEndIndex, wordLimit) - item.messageWordStartIndex;
  for (let index = 0; index < count; index += 1) {
    const word = item.timingWords && item.timingWords[index];
    if (word) {
      words[item.messageWordStartIndex + index] = readerCore.normalizeWord(word.text);
    }
  }
}

function unreadQueueItem(item, consumedWordCount, consumedCodeStops) {
  if (item.type === "code-stop") {
    if (item.messageWordIndex < consumedWordCount) {
      return null;
    }
    return item.messageWordIndex === consumedWordCount
      && (consumedCodeStops.elements.has(item.element) || consumedCodeStops.keys.has(codeStopKey(item)))
      ? null
      : item;
  }
  if (item.type !== "speech" || item.messageWordEndIndex <= consumedWordCount) {
    return null;
  }
  if (item.messageWordStartIndex >= consumedWordCount) {
    return item;
  }
  return trimSpeechItemStart(item, consumedWordCount);
}

function trimSpeechItemStart(item, messageWordStartIndex) {
  const localWordIndex = localWordIndexForMessageWord(item, messageWordStartIndex);
  if (localWordIndex < 0) {
    return null;
  }

  const firstUnreadWord = item.timingWords && item.timingWords[localWordIndex];
  if (!firstUnreadWord) {
    return null;
  }

  const text = item.text.slice(firstUnreadWord.start).trim();
  const timingWords = readerCore.wordRangesFromText(text);
  if (!timingWords.length) {
    return null;
  }

  const messageWordIndexes = Array.isArray(item.messageWordIndexes) ? item.messageWordIndexes.slice(localWordIndex) : null;
  const mappedMessageWordIndexes = messageWordIndexes ? messageWordIndexes.filter(index => index >= 0) : [];
  return {
    ...item,
    text,
    timingWords,
    messageWordStartIndex: mappedMessageWordIndexes.length ? Math.min(...mappedMessageWordIndexes) : messageWordStartIndex,
    messageWordEndIndex: mappedMessageWordIndexes.length ? Math.max(...mappedMessageWordIndexes) + 1 : messageWordStartIndex + timingWords.length,
    messageWordIndexes
  };
}

function messageWordIndexForLocalWord(item, localWordIndex) {
  if (!item || localWordIndex < 0) {
    return -1;
  }
  if (Array.isArray(item.messageWordIndexes)) {
    const exact = item.messageWordIndexes[localWordIndex];
    if (exact >= 0) {
      return exact;
    }
    return -1;
  }
  return item.messageWordStartIndex + localWordIndex;
}

function localWordIndexForMessageWord(item, messageWordIndex) {
  if (!item || !Number.isInteger(messageWordIndex)) {
    return -1;
  }
  if (Array.isArray(item.messageWordIndexes)) {
    return item.messageWordIndexes.findIndex(index => index === messageWordIndex);
  }
  return messageWordIndex >= item.messageWordStartIndex && messageWordIndex < item.messageWordEndIndex
    ? messageWordIndex - item.messageWordStartIndex
    : -1;
}
