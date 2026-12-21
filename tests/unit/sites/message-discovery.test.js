const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom } = require("../../helpers/env");
const plugin = require("../../../extension/site-plugins/chatgpt");
const github = require("../../../extension/site-plugins/github");

let Controller;
test.before(async () => {
  ({ default: Controller } = await import("../../../extension/message-discovery-controller.mjs"));
});

const DEFAULT_HTML = '<html><body><main><article data-message-id="a" data-message-author-role="assistant"><p>First text.</p></article><article data-message-id="b" data-message-author-role="assistant"><p>Second text.</p></article></main></body></html>';

function setup(t, sitePlugin = plugin, html = DEFAULT_HTML) {
  const { document } = withDom(t, html, {
    url: sitePlugin === github ? "https://github.com/example/project/issues/1" : "https://chatgpt.com/c/test",
    extraGlobals: {
      window: { setTimeout() { return 1; }, clearTimeout() {} },
      MutationObserver: class {
        constructor(callback) { this.callback = callback; this.records = []; }
        observe(target, options) { this.target = target; this.options = options; }
        disconnect() {}
        takeRecords() { return this.records.splice(0); }
      }
    }
  });
  const counts = { scans: 0, toolbars: [], prefetch: 0, extracts: 0, cancelledPreparation: 0 };
  const active = { ...sitePlugin, messageElements(doc) { counts.scans++; return sitePlugin.messageElements(doc); } };
  const state = { messages: [], queue: [], optionsReady: true, catalog: {}, options: {} };
  const noop = () => {};
  const controller = new Controller({
    state,
    activePlugin: () => active,
    currentPageKind: () => (sitePlugin === github ? "github" : "chatgpt"),
    ensureOptionsAndCatalog: async () => {},
    stopPlayback: noop,
    cancelPreemptivePrepare: () => counts.cancelledPreparation++,
    clearAudioCache: noop,
    clearMessageToolbars: noop,
    disconnectMessageToolbarResizeObserver: noop,
    syncPageVisibility: noop,
    setStatus: noop,
    ensureMessageToolbar: message => counts.toolbars.push(message.id),
    syncMessageToolbars: noop,
    schedulePreemptivePrepare: () => counts.prefetch++
  });
  controller.observeMessages();
  controller.scanMessages();
  const extract = (message, options = {}) => controller.segmentsForMessage(
    message,
    options.codeBehavior || "include",
    options,
    () => {
      counts.extracts++;
      return sitePlugin.extractSegments(message.element, { codeBehavior: options.codeBehavior || "include" });
    }
  );
  return { document, controller, state, counts, extract };
}

const textEdit = node => ({ type: "characterData", target: node });
const childEdit = (target, addedNodes = [], removedNodes = []) => ({ type: "childList", target, addedNodes, removedNodes });

test("streaming edits and new messages cancel preparation immediately until text settles", t => {
  const { document, controller, state, counts } = setup(t);
  const text = state.messages[0].element.querySelector("p").firstChild;
  assert.equal(counts.prefetch, 1);
  for (let i = 0; i < 4; i++) {
    text.nodeValue += " more";
    controller.handleMutations([textEdit(text)]);
    assert.equal(counts.cancelledPreparation, i + 1);
    assert.equal(counts.prefetch, 1, "streaming must not restart preparation");
  }
  controller.flushChanges();
  assert.equal(counts.prefetch, 2, "settled text may be prepared again");

  const added = document.createElement("article");
  added.setAttribute("data-message-author-role", "assistant");
  added.textContent = "New response";
  document.querySelector("main").append(added);
  controller.handleMutations([childEdit(added.parentNode, [added])]);
  assert.equal(counts.cancelledPreparation, 5);
  assert.equal(counts.prefetch, 2);
});

