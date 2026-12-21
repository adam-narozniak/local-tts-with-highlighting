(function initSelection(root, factory) {
  const dom = root.LocalTtsDomExtraction || (typeof require === "function" ? require("./dom-extraction") : null);
  const api = factory(dom);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsSelection = api;
})(typeof globalThis !== "undefined" ? globalThis : this, dom => {
  if (!dom) throw new Error("DOM extraction must be loaded before selection reading.");
  const hooks = dom.defaultHooks;
  const skipSelector = `${hooks.skipSelector}, noscript, template`;

  // A range is a snapshot of the user's scope. Never expand a touched block
  // (even a heading or table) or search for the selected string in its text.
  function extractSelectionSegments(range) {
    if (!range || range.collapsed) return [];
    const { startContainer, startOffset, endContainer, endOffset } = range;
    const segments = [];
    const parts = [];
    let block = null;
    function flush() {
      if (!parts.length) return;
      const source = dom.sourceFromParts(parts);
      parts.length = 0;
      if (!source.text) return;
      const segment = { type: "text", ...source };
      if (block.matches(hooks.headingSelector)) segment.pauseAfterMs = hooks.headingPauseAfterMs;
      segments.push(segment);
    }

    // Element offsets point between children. Text offsets are UTF-16 indices:
    // visit both endpoint nodes and clip their text before normalization.
    const first = startContainer.nodeType === 3 ? startContainer : nodeAtOffset(startContainer, startOffset);
    const stop = endContainer.nodeType === 3 ? afterSubtree(endContainer) : nodeAtOffset(endContainer, endOffset);
    for (let node = first; node && node !== stop; node = node.firstChild || afterSubtree(node)) {
      if (node.nodeType !== 3) {
        if ((node.tagName === "BR" || node.tagName === "HR") && selectableBlock(node)) flush();
        continue;
      }
      const start = node === startContainer ? startOffset : 0;
      const end = node === endContainer ? endOffset : node.length;
      if (start === end) continue;
      const owner = selectableBlock(node.parentElement);
      if (!owner) continue;
      if (owner !== block) flush();
      block = owner;
      parts.push(dom.textPart(node.nodeValue.slice(start, end), node, start));
    }
    flush();
    return segments;
  }

  function nodeAtOffset(container, offset) {
    return container.childNodes[offset] || afterSubtree(container);
  }

  function afterSubtree(node) {
    while (node && !node.nextSibling) node = node.parentNode;
    return node?.nextSibling;
  }

  function selectableBlock(element) {
    // Highlight wrappers must never become part of a site's editable draft.
    if (!element || element.isContentEditable || element.closest(skipSelector)) return null;
    const view = element.ownerDocument.defaultView;
    if (!view?.getComputedStyle) return element.closest(hooks.textBlockSelector) || element.ownerDocument.body;
    const style = view.getComputedStyle(element);
    if (style.userSelect === "none" || style.visibility !== "visible") return null;
    // display:contents has no box of its own for checkVisibility().
    let box = element;
    while (box && view.getComputedStyle(box).display === "contents") box = box.parentElement;
    if (!box?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    while (box.parentElement && /^(inline|contents|ruby)/.test(view.getComputedStyle(box).display)) box = box.parentElement;
    return box;
  }

  return { extractSelectionSegments };
});
