(function initSitePluginConstants(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsSitePluginConstants = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const CHATGPT_MESSAGE_SELECTOR = '[data-message-author-role="user"], [data-message-author-role="assistant"], [data-chatgpt-search-unit-key$=":user"], [data-chatgpt-search-unit-key$=":assistant"]';
  const GITHUB_MESSAGE_SELECTOR = '.markdown-body, .comment-body.markdown-body, .js-comment-body.markdown-body';
  function skipSelector(paintedAriaHiddenSelector) {
    const except = paintedAriaHiddenSelector ? `:not(${paintedAriaHiddenSelector})` : "";
    return `button, svg, canvas, style, script, textarea, input, select, [hidden], [inert], [aria-hidden="true"]${except}, .local-tts-panel, .local-tts-message-toolbar`;
  }
  const SKIP_SELECTOR = skipSelector();
  const SOURCE_SKIP_SELECTOR = 'sup, [data-testid*="citation" i], [data-testid*="source" i], [aria-label*="citation" i], [aria-label*="source" i], [aria-describedby*="citation" i], [aria-describedby*="source" i]';
  const SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR = `${SOURCE_SKIP_SELECTOR}, a[href]`;
  const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
  const LIST_ITEM_SELECTOR = 'li, [role="listitem"]';
  const TEXT_BLOCK_SELECTOR = 'p, div, section, article, aside, header, footer, main, nav, address, figure, figcaption, dl, dt, dd, fieldset, legend, details, summary, blockquote, li, pre, table, tr, td, th, h1, h2, h3, h4, h5, h6, [role="paragraph"], [role="listitem"]';

  return {
    CHATGPT_MESSAGE_SELECTOR,
    GITHUB_MESSAGE_SELECTOR,
    SKIP_SELECTOR,
    skipSelector,
    SOURCE_SKIP_SELECTOR,
    SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR,
    HEADING_SELECTOR,
    LIST_ITEM_SELECTOR,
    TEXT_BLOCK_SELECTOR
  };
});