test("ChatGPT search-unit attributes drive discovery, virtualized remounts, and content exclusions", t => {
  const { document, controller, state, extract } = setup(t, plugin, `<html><body><main>
    <div id="pending"><p>Streaming text.</p></div>
  </main></body></html>`);
  assert.equal(state.messages.length, 0);
  const pending = document.querySelector("#pending");
  pending.setAttribute("data-chatgpt-search-message-ids", "a1 a1");
  pending.setAttribute("data-chatgpt-search-unit-key", "fallback-turn-0:2:assistant");
  state.observer.records.push({ type: "attributes", target: pending, attributeName: "data-chatgpt-search-unit-key", oldValue: null });
  controller.consumeMutations();
  controller.flushChanges();
  const original = state.messages[0];
  assert.equal(original.id, "local-tts-chatgpt-assistant-a1");
  assert.equal(extract(original)[0].text, "Streaming text.");

  // Virtualized remount with the same message ID keeps the message object.
  const replacement = pending.cloneNode(true);
  replacement.setAttribute("data-chatgpt-search-unit-key", "fallback-turn-8:2:assistant");
  pending.replaceWith(replacement);
  controller.handleMutations([childEdit(document.querySelector("main"), [replacement], [pending])]);
  controller.flushChanges();
  assert.equal(state.messages[0], original);
  assert.equal(original.element, replacement);

  // Content-exclusion attributes invalidate cached speech without text mutations.
  const content = replacement.querySelector("p");
  for (const name of plugin.messageContentAttributes) {
    assert.ok(state.observer.options.attributeFilter.includes(name));
    content.setAttribute(name, "");
    state.observer.records.push({ type: "attributes", target: content, attributeName: name, oldValue: null });
    assert.deepEqual(extract(original), [], `${name} should hide cached content`);
    content.removeAttribute(name);
    state.observer.records.push({ type: "attributes", target: content, attributeName: name, oldValue: "" });
    assert.equal(extract(original)[0].text, "Streaming text.", `${name} removal should restore content`);
  }

  // Changing or removing the identity attribute creates a new identity without mutating the old object.
  replacement.setAttribute("data-chatgpt-search-message-ids", "a2 a2");
  state.observer.records.push({ type: "attributes", target: replacement, attributeName: "data-chatgpt-search-message-ids", oldValue: "a1 a1" });
  controller.consumeMutations();
  controller.flushChanges();
  assert.equal(state.messages[0].id, "local-tts-chatgpt-assistant-a2");
  assert.equal(original.id, "local-tts-chatgpt-assistant-a1");

  replacement.removeAttribute("data-chatgpt-search-unit-key");
  state.observer.records.push({ type: "attributes", target: replacement, attributeName: "data-chatgpt-search-unit-key", oldValue: "fallback-turn-8:2:assistant" });
  controller.consumeMutations();
  controller.flushChanges();
  assert.equal(state.messages.length, 0);
});

test("edits invalidate only the affected message and refresh replaced source nodes without full rediscovery", t => {
  const { controller, state, counts, extract } = setup(t);
  const [first, second] = state.messages;
  const firstSegments = extract(first);
  const oldSecond = extract(second);

  second.element.querySelector("p").firstChild.nodeValue = "Second edited text.";
  state.observer.records.push(textEdit(second.element.querySelector("p").firstChild));
  const changed = extract(second);
  assert.notEqual(changed, oldSecond);
  assert.equal(changed[0].text, "Second edited text.");
  assert.equal(extract(first), firstSegments);
  controller.flushChanges();
  assert.equal(counts.scans, 1);

  // Equal text inside replacement DOM nodes must still refresh concrete source spans.
  const removed = first.element.firstChild;
  first.element.innerHTML = "<p>First text.</p>";
  controller.handleMutations([childEdit(first.element, [first.element.firstChild], [removed])]);
  const refreshed = extract(first);
  assert.equal(refreshed[0].text, firstSegments[0].text);
  assert.notEqual(refreshed[0].sourceWords[0][0].node, firstSegments[0].sourceWords[0][0].node);
});

