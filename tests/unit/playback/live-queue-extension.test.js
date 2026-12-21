const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom } = require("../../helpers/env");

require("../../../extension/core/reader-core");
const chatgptPlugin = require("../../../extension/site-plugins/chatgpt");

test("temporary ChatGPT identity reconnects to replacement DOM with a stable ID", async () => {
  const { default: Queue } = await import("../../../extension/reader-queue.mjs");
  const { default: Live } = await import("../../../extension/live-queue-extension.mjs");
  const old = { id: "local-tts-temporary-0", role: "assistant", index: 0, element: { dataset: {} } };
  const replacement = { id: "local-tts-chatgpt-assistant-stable", role: "assistant", index: 0, element: { dataset: {} } };
  const buildQueue = messages => Queue.fromMessages(messages, { extractSegments: () => [{ type: "text", text: "Same streamed message." }] });
  const queuePlan = buildQueue([old]);
  const state = { messages: [replacement], queuePlan, queue: queuePlan.items };
  const live = new Live({ state, activePlugin: () => chatgptPlugin, buildQueue });
  const found = live.findLiveMessageForQueuedMessage(old, queuePlan.items[0].messageWordEndIndex);
  assert.equal(found.id, "local-tts-chatgpt-assistant-stable");
  assert.equal(queuePlan.items[0].message, replacement);
  assert.equal(found.element, replacement.element);
  assert.equal(queuePlan.reconcilePendingMessage(0, buildQueue([found])).status, "unchanged");
  assert.equal(queuePlan.items[0].message.element, replacement.element);
});

test("an edit to the consumed prefix during tail waiting stops with a restart reason", async () => {
  const { default: Queue } = await import("../../../extension/reader-queue.mjs");
  const { default: Live } = await import("../../../extension/live-queue-extension.mjs");
  const message = { id: "local-tts-chatgpt-assistant-stable", role: "assistant", index: 0 };
  let text = "Old sentence.";
  const buildQueue = messages => Queue.fromMessages(messages, { extractSegments: () => [{ type: "text", text }] });
  const queuePlan = buildQueue([message]);
  const state = { messages: [message], queuePlan, queue: queuePlan.items, queueRunId: 1 };
  let status = "";
  const live = new Live({
    state,
    activePlugin: () => chatgptPlugin,
    buildQueue,
    includeRole: () => true,
    scanMessages() {},
    stopPlayback(value) { status = value; state.queueRunId++; }
  });
  text = "Edited sentence. More words.";
  assert.equal(live.extendQueueFromLiveMessage(1), false);
  assert.match(status, /Restart this message/);
  assert.equal(state.queueRunId, 2);
});

test("replacing a nested response ID refreshes identity and rejects old live-tail continuation", async t => {
  const { default: Controller } = await import("../../../extension/message-discovery-controller.mjs");
  const { default: Live } = await import("../../../extension/live-queue-extension.mjs");
  withDom(t, '<html><body><article data-message-author-role="assistant"><div data-message-id="a"><p>Same prefix.</p></div></article></body></html>', {
    url: "https://chatgpt.com/c/test",
    extraGlobals: {
      window: { setTimeout() { return 1; }, clearTimeout() {} },
      MutationObserver: class {
        constructor(callback) { this.callback = callback; this.records = []; }
        observe() {}
        disconnect() {}
        takeRecords() { return this.records.splice(0); }
      }
    }
  });
  const state = { messages: [], queue: [], optionsReady: true, catalog: {}, options: {} };
  const noop = () => {};
  const controller = new Controller({
    state,
    activePlugin: () => chatgptPlugin,
    currentPageKind: () => "chatgpt",
    ensureOptionsAndCatalog: async () => {},
    stopPlayback: noop,
    cancelPreemptivePrepare: noop,
    clearAudioCache: noop,
    clearMessageToolbars: noop,
    disconnectMessageToolbarResizeObserver: noop,
    syncPageVisibility: noop,
    setStatus: noop,
    ensureMessageToolbar: noop,
    syncMessageToolbars: noop,
    schedulePreemptivePrepare: noop
  });
  controller.observeMessages();
  controller.scanMessages();

  const queued = state.messages[0];
  state.queue = [{ type: "speech", message: queued }];
  const live = new Live({ state, activePlugin: () => chatgptPlugin, includeRole: () => true });
  const root = queued.element;
  const old = root.firstChild;
  root.innerHTML = '<div data-message-id="b"><p>Same prefix. Different continuation.</p></div>';
  controller.handleMutations([{ type: "childList", target: root, addedNodes: [root.firstChild], removedNodes: [old] }]);
  controller.refreshMessages();

  assert.match(state.messages[0].id, /-b$/);
  assert.match(queued.id, /-a$/);
  assert.equal(live.shouldWaitForLiveQueueExtension(), false);
  assert.equal(live.findLiveMessageForQueuedMessage(queued, 2), null);
});
