const WORD = "local-tts-current-word";

// Keep page layout and text nodes intact. Only the current sentence and word
// need live Ranges, even though every mapped word is seekable.
export default class PageHighlights {
  constructor(words, { sentenceName, panel, frame }) {
    this.words = words;
    this.panel = panel;
    this.sentenceName = sentenceName;
    this.firstWord = new WeakMap();
    words.forEach((spans, index) => {
      for (const { node } of spans) {
        if (!this.firstWord.has(node)) this.firstWord.set(node, index);
      }
    });
    if (frame) {
      this.frame = document.createElement("div");
      this.frame.className = "local-tts-page-frame";
      this.frame.setAttribute("aria-hidden", "true");
      document.documentElement.append(this.frame);
    }
    this.tracking = new AbortController();
    const options = { signal: this.tracking.signal, capture: true, passive: true };
    window.addEventListener("scroll", () => this.positionOverlays(), options);
    window.addEventListener("resize", () => this.positionOverlays(), options);
  }

  showSentence(sentence) {
    const highlight = new Highlight();
    if (sentence) {
      // Split at node boundaries so intervening controls and skipped text
      // never acquire a background, even in the middle of a sentence.
      let range;
      for (let i = sentence.startWordIndex; i < sentence.endWordIndex; i++) {
        for (const span of this.words[i]) {
          if (range?.endContainer === span.node) range.setEnd(span.node, span.endOffset);
          else {
            range = sourceRange(span);
            highlight.add(range);
          }
        }
      }
    }
    CSS.highlights.set(this.sentenceName, highlight);
  }

  showWord(index, follow) {
    const ranges = this.words[index]?.map(sourceRange) || [];
    const highlight = new Highlight(...ranges);
    highlight.priority = 1;
    CSS.highlights.set(WORD, highlight);
    this.ranges = ranges;
    if (follow && ranges.length) followRange(ranges[0]);
    this.positionOverlays();
  }

  positionOverlays() {
    // At the top or bottom of a document, scrolling alone may leave the
    // word underneath the floating controls. Recheck even while paused
    // so scrolling to seek at the opposite edge leaves it accessible.
    const rect = this.ranges?.[0]?.getBoundingClientRect?.();
    if (this.panel && rect) {
      const edge = this.panel.offsetHeight + 20;
      const side = this.panel.dataset.placement;
      const scroller = document.scrollingElement;
      const offscreen = rect.bottom <= 0 || rect.top >= window.innerHeight;
      const nearTop = offscreen ? scroller.scrollTop < edge : rect.top < edge;
      const nearBottom = offscreen ? scroller.scrollHeight - scroller.scrollTop - window.innerHeight < edge
        : rect.bottom > window.innerHeight - edge;
      this.panel.classList.toggle("local-tts-avoid-word",
        (side === "top" && nearTop) || (side === "bottom" && nearBottom));
    }
    if (!this.frame) return;
    this.frame.replaceChildren();
    for (const range of this.ranges || []) {
      for (const { left, top, width, height } of range.getClientRects()) {
        const part = document.createElement("div");
        Object.assign(part.style, { left: left + "px", top: top + "px", width: width + "px", height: height + "px" });
        this.frame.append(part);
      }
    }
  }

  wordAtPoint(x, y) {
    const caret = document.caretRangeFromPoint(x, y);
    const node = caret?.startContainer;
    const start = this.firstWord.get(node);
    if (start == null) return -1;
    // A caret can snap from empty margins to the end of the line. Require
    // a hit on actual glyph bounds before consuming a site's click.
    for (let i = start; i < this.words.length; i++) {
      const span = this.words[i].find(part => part.node === node);
      if (!span || span.startOffset > caret.startOffset) break;
      if (span.endOffset < caret.startOffset) continue;
      for (const rect of sourceRange(span).getClientRects()) {
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return i;
      }
    }
    return -1;
  }

  clear() {
    this.panel?.classList.remove("local-tts-avoid-word");
    this.tracking.abort();
    this.frame?.remove();
    CSS.highlights.delete(WORD);
    CSS.highlights.delete(this.sentenceName);
  }
}

function sourceRange({ node, startOffset, endOffset }) {
  const range = document.createRange();
  range.setStart(node, startOffset);
  range.setEnd(node, endOffset);
  return range;
}

function followRange(range) {
  const margin = Math.min(120, window.innerHeight / 4);
  // A paragraph can be many screens tall. Scroll by the word's position,
  // including inside documentation panes with their own scroll container.
  for (let box = range.startContainer.parentElement; box; box = box.parentElement) {
    if (box === document.scrollingElement) break;
    if (box.scrollHeight <= box.clientHeight || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    // Scrolling an inner pane changes the word's position in every parent.
    const rect = range.getBoundingClientRect();
    const bounds = box.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
      box.scrollBy({ top: rect.top - bounds.top - box.clientHeight / 2, behavior: "instant" });
    }
  }
  const current = range.getBoundingClientRect();
  if (current.top < margin || current.bottom > window.innerHeight - margin) {
    window.scrollBy({ top: current.top - window.innerHeight / 2, behavior: "instant" });
  }
}
