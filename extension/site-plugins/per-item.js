// The order matters on shared hosts. A conversation route (Grok on X)
// takes precedence over that site's ordinary feed.
const adapters = [...require("./chats"), ...require("./google-chats"), ...require("./items")];

module.exports = function createItemPlugins(constants, dom) {
  return adapters.map(adapter => {
    const chat = Boolean(adapter.role);
    const itemLabel = adapter.itemLabel || "message";
    const anonymousIds = new WeakMap();
    let nextId = 0;
    const hooks = {
      ...dom.defaultHooks,
      skipSelector: [
        constants.skipSelector(adapter.paintedAriaHiddenSelector), ".sr-only, .visually-hidden, [contenteditable=true], [role=menu], [role=toolbar]",
        adapter.skipSelector
      ].filter(Boolean).join(", ")
    };

    // Keep the item as the identity and mutation boundary. Only its selected
    // bodies contribute speech, spans, seek targets and the Play anchor.
    function readableBodies(element) {
      const visible = visibilityCheck(adapter.paintedAriaHiddenSelector);
      const selected = adapter.content ? adapter.content(element, visible) : element;
      const candidates = [...new Set([].concat(selected || []))].filter(body => body && element.contains(body));
      const roots = candidates.filter(body => !candidates.some(other => other !== body && other.contains(body)));
      return { roots, visible };
    }

    function hasReadableText(body, visible) {
      const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue.trim() && dom.isReadableTextNode(node, visible, hooks)) return true;
      }
      return false;
    }

    function isReadable(element) {
      const { roots, visible } = readableBodies(element);
      return roots.some(body => hasReadableText(body, visible));
    }

    return {
      ...adapter,
      hooks,
      itemLabel,
      liveUpdates: chat,
      onDemandOnly: !chat,
      discoverVisibleOnly: true,
      toolbarPlacement: "append",
      readableBodies,
      matches(location) {
        const url = location instanceof URL ? location : new URL(location.href || location);
        return url.protocol === "https:" && adapter.hosts.includes(url.hostname)
          && (!adapter.matchesPath || adapter.matchesPath(url));
      },
      pageKey(location) {
        const url = location instanceof URL ? location : new URL(location.href || location);
        return adapter.id + ":" + (adapter.pageKey ? adapter.pageKey(url) : url.pathname);
      },
      messageElements(document) {
        const elements = [...document.querySelectorAll(adapter.messageSelector)];
        adapter.prepareIdentities?.(document, elements, isReadable);
        return elements;
      },
      messageFromElement(element, index) {
        const role = chat ? adapter.role(element) : "item";
        if (!role || !isReadable(element)) return null;

        const stable = adapter.identity?.(element);
        if (!stable && !anonymousIds.has(element)) anonymousIds.set(element, ++nextId);
        const key = stable ? "id-" + stable : "node-" + anonymousIds.get(element);
        const id = `local-tts-${adapter.id}-${role}-${key}`;
        if (element.dataset.localTtsMessageId !== id) element.dataset.localTtsMessageId = id;
        const label = chat ? role + " message" : adapter.label + " " + itemLabel;
        return { id, pluginId: adapter.id, stable: Boolean(stable), role, element, index, label: label + " " + (index + 1) };
      },
      includeRole(role, options) {
        return !chat || (role === "user" ? options.includeUser : options.includeAssistant);
      },
      highlightFilter(element) {
        const { roots, visible } = readableBodies(element);
        return node => roots.some(root => root.contains(node)) && visible(node);
      },
      extractSegments(element, context = {}) {
        const { roots, visible } = readableBodies(element);
        return roots.flatMap(body => dom.extractDomSegments(body, context, { ...hooks, includeNode: visible }));
      },
      highlightBoundarySelector(codeBehavior) {
        return [codeBehavior !== "include" && "pre", constants.SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR, hooks.skipSelector].filter(Boolean).join(", ");
      }
    };
  });
};

// Cache only during one read. A responsive layout can swap the visible copy
// without changing either text node. Offscreen content remains readable.
function visibilityCheck(paintedAriaHiddenSelector) {
  const cache = new WeakMap();
  function visible(element) {
    if (!element) return true;
    if (cache.has(element)) return cache.get(element);
    const style = element.ownerDocument.defaultView?.getComputedStyle?.(element) || element.style;
    const hidden = element.getAttribute("aria-hidden") === "true"
      && !(paintedAriaHiddenSelector && element.matches(paintedAriaHiddenSelector));
    const result = !hidden && !element.matches("[hidden], [inert]")
      && style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0"
      && style.contentVisibility !== "hidden" && style.clipPath !== "inset(50%)"
      && style.clip !== "rect(0px, 0px, 0px, 0px)" && visible(element.parentElement);
    cache.set(element, result);
    return result;
  }
  return node => visible(node.nodeType === 1 ? node : node.parentElement);
}