test("adding, removing, replacing roots, and changing root IDs keep membership and caches consistent", t => {
  const { document, controller, state, extract } = setup(t);
  const first = state.messages[0];
  const oldFirst = extract(first);

  const added = document.createElement("article");
  added.setAttribute("data-message-author-role", "assistant");
  added.setAttribute("data-message-id", "c");
  added.textContent = "Third";
  document.querySelector("main").append(added);
  controller.handleMutations([childEdit(added.parentNode, [added])]);
  controller.flushChanges();
  assert.equal(state.messages.length, 3);
  assert.equal(state.messages[0], first);

  const parent = added.parentNode;
  added.remove();
  controller.handleMutations([childEdit(parent, [], [added])]);
  controller.flushChanges();
  assert.equal(state.messages.length, 2);

  // Replacing a root with the same ID keeps identity and invalidates its snapshot.
  const originalEl = first.element;
  const replacementEl = originalEl.cloneNode(true);
  originalEl.replaceWith(replacementEl);
  controller.handleMutations([childEdit(document.querySelector("main"), [replacementEl], [originalEl])]);
  controller.flushChanges();
  assert.equal(state.messages[0], first);
  assert.equal(first.element, replacementEl);
  assert.notEqual(extract(first), oldFirst);

  // Changing the ID on the same root gives it a distinct message object and cache.
  replacementEl.setAttribute("data-message-id", "new");
  controller.handleMutations([{ type: "attributes", target: replacementEl, attributeName: "data-message-id", oldValue: "a" }]);
  controller.flushChanges();
  const next = state.messages[0];
  assert.notEqual(next, first);
  const cached = extract(next);
  const node = next.element.querySelector("p").firstChild;
  node.nodeValue = "New message text.";
  controller.handleMutations([textEdit(node)]);
  assert.notEqual(extract(next), cached);
});

test("extension-owned DOM edits do not invalidate text, while host edits and toolbar removals still take effect", t => {
  const { document, controller, state, counts } = setup(t);
  const message = state.messages[0];

  // Extension toolbar insertion and highlight classes are ignored.
  const toolbar = document.createElement("div");
  toolbar.className = "local-tts-message-toolbar";
  message.element.append(toolbar);
  controller.handleMutations([childEdit(message.element, [toolbar])]);
  message.element.classList.add("local-tts-active-message");
  controller.handleMutations([{ type: "attributes", target: message.element, attributeName: "class", oldValue: "" }]);
  controller.flushChanges();
  assert.equal(message.sourceRevision, 0);

  // Known extension-owned toolbar removals do not trigger repairs.
  controller.mutateExtensionDom(() => {
    toolbar.remove();
    state.observer.records.push(childEdit(message.element, [], [toolbar]));
  });
  controller.refreshMessages();
  assert.equal(counts.toolbars.length, 2);

  // Host removal of a toolbar repairs it without rediscovering all messages.
  const ensure = controller.ensureMessageToolbar;
  controller.ensureMessageToolbar = current => {
    ensure(current);
    if (!current.element.querySelector(".local-tts-message-toolbar")) {
      const next = document.createElement("div");
      next.className = "local-tts-message-toolbar";
      current.element.append(next);
    }
  };
  controller.ensureMessageToolbar(message);
  const repaired = message.element.querySelector(".local-tts-message-toolbar");
  repaired.remove();
  controller.handleMutations([childEdit(message.element, [], [repaired])]);
  controller.refreshMessages();
  assert.ok(message.element.querySelector(".local-tts-message-toolbar"));
  assert.equal(counts.scans, 1);

  // Nested mutateExtensionDom preserves earlier host records while discarding its own.
  const revBeforeScope = message.sourceRevision;
  const node = message.element.querySelector("p").firstChild;
  state.observer.records.push(textEdit(node));
  controller.mutateExtensionDom(() => {
    state.observer.records.push(childEdit(message.element, [node]));
    controller.mutateExtensionDom(() => state.observer.records.push(textEdit(node)));
  });
  controller.consumeMutations();
  controller.flushChanges();
  assert.equal(message.sourceRevision, revBeforeScope + 1);

  // Host edits inside word wrappers still invalidate the message.
  const span = document.createElement("span");
  span.className = "local-tts-word";
  span.textContent = "edited";
  message.element.querySelector("p").append(span);
  controller.handleMutations([textEdit(span.firstChild)]);
  assert.equal(message.sourceRevision, revBeforeScope + 2);
});

