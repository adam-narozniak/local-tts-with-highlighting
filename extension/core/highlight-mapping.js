(function initHighlightMapping(root, factory) {
  const tokenization = root.LocalTtsTokenization || (typeof require === "function" ? require("./tokenization") : null);
  const segmentation = root.LocalTtsSegmentation || (typeof require === "function" ? require("./segmentation") : null);
  const api = factory(tokenization, segmentation);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsHighlightMapping = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (tokenization, segmentation) => {
  if (!tokenization || !segmentation) {
    throw new Error("LocalTtsTokenization and LocalTtsSegmentation must be loaded before LocalTtsHighlightMapping.");
  }

  function speechWordToMessageWordIndexes(speechText, highlightText, messageWordStartIndex) {
    const speechWords = tokenization.wordRangesFromText(speechText);
    const highlightWords = tokenization.wordRangesFromText(highlightText);
    const indexes = Array.from({ length: speechWords.length }, () => -1);
    let speechIndex = 0;
    let highlightIndex = 0;
    while (speechIndex < speechWords.length && highlightIndex < highlightWords.length) {
      const highlightWord = highlightWords[highlightIndex].text;
      const variants = tokenization.normalizedWordVariants(highlightWord);
      const match = variants.length > 1
        ? tokenization.findNormalizedWordSequence(speechWords, speechIndex, variants)
        : exactSpeechWordMatch(speechWords, speechIndex, variants[0]);
      if (!match) {
        speechIndex += 1;
        continue;
      }
      for (let index = match.startIndex; index <= match.endIndex; index += 1) {
        indexes[index] = messageWordStartIndex + highlightIndex;
      }
      speechIndex = match.endIndex + 1;
      highlightIndex += 1;
    }
    return indexes;
  }

  function exactSpeechWordMatch(speechWords, speechIndex, expected) {
    if (!expected) {
      return null;
    }
    for (let index = speechIndex; index < speechWords.length; index += 1) {
      if (tokenization.normalizeWord(speechWords[index].text) === expected) {
        return { startIndex: index, endIndex: index };
      }
    }
    return null;
  }

  function sentenceWordRangesFromText(text, totalWordCount, options = {}) {
    const ranges = [];
    let wordCursor = 0;
    for (const sentence of segmentation.segmentSentenceTexts(text, options.locale)) {
      const wordCount = tokenization.wordsFromText(sentence).length;
      if (!wordCount) {
        continue;
      }
      const startWordIndex = wordCursor;
      const endWordIndex = Math.min(totalWordCount, wordCursor + wordCount);
      if (startWordIndex < endWordIndex) {
        ranges.push({ startWordIndex, endWordIndex });
      }
      wordCursor += wordCount;
      if (wordCursor >= totalWordCount) {
        break;
      }
    }

    if (totalWordCount && wordCursor < totalWordCount) {
      if (ranges.length) {
        ranges[ranges.length - 1].endWordIndex = totalWordCount;
      } else {
        ranges.push({ startWordIndex: 0, endWordIndex: totalWordCount });
      }
    }
    return ranges;
  }

  function mapWordSequenceIndexes(sourceWords, targetWords, options = {}) {
    const source = normalizedWords(sourceWords);
    const target = normalizedWords(targetWords);
    const indexes = Array.from({ length: source.length }, () => -1);
    if (!source.length || !target.length) {
      return indexes;
    }

    const maxCells = Number.isFinite(options.maxCells) ? Math.max(0, options.maxCells) : 4000000;
    if (source.length * target.length > maxCells) {
      return mapSplitSourceSequences(sourceWords, targetWords, resyncingWordSequenceIndexes(source, target));
    }

    const columns = target.length + 1;
    const CellArray = Math.min(source.length, target.length) > 65535 ? Uint32Array : Uint16Array;
    const lengths = new CellArray((source.length + 1) * columns);
    for (let sourceIndex = source.length - 1; sourceIndex >= 0; sourceIndex -= 1) {
      for (let targetIndex = target.length - 1; targetIndex >= 0; targetIndex -= 1) {
        const cell = sourceIndex * columns + targetIndex;
        if (source[sourceIndex] && source[sourceIndex] === target[targetIndex]) {
          lengths[cell] = lengths[(sourceIndex + 1) * columns + targetIndex + 1] + 1;
        } else {
          const skipSource = lengths[(sourceIndex + 1) * columns + targetIndex];
          const skipTarget = lengths[cell + 1];
          lengths[cell] = skipSource >= skipTarget ? skipSource : skipTarget;
        }
      }
    }

    let sourceIndex = 0;
    let targetIndex = 0;
    while (sourceIndex < source.length && targetIndex < target.length) {
      const cell = sourceIndex * columns + targetIndex;
      if (
        source[sourceIndex]
        && source[sourceIndex] === target[targetIndex]
        && lengths[cell] === lengths[(sourceIndex + 1) * columns + targetIndex + 1] + 1
      ) {
        indexes[sourceIndex] = targetIndex;
        sourceIndex += 1;
        targetIndex += 1;
      } else if (lengths[(sourceIndex + 1) * columns + targetIndex] >= lengths[cell + 1]) {
        sourceIndex += 1;
      } else {
        targetIndex += 1;
      }
    }
    return mapSplitSourceSequences(sourceWords, targetWords, indexes);
  }

  function mapSplitSourceSequences(sourceWords, targetWords, indexes) {
    const mapped = indexes.slice();
    let sourceIndex = 0;
    let targetFloor = 0;
    while (sourceIndex < mapped.length) {
      if (mapped[sourceIndex] >= 0) {
        targetFloor = mapped[sourceIndex] + 1;
        sourceIndex += 1;
        continue;
      }

      const gapStart = sourceIndex;
      while (sourceIndex < mapped.length && mapped[sourceIndex] < 0) {
        sourceIndex += 1;
      }
      const targetCeiling = sourceIndex < mapped.length && mapped[sourceIndex] >= 0
        ? mapped[sourceIndex]
        : targetWords.length;
      fillSplitSourceGap(mapped, sourceWords, targetWords, gapStart, sourceIndex, targetFloor, targetCeiling);
    }
    return mapped;
  }

  function fillSplitSourceGap(mapped, sourceWords, targetWords, sourceStart, sourceEnd, targetStart, targetEnd) {
    let sourceCursor = sourceStart;
    for (let targetIndex = targetStart; targetIndex < targetEnd && sourceCursor < sourceEnd; targetIndex += 1) {
      const variants = tokenization.normalizedWordVariants(wordText(targetWords[targetIndex]));
      if (!variants.length) {
        continue;
      }
      const match = tokenization.findNormalizedWordSequence(sourceWords, sourceCursor, variants, {
        maxStartOffset: sourceEnd - sourceCursor,
        maxWords: Math.min(6, sourceEnd - sourceCursor)
      });
      if (!match || match.endIndex >= sourceEnd) {
        continue;
      }
      for (let index = match.startIndex; index <= match.endIndex; index += 1) {
        if (mapped[index] < 0) {
          mapped[index] = targetIndex;
        }
      }
      sourceCursor = match.endIndex + 1;
    }
  }

  function resyncingWordSequenceIndexes(source, target) {
    const indexes = Array.from({ length: source.length }, () => -1);
    let targetIndex = 0;
    for (let sourceIndex = 0; sourceIndex < source.length && targetIndex < target.length; sourceIndex += 1) {
      if (source[sourceIndex] === target[targetIndex]) {
        indexes[sourceIndex] = targetIndex;
        targetIndex += 1;
        continue;
      }
      const resyncedTargetIndex = findResyncedTargetIndex(source, sourceIndex, target, targetIndex);
      if (resyncedTargetIndex >= 0) {
        indexes[sourceIndex] = resyncedTargetIndex;
        targetIndex = resyncedTargetIndex + 1;
      }
    }
    return indexes;
  }

  function findResyncedTargetIndex(source, sourceIndex, target, targetIndex) {
    const word = source[sourceIndex];
    const end = Math.min(target.length, targetIndex + 49);
    for (let candidateIndex = targetIndex + 1; candidateIndex < end; candidateIndex += 1) {
      if (target[candidateIndex] === word && confirmsResync(source, sourceIndex, target, candidateIndex)) {
        return candidateIndex;
      }
    }
    return -1;
  }

  function confirmsResync(source, sourceIndex, target, targetIndex) {
    const sourceRemaining = source.length - sourceIndex - 1;
    const targetRemaining = target.length - targetIndex - 1;
    if (!sourceRemaining && !targetRemaining) {
      return true;
    }
    if (!sourceRemaining) {
      return true;
    }
    if (!targetRemaining) {
      return false;
    }

    const confirmationWords = 2;
    const requiredMatches = Math.min(confirmationWords, sourceRemaining, targetRemaining);
    for (let offset = 1; offset <= requiredMatches; offset += 1) {
      if (source[sourceIndex + offset] !== target[targetIndex + offset]) {
        return false;
      }
    }
    return targetRemaining >= confirmationWords || sourceRemaining <= targetRemaining;
  }

  function normalizedWords(words) {
    return (words || []).map(word => tokenization.normalizeWord(wordText(word)));
  }

  function wordText(word) {
    return typeof word === "string" ? word : word && (word.text || word.word) || "";
  }

  return {
    speechWordToMessageWordIndexes,
    sentenceWordRangesFromText,
    mapWordSequenceIndexes
  };
});
