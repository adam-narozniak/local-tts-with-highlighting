(function initTiming(root, factory) {
  const tokenization = root.LocalTtsTokenization || (typeof require === "function" ? require("./tokenization") : null);
  const api = factory(tokenization);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsTiming = api;
})(typeof globalThis !== "undefined" ? globalThis : this, tokenization => {
  if (!tokenization) {
    throw new Error("LocalTtsTokenization must be loaded before LocalTtsTiming.");
  }

  function normalizeAlignedTimings(wordTimings, durationSeconds = 0) {
    if (!Array.isArray(wordTimings) || !wordTimings.length) {
      return [];
    }
    const raw = wordTimings
      .map(timing => ({
        word: timing.word,
        start: Number(timing.start),
        end: Number(timing.end),
        highlightStart: timing.highlightStart == null ? NaN : Number(timing.highlightStart)
      }))
      .filter(timing => timing.word && Number.isFinite(timing.start) && Number.isFinite(timing.end));
    if (!raw.length) {
      return [];
    }

    const duration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
    const maxEnd = Math.max(...raw.map(timing => Math.max(timing.start, timing.end)));
    const scale = duration && maxEnd > duration * 3 && maxEnd > 20 ? 0.001 : 1;
    return raw.map(timing => {
      const start = clamp(Math.min(timing.start, timing.end) * scale, 0, duration || Infinity);
      const end = clamp(Math.max(timing.start, timing.end) * scale, 0, duration || Infinity);
      const result = { word: timing.word, start, end };
      if (Number.isFinite(timing.highlightStart)) {
        result.highlightStart = clamp(timing.highlightStart * scale, 0, duration || Infinity);
      }
      return result;
    }).filter(timing => timing.end >= timing.start);
  }

  function timelineFromAlignedWords(item, wordTimings, durationSeconds = 0, options = {}) {
    const available = normalizeAlignedTimings(wordTimings, durationSeconds)
      .map(timing => ({
        word: tokenization.normalizeWord(timing.word),
        rawWord: timing.word,
        start: timing.start,
        end: timing.end,
        ...(Number.isFinite(timing.highlightStart) ? { highlightStart: timing.highlightStart } : {})
      }))
      .filter(timing => timing.word && Number.isFinite(timing.start) && Number.isFinite(timing.end));

    if (!available.length) {
      return [];
    }

    const timeline = [];
    const words = item.timingWords || [];
    const wordIndexOffset = Number.isInteger(options.wordIndexOffset) ? options.wordIndexOffset : 0;
    let timingIndex = 0;
    let wordIndex = 0;
    while (wordIndex < words.length) {
      const expectedVariants = tokenization.normalizedWordVariants(words[wordIndex].text);
      if (!expectedVariants.length) {
        wordIndex += 1;
        continue;
      }

      const match = findAlignedTimingMatch(available, timingIndex, expectedVariants);
      if (match) {
        const timing = available[match.startIndex];
        const endTiming = available[match.endIndex];
        const entry = {
          wordIndex: wordIndex + wordIndexOffset,
          start: timing.start,
          end: Math.max(timing.start, endTiming.end)
        };
        if (Number.isFinite(timing.highlightStart)) {
          entry.highlightStart = timing.highlightStart;
        }
        timeline.push(entry);
        timingIndex = match.endIndex + 1;
        wordIndex += 1;
        continue;
      }

      const sequenceMatch = findSlashSeparatedExpectedSequenceMatch(item, available, timingIndex, wordIndex);
      if (sequenceMatch) {
        timeline.push(...splitAlignedTimingAcrossWords(
          item,
          sequenceMatch.startWordIndex,
          sequenceMatch.endWordIndex,
          sequenceMatch.startTiming,
          sequenceMatch.endTiming,
          wordIndexOffset
        ));
        timingIndex = sequenceMatch.endTimingIndex + 1;
        wordIndex = sequenceMatch.endWordIndex + 1;
        continue;
      }

      wordIndex += 1;
    }

    return timeline;
  }

  function findAlignedTimingMatch(available, timingIndex, expected) {
    const expectedVariants = Array.isArray(expected) ? expected : [expected];
    return tokenization.findNormalizedWordSequence(available, timingIndex, expectedVariants);
  }

  function findSlashSeparatedExpectedSequenceMatch(item, available, timingIndex, wordIndex) {
    const words = item.timingWords || [];
    const maxWordCount = 4;
    const maxTimingCount = 4;
    let expectedCombined = "";
    for (let endWordIndex = wordIndex; endWordIndex < Math.min(words.length, wordIndex + maxWordCount); endWordIndex += 1) {
      expectedCombined += tokenization.normalizeWord(words[endWordIndex].text);
      if (endWordIndex === wordIndex || !slashSeparatedExpectedWords(item, words, wordIndex, endWordIndex)) {
        continue;
      }

      for (let startTimingIndex = timingIndex; startTimingIndex < Math.min(available.length, timingIndex + maxTimingCount); startTimingIndex += 1) {
        let timingCombined = "";
        for (let endTimingIndex = startTimingIndex; endTimingIndex < Math.min(available.length, startTimingIndex + maxTimingCount); endTimingIndex += 1) {
          timingCombined += available[endTimingIndex].word;
          if (timingCombined === expectedCombined && slashSeparatedTimingWords(available, startTimingIndex, endTimingIndex)) {
            return {
              startWordIndex: wordIndex,
              endWordIndex,
              startTimingIndex,
              endTimingIndex,
              startTiming: available[startTimingIndex],
              endTiming: available[endTimingIndex]
            };
          }
          if (!expectedCombined.startsWith(timingCombined)) {
            break;
          }
        }
      }
    }
    return null;
  }

  function slashSeparatedExpectedWords(item, words, startWordIndex, endWordIndex) {
    const text = String(item && item.text || "");
    for (let index = startWordIndex; index < endWordIndex; index += 1) {
      const left = words[index];
      const right = words[index + 1];
      if (!left || !right || !text.slice(left.end, right.start).includes("/")) {
        return false;
      }
    }
    return true;
  }

  function slashSeparatedTimingWords(available, startTimingIndex, endTimingIndex) {
    if (startTimingIndex === endTimingIndex) {
      return String(available[startTimingIndex].rawWord || "").includes("/");
    }
    return true;
  }

  function splitAlignedTimingAcrossWords(item, startWordIndex, endWordIndex, startTiming, endTiming, wordIndexOffset) {
    const start = startTiming.start;
    const end = Math.max(start, endTiming.end);
    const duration = Math.max(0, end - start);
    const weights = [];
    let totalWeight = 0;
    for (let wordIndex = startWordIndex; wordIndex <= endWordIndex; wordIndex += 1) {
      const weight = wordTimingWeight(item, wordIndex);
      weights.push(weight);
      totalWeight += weight;
    }

    let cursor = start;
    return weights.map((weight, offset) => {
      const wordStart = cursor;
      cursor += totalWeight ? (weight / totalWeight) * duration : 0;
      return {
        wordIndex: startWordIndex + offset + wordIndexOffset,
        start: wordStart,
        end: offset === weights.length - 1 ? end : cursor
      };
    });
  }

  function firstTimedWordIndex(timeline, minWordIndex = 0) {
    const floor = Number.isInteger(minWordIndex) ? minWordIndex : 0;
    if (!Array.isArray(timeline) || !timeline.length) {
      return floor;
    }
    if (timeline[0] && timeline[0].wordIndex > floor) {
      return floor;
    }
    const first = timeline.find(item => item.wordIndex >= floor);
    return first ? first.wordIndex : floor;
  }

  function followingTextForWord(item, wordIndex) {
    const words = item.timingWords || [];
    const word = words[wordIndex];
    if (!word) {
      return "";
    }
    const nextWord = words[wordIndex + 1];
    const end = nextWord ? nextWord.start : item.text.length;
    return item.text.slice(word.end, end);
  }

  function wordTimingWeight(item, wordIndex) {
    const word = item.timingWords && item.timingWords[wordIndex];
    const text = word ? word.text : "";
    const letterCount = [...text].length;
    let weight = Math.max(0.7, Math.pow(letterCount, 0.86));
    const after = followingTextForWord(item, wordIndex);

    if (/[.!?]/.test(after)) {
      weight += 1.8;
    } else if (/[,;:]/.test(after)) {
      weight += 0.85;
    }

    if (/\n{2,}/.test(after)) {
      weight += 1.2;
    } else if (/\n/.test(after)) {
      weight += 0.55;
    }

    return weight;
  }

  function buildEstimatedTimeline(item, durationSeconds, speechStartSeconds = 0, speechEndSeconds = durationSeconds, options = {}) {
    const words = item.timingWords || [];
    const duration = Number.isFinite(durationSeconds) ? Math.max(0, durationSeconds) : 0;
    const speechStart = Number.isFinite(speechStartSeconds) ? Math.max(0, Math.min(duration, speechStartSeconds)) : 0;
    const speechEnd = Number.isFinite(speechEndSeconds) ? Math.max(speechStart, Math.min(duration, speechEndSeconds)) : duration;
    const speechDuration = Math.max(0, speechEnd - speechStart);
    const totalWeight = words.reduce((sum, word, wordIndex) => sum + wordTimingWeight(item, wordIndex), 0);
    const wordIndexOffset = Number.isInteger(options.wordIndexOffset) ? options.wordIndexOffset : 0;
    if (!words.length || !speechDuration || !totalWeight) {
      return [];
    }
    let cursor = speechStart;
    return words.map((word, wordIndex) => {
      const start = cursor;
      cursor += (wordTimingWeight(item, wordIndex) / totalWeight) * speechDuration;
      return { wordIndex: wordIndex + wordIndexOffset, start, end: cursor };
    });
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  return {
    normalizeAlignedTimings,
    timelineFromAlignedWords,
    findAlignedTimingMatch,
    firstTimedWordIndex,
    followingTextForWord,
    wordTimingWeight,
    buildEstimatedTimeline
  };
});