test("inherited visibility changes and moving messages into or out of hidden containers invalidate caches", t => {
  const { document, controller, state, extract } = setup(t);
  const message = state.messages[0];
  const visible = extract(message);
  assert.ok(visible.length);

  // Ancestor hidden attribute invalidates descendants.
  const main = document.querySelector("main");
  main.setAttribute("hidden", "");
  controller.handleMutations([{ type: "attributes", target: main, attributeName: "hidden", oldValue: null }]);
  assert.deepEqual(extract(message), []);
  main.removeAttribute("hidden");
  controller.handleMutations([{ type: "attributes", target: main, attributeName: "hidden", oldValue: "" }]);
  assert.equal(extract(message)[0].text, visible[0].text);

  // Document-element inert attribute is observed too.
  document.documentElement.setAttribute("inert", "");
  state.observer.records.push({ type: "attributes", target: document.documentElement, attributeName: "inert", oldValue: null });
  assert.deepEqual(extract(message), []);
  document.documentElement.removeAttribute("inert");
  state.observer.records.push({ type: "attributes", target: document.documentElement, attributeName: "inert", oldValue: "" });
  assert.equal(extract(message)[0].text, visible[0].text);

  // Moving either a message or its container into/out of a hidden container updates visibility.
  for (const moveContainer of [false, true]) {
    const hidden = document.createElement("section");
    hidden.setAttribute("hidden", "");
    document.body.append(hidden);
    const moved = moveContainer ? message.element.parentNode : message.element;
    const originalParent = moved.parentNode;
    hidden.append(moved);
    controller.handleMutations([childEdit(originalParent, [], [moved]), childEdit(hidden, [moved])]);
    controller.flushChanges();
    assert.deepEqual(extract(message), []);
    originalParent.append(moved);
    controller.handleMutations([childEdit(hidden, [], [moved]), childEdit(originalParent, [moved])]);
    controller.flushChanges();
    assert.equal(extract(message)[0].text, visible[0].text);
  }
});

