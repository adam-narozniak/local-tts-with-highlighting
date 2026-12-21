import { isStylesheetLoad, isStylesheetMutation } from "./stylesheet-changes.mjs";

export default class MessageDiscoveryController {
  constructor({ state, activePlugin, currentPageKind, ensureOptionsAndCatalog, stopPlayback, cancelPreemptivePrepare, clearAudioCache, clearMessageToolbars, disconnectMessageToolbarResizeObserver, syncPageVisibility, setStatus, ensureMessageToolbar, syncMessageToolbars, schedulePreemptivePrepare, syncActiveMessage = () => {} }) {
    this.state = state;
    this.snapshots = new WeakMap();
    this.dirtyMessages = new Set();
    this.discoveryNeeded = false;
    this.scanTimer = null;
    this.mutationDepth = 0;
    this.observedPage = "";
    this.onNavigation = () => {
      if (location.href === this.observedPage) return;
      this.discoveryNeeded = true;
      this.flushChanges();
    };
    this.onViewportChange = () => {
      if (this.activePlugin().discoverVisibleOnly) this.discoveryNeeded = true;
      this.invalidateMessages(this.state.messages);
    };
    this.onStylesheetLoad = event => {
      if (isStylesheetLoad(event)) this.onViewportChange();
    };
    this.activePlugin = activePlugin;
    this.currentPageKind = currentPageKind;
    this.ensureOptionsAndCatalog = ensureOptionsAndCatalog;
    this.stopPlayback = stopPlayback;
    this.cancelPreemptivePrepare = cancelPreemptivePrepare;
    this.clearAudioCache = clearAudioCache;
    this.clearMessageToolbars = () => this.mutateExtensionDom(clearMessageToolbars);
    this.disconnectMessageToolbarResizeObserver = disconnectMessageToolbarResizeObserver;
    this.syncPageVisibility = syncPageVisibility;
    this.setStatus = setStatus;
    this.ensureMessageToolbar = message => this.mutateExtensionDom(() => ensureMessageToolbar(message));
    this.syncMessageToolbars = () => this.mutateExtensionDom(syncMessageToolbars);
    this.syncActiveMessage = syncActiveMessage;
    this.schedulePreemptivePrepare = schedulePreemptivePrepare;
  }

  scanMessages() {
    if (this.state.signal?.aborted) return;
    this.consumeMutations();
    this.syncPageKey();
    if (this.state.observer && this.observedPlugin !== this.activePlugin().id) this.observeMessages();
    if (this.currentPageKind() === "unsupported") {
      if (!this.state.manualRead && (this.state.currentAudio || this.state.queue.length)) {
        this.stopPlayback("Page no longer supported", "idle", { hidePlayer: true });
      }
      this.clearMessages();
      this.observedPage = location.href;
      this.syncPageVisibility();
      return;
    }
    this.syncPageVisibility();

    if (!this.state.optionsReady || !this.state.catalog) {
      const observer = this.state.observer;
      this.ensureOptionsAndCatalog()
        .then(() => {
          if (observer === this.state.observer && this.currentPageKind() !== "unsupported") this.scanMessages();
        })
        .catch(error => {
          if (observer === this.state.observer) this.setStatus(error.message || "Could not load extension options", "error");
        });
      return;
    }

    const elements = this.messageElements();
    const previous = new Map(this.state.messages.map(message => [message.id, message]));
    const seen = new Set();
    this.state.messages = elements.map(element => {
      const found = this.messageFromElement(element, seen.size);
      if (!found || seen.has(found.id)) return null;
      seen.add(found.id);
      const message = previous.get(found.id) || found;
      const replaced = message.element !== element;
      if (replaced) {
        this.snapshots.delete(message.element);
        message.sourceRevision = (message.sourceRevision || 0) + 1;
      }
      Object.assign(message, found);
      message.sourceRevision ||= 0;
      if (this.snapshots.get(element)?.message !== message) this.snapshots.set(element, { message, segments: new Map() });
      return message;
    }).filter(Boolean);
    const retainedElements = new Set(this.state.messages.map(message => message.element));
    for (const message of previous.values()) {
      if (!retainedElements.has(message.element)) this.snapshots.delete(message.element);
    }
    this.discoveryNeeded = false;
    this.dirtyMessages.clear();
    this.observedPage = location.href;

    for (const message of this.state.messages) {
      this.ensureMessageToolbar(message);
    }
    this.syncMessageToolbars();
    this.syncActiveMessage();
    this.schedulePreemptivePrepare();
  }

  stopObserving() {
    this.state.observer?.disconnect();
    this.state.observer = null;
    window.clearTimeout(this.scanTimer);
    this.scanTimer = null;
  }

  dispose() {
    this.stopObserving();
    this.state.pageKey = "";
    this.clearMessages();
  }

