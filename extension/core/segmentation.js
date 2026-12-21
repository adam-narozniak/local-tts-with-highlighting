(function initSegmentation(root, factory) {
  const tokenization = root.LocalTtsTokenization || (typeof require === "function" ? require("./tokenization") : null);
  const api = factory(tokenization);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsSegmentation = api;
})(typeof globalThis !== "undefined" ? globalThis : this, tokenization => {
  if (!tokenization) {
    throw new Error("LocalTtsTokenization must be loaded before LocalTtsSegmentation.");
  }

  function segmentSentenceTexts(text, locale = "en-US") {
    const lines = String(text || "").split(/\n+/).map(value => value.trim()).filter(Boolean);
    if (lines.length > 1) {
      return lines.flatMap(line => segmentSentenceLine(line, locale));
    }
    return segmentSentenceLine(text, locale);
  }

  function segmentSentenceLine(text, locale = "en-US") {
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      const segmenter = new Intl.Segmenter(locale, { granularity: "sentence" });
      const value = String(text || "");
      const segments = [...segmenter.segment(value)].map(item => item.segment.trim()).filter(Boolean);
      if (segments.length > 1 || !value.includes("\u2026")) {
        return segments;
      }
    }
    return String(text || "").match(/[^.!?\u2026\n]+[.!?\u2026]*/g)?.map(value => value.trim()).filter(Boolean) || [text];
  }

  function segmentSentenceRanges(text, locale = "en-US") {
    const value = String(text || "");
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      const segmenter = new Intl.Segmenter(locale, { granularity: "sentence" });
      const ranges = [...segmenter.segment(value)]
        .map(item => ({
          start: item.index,
          end: item.index + item.segment.length
        }))
        .filter(range => value.slice(range.start, range.end).trim());

      if (ranges.length > 1 || !value.includes("\u2026")) {
        return ranges;
      }
    }

    const ranges = [];
    const pattern = /[^.!?\u2026\n]+[.!?\u2026]*|\n+/g;
    let match;
    while ((match = pattern.exec(value))) {
      if (match[0].trim()) {
        ranges.push({ start: match.index, end: match.index + match[0].length });
      }
    }
    return ranges.length ? ranges : [{ start: 0, end: value.length }];
  }

  function chunkText(text, options = {}) {
    let chunks = segmentSentenceTexts(text, options.locale);
    if (options.maxWords) {
      const maxWords = Math.max(1, Number(options.maxWords));
      chunks = chunks.flatMap(sentence => splitLongTextChunk(sentence, maxWords));
    }
    if (options.maxChars > 0) {
      chunks = chunks.flatMap(chunk => splitByCharacterBudget(chunk, options.maxChars));
    }
    return chunks;
  }

  // A browser synthesizes each chunk before it can play. Bound that work at
  // whitespace, keeping URLs, filenames, and punctuation attached to words.
  // One unbroken word may exceed the budget; never truncate it to meet a limit.
  function splitByCharacterBudget(text, maxChars) {
    if (!(maxChars > 0) || text.length <= maxChars) return [text];
    const chunks = [];
    let chunk = "", hasWords = false;
    for (const part of text.match(/\S+\s*/gu) || []) {
      const partHasWords = tokenization.wordRangesFromText(part).length > 0;
      if (hasWords && partHasWords && (chunk + part).trimEnd().length > maxChars) {
        chunks.push(chunk.trim());
        chunk = "";
        hasWords = false;
      }
      chunk += part;
      hasWords ||= partHasWords;
    }
    if (chunk.trim()) chunks.push(chunk.trim());
    return chunks;
  }

  function splitLongTextChunk(text, maxWords) {
    const words = tokenization.wordRangesFromText(text);
    if (words.length <= maxWords) {
      return [text];
    }

    const chunks = [];
    for (let wordIndex = 0; wordIndex < words.length; wordIndex += maxWords) {
      const nextWordIndex = Math.min(words.length, wordIndex + maxWords);
      const startOffset = wordIndex === 0 ? 0 : words[wordIndex].start;
      const endOffset = nextWordIndex < words.length ? words[nextWordIndex].start : text.length;
      const chunk = text.slice(startOffset, endOffset).trim();
      if (chunk) {
        chunks.push(chunk);
      }
    }
    return chunks;
  }

  return {
    segmentSentenceTexts,
    segmentSentenceLine,
    segmentSentenceRanges,
    chunkText,
    splitLongTextChunk
  };
});
