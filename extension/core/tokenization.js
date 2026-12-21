(function initTokenization(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsTokenization = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const WORD_PATTERN_SOURCE = String.raw`[\p{L}\p{N}]*\p{N}(?:[.,]\p{N}+)+(?:['\u2019\u2010-\u2013&+-][\p{L}\p{N}]+)*|(?<!\S)\.{1,2}(?!\S)|(?<=["'\u2018\u201c])\.{1,2}(?=["'\u2019\u201d])|[\p{L}\p{N}]+(?:['\u2019\u2010-\u2013&+-][\p{L}\p{N}]+)*`;
  const BASE_CONTRACTION_SUFFIXES = new Set(["ll", "re", "ve", "m", "d", "s"]);
  const NEGATIVE_CONTRACTION_EXPANSIONS = new Map([
    ["ain", ["amnot", "arenot", "isnot", "hasnot", "havenot"]],
    ["can", ["cannot"]],
    ["shan", ["shallnot"]],
    ["won", ["willnot"]]
  ]);

  function createWordPattern() {
    return new RegExp(WORD_PATTERN_SOURCE, "gu");
  }

  function wordRangesFromText(text) {
    return [...String(text || "").matchAll(createWordPattern())].map(match => ({
      text: match[0],
      start: match.index,
      end: match.index + match[0].length
    }));
  }

  function wordsFromText(text) {
    return wordRangesFromText(text).map(word => word.text);
  }

  function normalizeWord(value) {
    const dotWord = normalizeFilesystemDotWord(value);
    if (dotWord) {
      return dotWord;
    }
    return String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "");
  }

  function normalizedWordVariants(value) {
    const dotWord = normalizeFilesystemDotWord(value);
    if (dotWord === "dot") {
      return ["dot", "period"];
    }
    if (dotWord === "dotdot") {
      return ["dotdot", "periodperiod"];
    }

    const normalized = normalizeWord(value);
    const variants = new Set(normalized ? [normalized] : []);
    const text = String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    const plusVariant = spokenPlusVariant(text);
    if (plusVariant) {
      variants.add(plusVariant);
    }
    if (!/[\u0027\u2019]/u.test(text)) {
      return [...variants];
    }

    const parts = text.match(/[\p{L}\p{N}]+/gu) || [];
    if (parts.length < 2) {
      return [...variants];
    }
    const base = normalizeWord(parts[0]);
    const suffix = normalizeWord(parts.slice(1).join(""));
    if (!base || !suffix) {
      return [...variants];
    }
    if (BASE_CONTRACTION_SUFFIXES.has(suffix)) {
      variants.add(base);
    }

    if (suffix === "ll") {
      variants.add(`${base}will`);
    } else if (suffix === "re") {
      variants.add(`${base}are`);
    } else if (suffix === "ve") {
      variants.add(`${base}have`);
    } else if (suffix === "m") {
      variants.add(`${base}am`);
    } else if (suffix === "d") {
      variants.add(`${base}had`);
      variants.add(`${base}would`);
    } else if (suffix === "s") {
      variants.add(`${base}is`);
      variants.add(`${base}has`);
    } else if (suffix === "t") {
      addNegativeContractionVariants(variants, base);
    }

    return [...variants];
  }

  function addNegativeContractionVariants(variants, base) {
    const expansions = NEGATIVE_CONTRACTION_EXPANSIONS.get(base);
    if (expansions) {
      for (const expansion of expansions) {
        variants.add(expansion);
      }
      if (base === "can") {
        variants.add("can");
      } else if (base === "won") {
        variants.add("will");
      } else if (base === "shan") {
        variants.add("shall");
      }
      return;
    }

    if (!base.endsWith("n") || base.length < 2) {
      return;
    }
    const stem = base.slice(0, -1);
    if (!stem) {
      return;
    }
    variants.add(`${stem}not`);
    variants.add(stem);
  }

  function spokenPlusVariant(text) {
    if (!text.includes("+")) {
      return "";
    }
    const parts = text.split("+").map(part => normalizeWord(part));
    if (parts.length < 2 || parts.some(part => !part)) {
      return "";
    }
    return parts.join("plus");
  }

  function normalizeFilesystemDotWord(value) {
    const text = String(value || "").trim();
    if (text === ".") {
      return "dot";
    }
    if (text === "..") {
      return "dotdot";
    }
    return "";
  }

  function findNormalizedWordSequence(words, startIndex, expectedVariants, options = {}) {
    const variants = [...new Set(expectedVariants || [])].filter(Boolean);
    if (!variants.length) {
      return null;
    }

    const maxStartOffset = Math.max(1, Number(options.maxStartOffset || 4));
    const maxWords = Math.max(1, Number(options.maxWords || 6));
    let bestMatch = null;
    for (let sequenceStart = startIndex; sequenceStart < Math.min(words.length, startIndex + maxStartOffset); sequenceStart += 1) {
      let combined = "";
      let bestStartMatch = null;
      for (let sequenceEnd = sequenceStart; sequenceEnd < Math.min(words.length, sequenceStart + maxWords); sequenceEnd += 1) {
        combined += normalizedSequenceWord(words[sequenceEnd]);
        if (!combined) {
          continue;
        }
        const hasPrefix = variants.some(variant => variant.startsWith(combined));
        if (!hasPrefix) {
          break;
        }
        if (variants.includes(combined)) {
          bestStartMatch = {
            startIndex: sequenceStart,
            endIndex: sequenceEnd,
            wordCount: sequenceEnd - sequenceStart + 1,
            textLength: combined.length
          };
        }
        const canGrow = variants.some(variant => variant.length > combined.length && variant.startsWith(combined));
        if (bestStartMatch && !canGrow) {
          break;
        }
      }
      if (isBetterNormalizedSequenceMatch(bestStartMatch, bestMatch)) {
        bestMatch = bestStartMatch;
      }
    }

    return bestMatch ? { startIndex: bestMatch.startIndex, endIndex: bestMatch.endIndex } : null;
  }

  function isBetterNormalizedSequenceMatch(candidate, current) {
    if (!candidate) {
      return false;
    }
    if (!current) {
      return true;
    }
    if (candidate.startIndex !== current.startIndex) {
      return candidate.startIndex < current.startIndex;
    }
    if (candidate.wordCount !== current.wordCount) {
      return candidate.wordCount > current.wordCount;
    }
    if (candidate.textLength !== current.textLength) {
      return candidate.textLength > current.textLength;
    }
    return false;
  }

  function normalizedSequenceWord(word) {
    if (typeof word === "string") {
      return normalizeWord(word);
    }
    return normalizeWord(word && (word.word || word.text));
  }

  return {
    WORD_PATTERN_SOURCE,
    createWordPattern,
    wordRangesFromText,
    wordsFromText,
    normalizeWord,
    normalizedWordVariants,
    normalizeFilesystemDotWord,
    findNormalizedWordSequence
  };
});