  observeMessages() {
    this.stopObserving();
    this.observedPage = location.href;
    this.observedPlugin = this.activePlugin().id;
    this.state.observer = new MutationObserver(records => this.handleMutations(records));
    this.state.observer.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeOldValue: true,
      attributeFilter: ["hidden", "inert", "aria-hidden", "class", "style", "data-message-id", "data-message-author-role", "data-testid", "aria-label", "aria-describedby", "title", "href", "role", "scope", "aria-level", "id", "media", "rel", "disabled",
        ...(this.activePlugin().messageIdentityAttributes || []),
        ...(this.activePlugin().messageContentAttributes || [])]
    });
    // A client-side navigation may reuse every DOM node, including the root.
    const signal = this.state.siteReader?.signal;
    window.navigation?.addEventListener("currententrychange", this.onNavigation, { signal });
    window.addEventListener?.("popstate", this.onNavigation, { signal });
    window.addEventListener?.("resize", this.onViewportChange, { signal });
    document.addEventListener("load", this.onStylesheetLoad, { capture: true, signal });
  }

  clearMessages() {
    this.disconnectMessageToolbarResizeObserver();
    this.clearMessageToolbars();
    for (const { element, id } of this.state.messages) {
      if (element.dataset.localTtsMessageId === id) element.removeAttribute("data-local-tts-message-id");
    }
    // Virtualized pages can copy our markers before the final observer pass.
    const ids = new Set(this.state.messages.map(message => message.id));
    for (const copy of document.querySelectorAll("[data-local-tts-message-id]")) {
      if (ids.has(copy.dataset.localTtsMessageId)) copy.removeAttribute("data-local-tts-message-id");
    }
    this.state.messages = [];
    this.snapshots = new WeakMap();
    this.discoveryNeeded = false;
    this.dirtyMessages.clear();
  }

  mutateExtensionDom(callback) {
    // Synchronous extension-owned edits cannot interleave with host JS. Preserve
    // earlier host records, then discard only the records produced by this scope.
    if (this.mutationDepth) return callback();
    this.consumeMutations();
    this.mutationDepth += 1;
    try { return callback(); }
    finally {
      this.state.observer?.takeRecords();
      this.mutationDepth -= 1;
    }
  }

  consumeMutations() {
    if (this.mutationDepth) return;
    const records = this.state.observer?.takeRecords() || [];
    if (records.length) this.handleMutations(records);
  }

  handleMutations(records) {
    if (this.state.signal?.aborted) return;
    if (location.href !== this.observedPage) this.discoveryNeeded = true;
    const plugin = this.activePlugin();
    const selector = plugin.messageSelector;
    const affected = new Set();
    const containsRoot = node => node.nodeType === 1 && (!selector || node.matches(selector) || node.querySelector(selector));
    for (const record of records) {
      if (isExtensionMutation(record)) continue;
      if (isStylesheetMutation(record)) {
        if (plugin.discoverVisibleOnly) this.discoveryNeeded = true;
        for (const message of this.state.messages) affected.add(message);
      }
      const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      let snapshot = null;
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        if (this.snapshots.has(ancestor)) { snapshot = this.snapshots.get(ancestor); break; }
      }
      if (snapshot) affected.add(snapshot.message);
      else if (selector && element?.closest(selector)) this.discoveryNeeded = true;
      if (!snapshot && plugin.messageContextSelector) {
        const context = element?.closest(plugin.messageContextSelector);
        // Removing a sibling loading indicator can reveal a readable item
        // that was skipped on the last scan and has no snapshot yet.
        if (context && plugin.discoverVisibleOnly && containsRoot(context)) this.discoveryNeeded = true;
        if (context) for (const message of this.state.messages) if (context.contains(message.element)) affected.add(message);
      }
      // Ancestor visibility/style changes also affect every message under that ancestor.
      if (record.type === "attributes" && !snapshot) {
        for (const message of this.state.messages) if (element?.contains(message.element)) affected.add(message);
      }
      const changedNodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
      // A detached node no longer matches an ancestor-qualified selector.
      // Its snapshot or a previously marked descendant still identifies it.
      const removedRoot = record.type === "childList" && [...record.removedNodes].some(node =>
        this.snapshots.has(node) || node.querySelector?.("[data-local-tts-message-id]"));
      if (removedRoot || (record.type === "childList" && changedNodes.some(containsRoot))) {
        this.discoveryNeeded = true;
        // Moving a root can change inherited visibility or whitespace without
        // replacing any source nodes. Invalidate roots inside moved containers too.
        for (const message of this.state.messages) {
          if (changedNodes.some(node => node === message.element || node.contains?.(message.element))) affected.add(message);
        }
      }
      if (record.type === "attributes" && plugin.discoverVisibleOnly && !snapshot && element && containsRoot(element)) {
        // This may be a previously hidden copy with no snapshot yet.
        this.discoveryNeeded = true;
      }
      if (record.type === "attributes" && (record.attributeName === "data-message-id" || record.attributeName === "data-message-author-role" || record.attributeName === "class" || record.attributeName === "role" || record.attributeName === "data-testid" || record.attributeName === "id"
        || plugin.messageIdentityAttributes?.includes(record.attributeName))) {
        if (snapshot?.message.element === element || containsRoot(element)) this.discoveryNeeded = true;
      }
    }
    this.invalidateMessages(affected);
  }

  invalidateMessages(messages) {
    for (const message of messages) {
      message.sourceRevision = (message.sourceRevision || 0) + 1;
      this.snapshots.get(message.element)?.segments.clear();
      this.dirtyMessages.add(message);
    }
    if (this.discoveryNeeded || this.dirtyMessages.size) {
      // Cancel before the debounced flush: a continuously streaming response
      // must not let an earlier preparation timer synthesize unfinished text.
      this.cancelPreemptivePrepare();
      // Continuous feeds and animated pages may never settle. Bound the
      // delay for discovery independently of the speech preparation timer.
      if (this.scanTimer === null) this.scanTimer = window.setTimeout(() => this.flushChanges(), 150);
    }
  }

  refreshMessages() {
    this.consumeMutations();
    if (location.href !== this.observedPage || !this.state.messages.length) this.discoveryNeeded = true;
    this.flushChanges();
  }

  flushChanges() {
    window.clearTimeout(this.scanTimer);
    this.scanTimer = null;
    if (this.discoveryNeeded) { this.scanMessages(); return; }
    const changed = [...this.dirtyMessages];
    this.dirtyMessages.clear();
    for (const message of changed) {
      const selector = this.activePlugin().messageSelector;
      const found = message.element.isConnected && (!selector || message.element.matches(selector))
        && this.messageFromElement(message.element, message.index);
      // Reconcile membership and retire old buttons when a virtualizer
      // recycles a node. Never rewrite the identity already in the queue.
      if (!found || found.id !== message.id) { this.scanMessages(); return; }
      Object.assign(message, found);
      this.ensureMessageToolbar(message);
    }
    if (changed.length) {
      this.syncActiveMessage();
      this.schedulePreemptivePrepare();
    }
  }

  segmentsForMessage(message, codeBehavior, options, extract) {
    // Drain pending records before cache lookup; the host may have edited synchronously.
    this.consumeMutations();
    const snapshot = this.snapshots.get(message.element);
    if (!snapshot) return extract();
    const key = JSON.stringify([codeBehavior, options]);
    const cached = snapshot.segments.get(key);
    if (cached && sourceNodesStillValid(message.element, cached)) return cached;
    const segments = extract();
    // Keep one options snapshot per message; changing preferences cannot grow the cache.
    snapshot.segments.clear();
    snapshot.segments.set(key, segments);
    return segments;
  }

  messageFromElement(element, index) {
    return this.activePlugin().messageFromElement(element, index);
  }

  messageElements() {
    return this.activePlugin().messageElements(document);
  }

  syncPageKey() {
    const plugin = this.activePlugin();
    const pageKey = plugin.pageKey ? plugin.pageKey(location) : `${plugin.id}:${location.pathname}`;
    if (this.state.pageKey && this.state.pageKey !== pageKey) {
      if (this.state.currentAudio || this.state.queue.length) {
        this.stopPlayback("Page changed", "idle", { hidePlayer: true });
      } else {
        this.cancelPreemptivePrepare();
      }
      this.clearAudioCache();
      this.snapshots = new WeakMap();
      this.state.messages = [];
    }
    this.state.pageKey = pageKey;
  }
}


