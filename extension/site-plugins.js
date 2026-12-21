(function initSitePlugins(root, factory) {
  const constants = root.LocalTtsSitePluginConstants || (typeof require === "function" ? require("./site-plugins/constants") : null);
  const domExtraction = root.LocalTtsDomExtraction || (typeof require === "function" ? require("./site-plugins/dom-extraction") : null);
  const tableNarration = root.LocalTtsTableNarration || (typeof require === "function" ? require("./site-plugins/table-narration") : null);
  const chatGptPlugin = root.LocalTtsChatGptPlugin || (typeof require === "function" ? require("./site-plugins/chatgpt") : null);
  const githubPlugin = root.LocalTtsGithubPlugin || (typeof require === "function" ? require("./site-plugins/github") : null);
  const createItemPlugins = root.LocalTtsCreateItemPlugins || (typeof require === "function" ? require("./site-plugins/per-item") : null);
  const api = factory(constants, domExtraction, tableNarration, chatGptPlugin, githubPlugin, createItemPlugins);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsSitePlugins = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (constants, domExtraction, tableNarration, chatGptPlugin, githubPlugin, createItemPlugins) => {
  for (const [name, moduleApi] of Object.entries({ constants, domExtraction, tableNarration, chatGptPlugin, githubPlugin, createItemPlugins })) {
    if (!moduleApi) {
      throw new Error(`Local TTS site plugin dependency is missing: ${name}`);
    }
  }

  const unsupportedPlugin = {
    id: "unsupported",
    label: "Unsupported page",
    toolbarPlacement: "append",
    liveUpdates: false,
    matches() {
      return false;
    },
    messageElements() {
      return [];
    },
    messageFromElement() {
      return null;
    },
    includeRole() {
      return false;
    },
    extractSegments() {
      return [];
    },
    highlightBoundarySelector() {
      return constants.SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR;
    },
    pageKey(location) {
      const parsed = normalizedLocation(location);
      return `${this.id}:${parsed.hostname}${parsed.pathname}`;
    },
    hooks: {
      ...domExtraction.defaultHooks
    }
  };

  const plugins = [githubPlugin, chatGptPlugin, ...createItemPlugins(constants, domExtraction)];

  function pluginForLocation(location) {
    const url = normalizedLocation(location);
    return plugins.find(plugin => plugin.matches(url)) || unsupportedPlugin;
  }

  function normalizedLocation(location) {
    if (location && location.href) {
      return new URL(location.href);
    }
    if (typeof location === "string") {
      return new URL(location);
    }
    return new URL("https://unsupported.local/");
  }

  return {
    plugins,
    unsupportedPlugin,
    pluginForLocation,
    constants,
    domExtraction,
    tableNarration
  };
});
