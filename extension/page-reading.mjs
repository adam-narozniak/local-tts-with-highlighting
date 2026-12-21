import { isHiddenPageElement } from "./page-region.mjs";
import { isStylesheetLoad, isStylesheetMutation } from "./stylesheet-changes.mjs";

// The region owns inclusion. Keep the document's nodes intact so the same
// extractor can map speech, code stops and generated table labels to the page.
export function extractPageSegments(region, options) {
  // Older pages use a single row of cells for the page columns. Treat such
  // wrappers as ordinary blocks. Only the inner data tables get narration.
  const layoutTables = new WeakSet();
  for (const table of region.root.querySelectorAll("table")) {
    if (!region.includeNode(table)) continue;
    if (table.matches('[role="presentation"], [role="none"]') || table.querySelector("table, pre")
        || (!table.querySelector("th, caption, thead") && table.querySelectorAll("tr").length < 2)) {
      layoutTables.add(table);
    }
  }
  return globalThis.LocalTtsSitePlugins.domExtraction.extractDomSegments(
    region.root, { codeBehavior: options.codeBehavior, options },
    { includeNode: region.includeNode, skipSources: false, layoutTables }
  );
}

// Documentation sites often keep the fragment in sync with scrolling.
// Only accept targets that were part of the original reading region.
function passageAnchor(region) {
  const fragment = location.hash.slice(1);
  if (!fragment) return true;
  if (!region || /^[!/]/.test(fragment)) return false;
  let id;
  try { id = decodeURIComponent(fragment); } catch { return false; }
  const target = document.getElementById(id) || document.getElementsByName?.(id)[0];
  return Boolean(target && region.includeNode(target));
}

// Manual reads have a fixed end. Never follow a route change to a different
// story, including when a framework keeps the original document alive.
export function watchManualRead(message, signal, stop) {
  let url = location.href;
  const region = message?.pageRegion;
  const allowAnchors = region && passageAnchor(region);
  function pageChanged() {
    if (location.href === url) return false;
    if (!allowAnchors || location.href.split("#")[0] !== url.split("#")[0] || !passageAnchor(region)) return true;
    url = location.href;
    return false;
  }
  const onNavigation = () => { if (pageChanged()) stop(); };
  window.navigation?.addEventListener("currententrychange", onNavigation, { signal });
  window.addEventListener("popstate", onNavigation, { signal });
  window.addEventListener("hashchange", onNavigation, { signal });
  window.addEventListener("pagehide", stop, { signal });
  if (!message) return;

  // A SPA can replace a story without changing the address. Index original
  // source paths once. Ad inserts, clocks and the player's own updates should
  // neither rescan the document nor invalidate a reading.
  const textNodes = message.pageRegion?.textNodes ?? message.selectionSegments.flatMap(segment =>
    segment.sourceWords.flatMap(word => word.map(span => span.node)));
  let source = sourcePaths(textNodes);
  let wrapped = false;
  const pendingVisibility = new Set();
  let visibilityTimer;
  const observer = new MutationObserver(records => {
    if (signal.aborted) return;
    if (pageChanged()) return stop();
    // Selection highlighting replaces the original Text nodes once. Follow
    // their precise wrappers before inspecting that batch of removals.
    if (!wrapped && message.selectionSegments && message.wordSpans?.length) {
      const spans = message.wordSpans.flat();
      if (spans.some(span => !span.isConnected || !span.firstChild)) return stop();
      source = sourcePaths(spans.map(span => span.firstChild));
      wrapped = true;
    }
    const changed = new Set();
    for (const record of records) {
      if (isStylesheetMutation(record)) changed.add(document.documentElement);
      if (record.type === "childList") {
        if ([...record.removedNodes].some(node => source.has(node))) return stop();
      } else if (source.has(record.target)) {
        if (record.type === "attributes") changed.add(record.target);
        else if (record.target.nodeValue !== record.oldValue) return stop();
      }
    }
    // Sites can update a scroll position attribute on every frame. Check
    // the changed element and the start of its passage immediately, then
    // coalesce checks of the rest, even if updates never settle.
    for (const element of changed) {
      if (checkVisibility(element)) return stop();
    }
  });
  function checkVisibility(element) {
    const budget = { remaining: 16 };
    if (hiddenSource(element, budget)) return true;
    if (!budget.remaining) {
      pendingVisibility.add(element);
      visibilityTimer ??= window.setTimeout(checkPendingVisibility, 300);
    }
    return false;
  }
  function checkPendingVisibility() {
    visibilityTimer = undefined;
    for (const element of pendingVisibility) {
      if (hiddenSource(element)) return stop();
    }
    pendingVisibility.clear();
  }
  // A class on a visible container can hide one of its stories. Only walk
  // branches that contained the captured passage, even for a body class.
  function hiddenSource(element, budget) {
    if (budget) budget.remaining--;
    if (element.matches('[hidden], [inert], [aria-hidden="true"]')
        || element.isContentEditable || isHiddenPageElement(element)) return true;
    if (element.matches("details:not([open])")) {
      // The first summary stays selectable when the disclosure is closed.
      const summary = element.querySelector(":scope > summary");
      if ([...element.childNodes].some(node => node !== summary && source.has(node))) return true;
    }
    for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
      if (budget?.remaining === 0) break;
      if (source.has(child) && hiddenSource(child, budget)) return true;
    }
    return false;
  }
  observer.observe(document, {
    subtree: true, childList: true, characterData: true, characterDataOldValue: true,
    // Frameworks often switch views with data-* or other CSS selectors.
    // Limit visibility checks by source membership, not attribute name.
    attributes: true
  });
  const checkStyles = () => { if (!signal.aborted && checkVisibility(document.documentElement)) stop(); };
  document.addEventListener("load", event => {
    if (isStylesheetLoad(event)) checkStyles();
  }, { capture: true, signal });
  window.addEventListener("resize", checkStyles, { signal });
  signal.addEventListener("abort", () => {
    observer.disconnect();
    window.clearTimeout(visibilityTimer);
  }, { once: true });
}

function sourcePaths(nodes) {
  const source = new WeakSet();
  for (const text of nodes) {
    for (let node = text; node && !source.has(node); node = node.parentNode) source.add(node);
  }
  return source;
}
