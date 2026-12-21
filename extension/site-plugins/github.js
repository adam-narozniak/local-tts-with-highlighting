(function initGithubPlugin(root, factory) {
  const constants = root.LocalTtsSitePluginConstants || (typeof require === "function" ? require("./constants") : null);
  const domExtraction = root.LocalTtsDomExtraction || (typeof require === "function" ? require("./dom-extraction") : null);
  const api = factory(constants, domExtraction);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsGithubPlugin = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (constants, domExtraction) => {
  if (!constants || !domExtraction) {
    throw new Error("Plugin constants and DOM extraction must be loaded before GitHub plugin.");
  }

  const containerMessageIds = new WeakMap();

  const plugin = {
    id: "github",
    label: "GitHub",
    messageSelector: constants.GITHUB_MESSAGE_SELECTOR,
    messageContextSelector: ".TimelineItem, .js-comment-container, .timeline-comment, .timeline-comment-group",
    toolbarPlacement: "prepend",
    liveUpdates: false,
    matches(location) {
      const parsed = normalizedLocation(location);
      return parsed.hostname === "github.com" && /^\/[^/]+\/[^/]+\/(issues|pull)\/\d+\/?$/.test(parsed.pathname);
    },
    messageElements(document) {
      return [...document.querySelectorAll(constants.GITHUB_MESSAGE_SELECTOR)]
        .filter(element => !element.parentElement || !element.parentElement.closest(".markdown-body"))
        .filter(element => element.textContent.trim());
    },
    messageFromElement(element, index) {
      const container = element.closest(".js-comment-container, .timeline-comment, .timeline-comment-group");
      const stable = element.closest('[id^="issuecomment-"], [id^="discussion_r"], [id^="discussioncomment-"], [id^="pullrequestreview-"], [id^="issue-"]');
      // A body replacement should retain its comment identity. When a permalink
      // ID is absent, a surviving single-body container can supply that identity.
      const singleBodyContainer = container && [...container.querySelectorAll(constants.GITHUB_MESSAGE_SELECTOR)]
        .filter(body => !body.parentElement?.closest(".markdown-body")).length === 1 ? container : null;
      element.dataset.localTtsMessageId = stable
        ? `local-tts-github-${stable.id}`
        : element.dataset.localTtsMessageId || (singleBodyContainer && containerMessageIds.get(singleBodyContainer)) || `local-tts-github-${Date.now()}-${index}`;
      if (singleBodyContainer) containerMessageIds.set(singleBodyContainer, element.dataset.localTtsMessageId);
      const author = githubCommentAuthor(element);
      return {
        id: element.dataset.localTtsMessageId,
        pluginId: "github",
        role: "assistant",
        element,
        index,
        label: author ? `GitHub comment by ${author}` : `GitHub comment ${index + 1}`
      };
    },
    includeRole() {
      return true;
    },
    extractSegments(root, context = {}) {
      return domExtraction.extractDomSegments(root, context, this.hooks);
    },
    highlightBoundarySelector(codeBehavior) {
      return codeBehavior === "include" ? constants.SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR : `pre, ${constants.SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR}`;
    },
    isIssuePage(location) {
      const parsed = normalizedLocation(location);
      return parsed.hostname === "github.com" && /^\/[^/]+\/[^/]+\/issues\/\d+\/?$/.test(parsed.pathname);
    },
    isPullPage(location) {
      const parsed = normalizedLocation(location);
      return parsed.hostname === "github.com" && /^\/[^/]+\/[^/]+\/pull\/\d+\/?$/.test(parsed.pathname);
    },
    pageKey(location) {
      const parsed = normalizedLocation(location);
      return `${this.id}:${parsed.pathname}`;
    },
    hooks: {
      ...domExtraction.defaultHooks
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

  function githubCommentAuthor(element) {
    const container = element.closest(".js-comment-container, .timeline-comment, .timeline-comment-group");
    const author = container && container.querySelector(".author, .author-link, [data-hovercard-type='user']");
    return author ? author.textContent.trim() : "";
  }

  return plugin;
});
