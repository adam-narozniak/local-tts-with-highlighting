(function initChatGptPlugin(root, factory) {
  const constants = root.LocalTtsSitePluginConstants || (typeof require === "function" ? require("./constants") : null);
  const domExtraction = root.LocalTtsDomExtraction || (typeof require === "function" ? require("./dom-extraction") : null);
  const api = factory(constants, domExtraction);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsChatGptPlugin = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (constants, domExtraction) => {
  if (!constants || !domExtraction) {
    throw new Error("Plugin constants and DOM extraction must be loaded before ChatGPT plugin.");
  }

  const contentExclusionAttributes = ["data-conversation-role", "data-dil-render-failed"];
  const plugin = {
    id: "chatgpt",
    label: "ChatGPT",
    messageSelector: constants.CHATGPT_MESSAGE_SELECTOR,
    messageIdentityAttributes: [
      "data-chatgpt-search-unit-key",
      "data-chatgpt-search-message-ids",
      "data-chatgpt-selection-message-id"
    ],
    messageContentAttributes: contentExclusionAttributes,
    toolbarPlacement: "append",
    liveUpdates: true,
    matches(location) {
      const hostname = normalizedLocation(location).hostname;
      return hostname === "chatgpt.com" || hostname === "chat.openai.com";
    },
    messageElements(document) {
      // During markup migrations the legacy message can be nested inside a new
      // search unit. Keep one root so it receives one toolbar and is read once.
      return [...document.querySelectorAll(this.messageSelector)]
        .filter(element => !element.parentElement?.closest(this.messageSelector));
    },
    messageFromElement(element, index) {
      const role = element.getAttribute("data-message-author-role")
        || element.getAttribute("data-chatgpt-search-unit-key")?.split(":").at(-1);
      if (role !== "user" && role !== "assistant") {
        return null;
      }
      element.dataset.localTtsMessageId = chatGptMessageId(element, role, index);
      return {
        id: element.dataset.localTtsMessageId,
        pluginId: "chatgpt",
        role,
        element,
        index,
        label: `${role} message ${index + 1}`
      };
    },
    includeRole(role, options) {
      return role === "user" ? options.includeUser : options.includeAssistant;
    },
    extractSegments(root, context = {}) {
      return domExtraction.extractDomSegments(root, context, this.hooks);
    },
    highlightBoundarySelector(codeBehavior) {
      return codeBehavior === "include" ? constants.SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR : `pre, ${constants.SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR}`;
    },
    isStableMessageId(messageId) {
      return String(messageId || "").startsWith("local-tts-chatgpt-");
    },
    hooks: {
      ...domExtraction.defaultHooks,
      skipSelector: [domExtraction.defaultHooks.skipSelector, ".sr-only", ".turn-action-controls",
        ...contentExclusionAttributes.map(attribute => `[${attribute}]`)].join(", ")
    }
  };

  function normalizedLocation(location) {
    if (location && location.href) {
      return new URL(location.href);
    }
    if (typeof location === "string") {
      return new URL(location);
    }
    return new URL("https://unsupported.local/");
  }

  function chatGptMessageId(element, role, index) {
    const stableMessageElement = element.querySelector("[data-message-id]");
    const stableId = element.getAttribute("data-message-id")
      || (stableMessageElement && stableMessageElement.getAttribute("data-message-id"))
      // Search-unit keys can change as virtualized turns move. The first message
      // ID survives that movement; duplicate IDs in the list are normal.
      || element.getAttribute("data-chatgpt-search-message-ids")?.trim().split(/\s+/)[0]
      || element.querySelector("[data-chatgpt-selection-message-id]")?.getAttribute("data-chatgpt-selection-message-id");
    if (stableId) {
      return `local-tts-chatgpt-${role}-${stableId}`;
    }
    return element.dataset.localTtsMessageId || `local-tts-${Date.now()}-${index}`;
  }

  return plugin;
});