test("extraction options, semantic table/heading attributes, and style or viewport changes invalidate snapshots", t => {
  const { document, controller, state, extract, counts } = setup(
    t,
    plugin,
    '<html><head><style>.body {white-space:normal}</style></head><body><article data-message-author-role="assistant"><p class="body">First\nsecond</p></article></body></html>'
  );
  const message = state.messages[0];

  // Changed extraction options bypass cached snapshot.
  const included = extract(message);
  assert.equal(extract(message), included);
  assert.notEqual(extract(message, { codeBehavior: "skip" }), included);

  // Stylesheet edits, insertion/removal, load events, and viewport changes invalidate snapshots without rescanning.
  let whiteSpace = "normal";
  document.defaultView.getComputedStyle = () => ({ whiteSpace });
  t.after(() => { delete document.defaultView.getComputedStyle; });
  assert.equal(extract(message)[0].text, "First second");
  whiteSpace = "pre-wrap";
  const style = document.querySelector("style");
  style.firstChild.nodeValue = ".body {white-space:pre-wrap}";
  controller.handleMutations([textEdit(style.firstChild)]);
  controller.refreshMessages();
  assert.equal(extract(message)[0].text, "First\nsecond");

  let previous = extract(message);
  const extraStyle = document.createElement("style");
  extraStyle.textContent = "p { white-space:normal }";
  document.head.append(extraStyle);
  controller.handleMutations([childEdit(document.head, [extraStyle])]);
  assert.notEqual(extract(message), previous);
  previous = extract(message);
  extraStyle.remove();
  controller.handleMutations([childEdit(document.head, [], [extraStyle])]);
  assert.notEqual(extract(message), previous);
  previous = extract(message);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  controller.onStylesheetLoad({ target: link });
  assert.notEqual(extract(message), previous);
  previous = extract(message);
  controller.onViewportChange();
  assert.notEqual(extract(message), previous);
  assert.equal(counts.scans, 1);

  // Table scope and heading aria-level attributes are observed extraction inputs.
  message.element.innerHTML = "<table><tr><th>State</th><th>Count</th></tr><tr><td>Ready</td><td>2</td></tr></table>";
  const beforeTable = extract(message);
  const cell = message.element.querySelector("th");
  cell.setAttribute("scope", "row");
  controller.handleMutations([{ type: "attributes", target: cell, attributeName: "scope", oldValue: null }]);
  assert.notEqual(extract(message)[0].text, beforeTable[0].text);

  message.element.innerHTML = '<p>Intro.</p><div role="heading" aria-level="2">Sources</div><p>source text</p><div role="heading" aria-level="3">Next section</div><p>Readable text.</p>';
  controller.handleMutations([childEdit(message.element, [...message.element.childNodes])]);
  assert.equal(extract(message).some(segment => segment.text?.includes("Readable")), false);
  const heading = message.element.querySelector('[aria-level="3"]');
  heading.setAttribute("aria-level", "2");
  controller.handleMutations([{ type: "attributes", target: heading, attributeName: "aria-level", oldValue: "3" }]);
  assert.equal(extract(message).some(segment => segment.text?.includes("Readable")), true);
});

test("GitHub discovers empty bodies once text arrives and updates toolbars on timeline sibling changes", t => {
  for (const initial of ["", " "]) {
    const { document, controller, state } = setup(t, github, `<html><body><main><div class="markdown-body">${initial}</div></main></body></html>`);
    assert.equal(state.messages.length, 0);
    const root = document.querySelector(".markdown-body");
    if (initial) {
      root.firstChild.nodeValue = "New comment";
      controller.handleMutations([textEdit(root.firstChild)]);
    } else {
      const paragraph = document.createElement("p");
      paragraph.textContent = "New comment";
      root.append(paragraph);
      controller.handleMutations([childEdit(root, [paragraph])]);
    }
    controller.flushChanges();
    assert.equal(state.messages.length, 1);
  }

  // A previously excluded empty body is rediscovered when text returns.
  const restored = setup(t, github, '<html><body><div class="markdown-body">First.</div><div class="markdown-body">Other.</div></body></html>');
  const firstRoot = restored.state.messages[0].element;
  firstRoot.textContent = "";
  restored.controller.scanMessages();
  assert.equal(restored.state.messages.length, 1);
  firstRoot.textContent = "Restored.";
  restored.controller.handleMutations([childEdit(firstRoot, [firstRoot.firstChild])]);
  restored.controller.refreshMessages();
  assert.equal(restored.state.messages.length, 2);
  assert.equal(restored.state.messages[0].element, firstRoot);

  // Timeline sibling edits refresh only the affected toolbar without rescanning.
  const timelineCase = setup(t, github, '<html><body><div class="TimelineItem"><div class="markdown-body">Comment.</div></div></body></html>');
  const message = timelineCase.state.messages[0];
  const timeline = timelineCase.document.querySelector(".TimelineItem");
  const avatar = timelineCase.document.createElement("div");
  avatar.className = "TimelineItem-avatar";
  timeline.prepend(avatar);
  timelineCase.controller.handleMutations([childEdit(timeline, [avatar])]);
  timelineCase.controller.flushChanges();
  assert.equal(timelineCase.counts.scans, 1);
  assert.deepEqual(timelineCase.counts.toolbars, [message.id, message.id]);
});
