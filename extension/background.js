import "./config.js";
import { createBackgroundRouter } from "./background-router.mjs";

const router = createBackgroundRouter();

const readCommands = [
  { id: "read-selection", title: "Read selection", context: "selection" },
  { id: "read-page", title: "Read this page", context: "page" }
];
const loadingDocuments = new Set();

chrome.runtime.onInstalled.addListener(() => {
  const audioFrame = chrome.runtime.getManifest().web_accessible_resources.find(group => group.resources.includes("audio-frame.html"));
  for (const { id, title, context } of readCommands) {
    chrome.contextMenus.create({ id, title, contexts: [context], documentUrlPatterns: audioFrame.matches });
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const command = readCommands.find(({ id }) => id === info.menuItemId);
  if (!command || !Number.isInteger(tab?.id)) return;
  const frameId = info.frameId ?? 0;
  const url = frameId ? info.frameUrl : info.pageUrl;
  readDocument(tab.id, frameId, command.context, url).catch(() => {
    // Chrome can deny access to protected pages or cross-origin subframes.
    // Never redirect a frame's request to the top document or log its text.
    console.warn("Local TTS could not access the selected document.");
  });
});

async function readDocument(tabId, frameId, kind, clickedUrl) {
  // Capture the request in the isolated world before loading anything. Only
  // a boolean crosses back to the service worker, never the DOM or its text.
  function needsReader(kind, clickedUrl) {
    if (clickedUrl && clickedUrl !== location.href) return false;
    const request = { kind, url: location.href };
    if (kind === "selection") {
      const selection = document.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed || document.activeElement?.matches("input, textarea, select")) return false;
      request.range = selection.getRangeAt(0).cloneRange();
    } else if (document.contentType !== "text/html") {
      return false;
    }
    if (globalThis.LocalTtsReadRequest) {
      globalThis.LocalTtsReadRequest(request);
      return false;
    }
    globalThis.LocalTtsPendingRequest = request;
    return true;
  }
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] }, func: needsReader, args: [kind, clickedUrl ?? null], injectImmediately: true
  });
  // A second click during injection replaces the pending request in that
  // document. Let the first injection consume it, and allow retry on failure.
  if (!frame?.result || loadingDocuments.has(frame.documentId)) return;
  loadingDocuments.add(frame.documentId);
  try {
    await loadReader(tabId, frame.documentId);
  } finally {
    loadingDocuments.delete(frame.documentId);
  }
}

async function loadReader(tabId, documentId) {
  // Pin subsequent operations to the same document, even across navigation.
  const target = { tabId, documentIds: [documentId] };
  const reader = chrome.runtime.getManifest().content_scripts.find(script => script.js.includes("content.js"));
  await chrome.scripting.insertCSS({ target, files: reader.css });
  // Stop at the shared reader. Only Chrome's manifest injection may start
  // automatic discovery in an eligible top-level document.
  const files = reader.js.slice(0, reader.js.indexOf("content.js") + 1);
  await chrome.scripting.executeScript({ target, files, injectImmediately: true });
}

if (chrome.action && chrome.action.onClicked) {
  chrome.action.onClicked.addListener(router.onActionClicked);
}

chrome.runtime.onMessage.addListener(router.onMessage);
chrome.storage.onChanged.addListener(router.onStorageChanged);