const EXTENSION_UI = ".local-tts-panel, .local-tts-message-toolbar";

function isExtensionMutation(record) {
  const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
  if (element?.closest(EXTENSION_UI)) return true;
  if (record.type === "attributes") {
    if (record.attributeName === "class") {
      const siteClasses = value => String(value || "").split(/\s+/).filter(name => name && !name.startsWith("local-tts-") && (!element.classList.contains("local-tts-word") || (name !== "is-current" && name !== "is-current-sentence"))).sort().join(" ");
      return siteClasses(record.oldValue) === siteClasses(element.getAttribute("class"));
    }
    if (record.attributeName === "style") {
      const siteStyle = value => String(value || "").replace(/--local-tts-[^:;]+:[^;]*(?:;|$)/g, "").replace(/\s/g, "");
      return siteStyle(record.oldValue) === siteStyle(element.getAttribute("style"));
    }
    return false;
  }
  if (record.type !== "childList") return false;
  const added = [...record.addedNodes];
  const removed = [...record.removedNodes];
  const all = [...added, ...removed];
  if (!removed.length && added.length && added.every(node => node.nodeType === 1 && node.matches(EXTENSION_UI))) return true;
  // Highlight wrapping/undo changes structure but preserves text. Edits inside a
  // wrapper are deliberately not ignored: they belong to the host page.
  const hasWordWrapper = all.some(node => node.nodeType === 1 && node.classList.contains("local-tts-word"));
  const onlyHighlightParts = all.every(node => node.nodeType === 3 || (node.nodeType === 1 && node.classList.contains("local-tts-word")));
  return hasWordWrapper && onlyHighlightParts && added.map(node => node.textContent).join("") === removed.map(node => node.textContent).join("");
}

function sourceNodesStillValid(root, segments) {
  return segments.every(segment => {
    if (segment.type === "code-stop") return root.contains(segment.element);
    return !segment.sourceWords || segment.sourceWords.every(spans => spans.every(span => root.contains(span.node) && span.node.nodeValue.slice(span.startOffset, span.endOffset) === span.text));
  });
}
