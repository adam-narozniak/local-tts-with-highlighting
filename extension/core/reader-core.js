(function initReaderCore(root, factory) {
  const textHeuristics = root.LocalTtsTextHeuristics || (typeof require === "function" ? require("./text-heuristics") : null);
  const tokenization = root.LocalTtsTokenization || (typeof require === "function" ? require("./tokenization") : null);
  const segmentation = root.LocalTtsSegmentation || (typeof require === "function" ? require("./segmentation") : null);
  const highlightMapping = root.LocalTtsHighlightMapping || (typeof require === "function" ? require("./highlight-mapping") : null);
  const timing = root.LocalTtsTiming || (typeof require === "function" ? require("./timing") : null);
  const api = factory(textHeuristics, tokenization, segmentation, highlightMapping, timing);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsReaderCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (textHeuristics, tokenization, segmentation, highlightMapping, timing) => {
  for (const [name, moduleApi] of Object.entries({ textHeuristics, tokenization, segmentation, highlightMapping, timing })) {
    if (!moduleApi) {
      throw new Error(`Local TTS reader core dependency is missing: ${name}`);
    }
  }

  return {
    ...textHeuristics,
    ...tokenization,
    ...segmentation,
    ...highlightMapping,
    ...timing
  };
});
