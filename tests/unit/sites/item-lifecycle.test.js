const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { withDom } = require("../../helpers/env");
const sites = require("../../helpers/site-fixtures");
require("../../../extension/config.js");
const { pluginForLocation } = require("../../../extension/site-plugins");

let Discovery, Toolbar, Queue, Live;
test.before(async () => {
  ({ default: Discovery } = await import("../../../extension/message-discovery-controller.mjs"));
  ({ default: Toolbar } = await import("../../../extension/message-toolbar-controller.mjs"));
  ({ default: Queue } = await import("../../../extension/reader-queue.mjs"));
  ({ default: Live } = await import("../../../extension/live-queue-extension.mjs"));
});

function setup(t, url, html) {
  const events = {};
  const getComputedStyle = ({ style }) => Object.create(style, {
    overflowX: { value: style.overflowX || "visible" }
  });
  const { document } = withDom(t, html, {
    url,
    extraGlobals: {
      getComputedStyle,
      window: {
        getComputedStyle,
        setTimeout: () => 1, clearTimeout() {},
        requestAnimationFrame(callback) { callback(); return 0; },
        navigation: { addEventListener(name, callback) { events[name] = callback; } }
      },
      MutationObserver: class {
        observe(target, options) { this.attributes = options.attributeFilter; }
        disconnect() {}
        takeRecords() { return []; }
      }
    }
  });
  // Linkedom has no layout. Record which text the toolbar actually measures
  // so every fixture can compare it to the original first spoken word.
  const anchors = new Map();
  document.createRange = () => ({
    setStart(node, offset) { this.start = { node, offset }; },
    setEnd() {},
    getClientRects() {
      anchors.set(this.start.node.parentElement.closest("[data-local-tts-message-id]"), this.start);
      return [{ left: 100, right: 110, top: 40, bottom: 60, width: 10, height: 20 }];
    },
    detach() {}
  });
  const activePlugin = () => pluginForLocation(location);
  const state = {
    optionsReady: true, options: { includeAssistant: true, includeUser: true },
    messages: [], queue: [], queueRunId: 1, audioWarning: {}, catalog: {}
  };
  const clicked = [];
  const toolbar = new Toolbar({ state, pluginForMessage: activePlugin, readSingleMessage: id => clicked.push(id) });
  const controller = new Discovery({
    state, activePlugin, currentPageKind: () => activePlugin().id,
    stopPlayback() { state.queueRunId++; state.queue = []; },
    cancelPreemptivePrepare() {}, clearAudioCache() {}, syncPageVisibility() {}, schedulePreemptivePrepare() {},
    ensureMessageToolbar: message => toolbar.ensureMessageToolbar(message),
    clearMessageToolbars: () => toolbar.clearMessageToolbars(),
    syncMessageToolbars: () => toolbar.syncMessageToolbars(),
    disconnectMessageToolbarResizeObserver() {}
  });
  controller.observeMessages();
  controller.scanMessages();
  const buildQueue = messages => Queue.fromMessages(messages, {
    extractSegments: message => activePlugin().extractSegments(message.element)
  });
  const live = new Live({
    state, activePlugin, buildQueue, scanMessages: () => controller.refreshMessages(),
    includeRole: role => activePlugin().includeRole(role, state.options),
    debugLog() {}, messageLabel: message => message.label
  });
  function queue(message) {
    state.queuePlan = buildQueue([message]);
    state.queue = state.queuePlan.items;
  }
  function change(record) {
    controller.handleMutations([record]);
    controller.flushChanges();
  }
  return { document, state, controller, clicked, live, change, queue, events, anchors };
}

const buttons = ".local-tts-message-button";
const children = (target, addedNodes, removedNodes) => ({ type: "childList", target, addedNodes, removedNodes });

for (const fixture of sites) {
  test(fixture.label + " aligns one working control to each item's first word and limits streaming to the latest reply", t => {
    const html = readFileSync(path.join(__dirname, "../../fixtures/sites", fixture.id + ".html"), "utf8");
    const { document, state, controller, live, queue, clicked, anchors } = setup(t, fixture.url, html);
    controller.scanMessages();
    assert.equal(document.querySelectorAll(buttons).length, fixture.messages.length);
    for (const [index, message] of state.messages.entries()) {
      assert.equal(message.index, index);
      const button = message.element.querySelector(buttons);
      assert.equal(button.parentElement.parentElement, message.element);
      assert.equal(button.parentElement.hidden, false);
      if (fixture.id === "reddit") assert.equal(button.parentElement.slot, "title");
      assert.equal(button.getAttribute("aria-label"), "Play this " + (fixture.item || "message"));
      button.click();
      assert.equal(clicked.at(-1), message.id);
      queue(message);
      assert.equal(live.shouldWaitForLiveQueueExtension(), fixture.chat && index === 1);
      const segments = pluginForLocation(fixture.url).extractSegments(message.element);
      assert.equal(segments.map(segment => segment.text).join("\n"), fixture.messages[index]);
      const first = segments[0].sourceWords[0][0];
      const anchor = anchors.get(message.element);
      assert.ok(anchor?.node === first.node, "Play must measure the first spoken text node");
      assert.equal(anchor.offset, first.startOffset);
    }
    if (!fixture.chat) return;
    const plugin = pluginForLocation(fixture.url);
    const last = state.messages.at(-1);
    const lastWord = plugin.extractSegments(last.element).at(-1).sourceWords.at(-1).at(-1).node;
    const length = state.queue.length;
    lastWord.nodeValue += " Another sentence.";
    controller.handleMutations([{ type: "characterData", target: lastWord }]);
    assert.ok(live.extendQueueFromLiveMessage(1));
    assert.deepEqual(state.queue.slice(length).map(item => item.text), ["Another sentence."]);
    assert.equal(live.extendQueueFromLiveMessage(1), false);
  });
}

test("Play skips a sources section and follows the code preference in the next answer block", t => {
  const { document, state, controller, anchors } = setup(t, "https://claude.ai/chat/demo", `<html><body>
    <div data-testid="assistant-message">
      <div class="standard-markdown"><h3>Sources</h3><p>Research notes</p></div>
      <div class="standard-markdown">
        <pre><span>Shell</span><code style="white-space:pre">Python\ncount = 1</code></pre>
        <p id="answer">  \u200b\u200eExplanation.</p>
      </div>
    </div></body></html>`);
  for (const [codeBehavior, selector, offset] of [["include", "code", 7], ["skip", "#answer", 4]]) {
    state.options.codeBehavior = codeBehavior;
    controller.scanMessages();
    const anchor = anchors.get(state.messages[0].element);
    assert.equal(anchor.node, document.querySelector(selector).firstChild);
    assert.equal(anchor.offset, offset);
    assert.equal(document.querySelectorAll(buttons).length, 1);
  }
});

test("Outlook treats a heading inside a layout table as email content", t => {
  const { document, state, anchors } = setup(t, "https://outlook.live.com/mail/0/inbox/", `<html><body>
    <div id="UniqueMessageBody1">
      <table><tr><td><h2>References</h2></td></tr><tr><td>Contact Alex at reception.</td></tr></table>
      <p>A spare key is available.</p>
    </div></body></html>`);
  const { element } = state.messages[0];
  const segments = pluginForLocation(location).extractSegments(element);
  assert.match(segments[0].text, /Contact Alex/);
  assert.equal(segments.at(-1).text, "A spare key is available.");
  assert.equal(element.querySelector(buttons).parentElement.hidden, false);
  assert.equal(anchors.get(element).node, document.querySelector("h2").firstChild);
});

test("Play leaves collapsed messages closed and still fits a short expanded line", t => {
  const { state, controller } = setup(t, "https://outlook.live.com/mail/0/inbox/", `<html><body>
    <div id="UniqueMessageBody1" style="overflow-y:hidden"><p>Visitor information.</p></div>
    </body></html>`);
  const { element } = state.messages[0];
  const toolbar = element.querySelector(buttons).parentElement;
  let height;
  Object.defineProperty(element, "clientHeight", { get: () => height });
  Object.defineProperty(toolbar, "offsetHeight", { value: 28 });
  for (height of [0, 20, 0, 60]) {
    controller.scanMessages();
    assert.equal(toolbar.hidden, height === 0);
    assert.equal(element.classList.contains("local-tts-message-min-height"), height === 20);
  }
});

test("Reddit keeps Play in a named slot as a post title arrives and disappears", t => {
  const { document, state, change, anchors } = setup(t, "https://www.reddit.com/r/space/", `<html><body>
    <shreddit-post post-id="t3_sky">
      <div slot="credit-bar">r/space</div>
      <div slot="text-body">Watch the sky.</div>
    </shreddit-post></body></html>`);
  const { element } = state.messages[0];
  const body = element.querySelector('[slot="text-body"]');
  const button = element.querySelector(buttons);
  function checkSlot(first) {
    assert.equal(element.querySelectorAll(buttons).length, 1);
    assert.equal(element.querySelector(buttons), button);
    assert.equal(button.parentElement.slot, first.slot);
    assert.equal(anchors.get(element).node, first.firstChild);
    const roots = pluginForLocation(location).readableBodies(element).roots;
    assert.ok(!roots.includes(button.parentElement));
  }
  checkSlot(body);
  const title = document.createElement("a");
  title.slot = "title";
  title.textContent = "Meteor shower";
  element.append(title);
  change(children(element, [title], []));
  checkSlot(title);
  title.hidden = true;
  change({ type: "attributes", target: title, attributeName: "hidden", oldValue: null });
  checkSlot(body);
  title.hidden = false;
  change({ type: "attributes", target: title, attributeName: "hidden", oldValue: "" });
  checkSlot(title);
  title.remove();
  change(children(element, [], [title]));
  checkSlot(body);
});

test("late comment text, a cloned comment and a recycled ID all keep a single listener", t => {
  const { document, state, clicked, change, anchors } = setup(t, "https://www.youtube.com/watch?v=demo",
    '<html><body><ytd-comment-view-model comment-id="a"><div id="content-text"></div></ytd-comment-view-model></body></html>');
  assert.equal(state.messages.length, 0);
  const body = document.querySelector("#content-text");
  body.textContent = "Now available.";
  change(children(body, [body.firstChild], []));
  const { element, id } = state.messages[0];
  assert.equal(anchors.get(element).node, body.firstChild);
  const clone = element.cloneNode(true);
  element.replaceWith(clone);
  change(children(clone.parentElement, [clone], [element]));
  assert.equal(element.querySelector(buttons), null);
  assert.equal(anchors.get(clone).node, clone.querySelector("#content-text").firstChild);
  assert.equal(document.querySelectorAll(buttons).length, 1);
  document.querySelector(buttons).click();
  assert.deepEqual(clicked, [id]);
  clone.setAttribute("comment-id", "b");
  change({ type: "attributes", target: clone, attributeName: "comment-id", oldValue: "a" });
  assert.equal(document.querySelectorAll(buttons).length, 1);
  assert.notEqual(state.messages[0].id, id);
  document.querySelector(buttons).click();
  assert.deepEqual(clicked, [id, state.messages[0].id]);
});

test("X queues one article through its last word and keeps its own status identity", t => {
  for (const [title, body] of [
    ['class="font-article"', 'class="x-article-body"'],
    ['data-testid="twitterArticleTitle"', 'data-testid="twitterArticleRichTextView"']
  ]) {
    const { document, state, queue } = setup(t, "https://x.com/sky/status/32", `<html><body>
      <article>
        <h1 ${title}>A night walk</h1>
        <div ${body}>
          <p class="whitespace-pre-wrap" dir="auto">Meet at dusk.<br><br>Bring a torch.</p>
          <p>Follow the <a href="/park/status/77">trail map</a>.</p>
          <figure><img alt=""></figure>
          <p id="closing">Return before midnight.</p>
        </div>
        <a href="/sky/status/32">Today</a>
        <div class="whitespace-pre-wrap" dir="auto">About the author.</div>
      </article></body></html>`);
    assert.equal(document.querySelectorAll(buttons).length, 1);
    const [message] = state.messages;
    assert.equal(message.id, "local-tts-x-item-id-32");
    queue(message);
    const last = state.queue.at(-1);
    assert.equal(last.text, "Return before midnight.");
    assert.ok(last.messageSourceWords.at(-1)[0].node === document.querySelector("#closing").firstChild);
    assert.ok(state.queuePlan.itemForMessageWord(message, last.messageWordCount - 1).item === last);
  }
});

test("X sentence highlights stop at the headline and leave the byline unpainted", async t => {
  const { default: Highlighter } = await import("../../../extension/message-highlighter.mjs");
  const { document, state, queue } = setup(t, "https://x.com/sky/status/32", `<html><body>
    <article data-tweet-id="32">
      <h1 class="font-article">Night walk</h1>
      <div>By Sky Watch</div>
      <div class="x-article-body"><p>Bring a torch. Meet at dusk.</p></div>
    </article></body></html>`);
  const [message] = state.messages;
  queue(message);
  // Linkedom lacks the CSS Highlight API. Record the native range endpoints.
  window.CSS = { highlights: new Map() };
  window.Highlight = class extends Set {
    constructor(...ranges) { super(ranges); }
  };
  document.createRange = () => ({
    commonAncestorContainer: message.element, intersectsNode: () => false,
    setStartAfter() {}, setStartBefore(node) { this.start = node; },
    setEndBefore(node) { this.before = node; }, setEndAfter(node) { this.after = node; }
  });
  const highlighter = new Highlighter({
    state, pluginForMessage: () => pluginForLocation(location), sentenceHighlightName: "sentence"
  });
  highlighter.prepareMessageHighlight(state.queue[0]);
  state.currentMessage = message;
  highlighter.setActiveWord(message, 0);
  const [title] = window.CSS.highlights.get("sentence");
  assert.ok(title.after === message.wordSpans[1], "the highlight must end after the last headline word");
  highlighter.setActiveWord(message, 2);
  const [body] = window.CSS.highlights.get("sentence");
  assert.ok(body.start === message.wordSpans[2]);
  assert.ok(body.before === message.wordSpans[5], "keep punctuation between sentences within a body");
  highlighter.clearActiveHighlight();
});

test("X waits for the thread before showing Play on a single post", t => {
  const post = `<article class="flex flex-col gap-1">
    <div class="text-lead whitespace-pre-wrap" dir="auto">A post in a thread.</div>
    <a href="/park/status/22">Today</a>
  </article>`;
  const { document, state, change, clicked } = setup(t, "https://x.com/park/status/22", `<html><body>
    <main class="mx-auto w-full max-w-[var(--x-timeline-max-width,600px)]">
      <div>${post}</div>
      <div data-href="/park/status/23">
        <article role="none"><div><a href="/ridge">Ridge reposted</a></div>
          <article role="none"><div class="whitespace-pre-wrap" dir="auto">A temporary repost.</div></article>
        </article>
      </div>
      <div><div role="status"><div class="motion-safe:x-skeleton-shimmer"></div></div></div>
    </main></body></html>`);
  assert.equal(document.querySelectorAll(buttons).length, 0);
  const main = document.querySelector("main");
  const preview = main.firstElementChild;
  const replacement = preview.cloneNode(true);
  preview.replaceWith(replacement);
  change(children(main, [replacement], [preview]));
  assert.equal(document.querySelectorAll(buttons).length, 0);

  // X may keep the article when clearing the skeleton or remount it in
  // a timeline row. Only the settled article should have a control.
  const skeleton = main.lastElementChild;
  skeleton.hidden = true;
  change({ type: "attributes", target: skeleton, attributeName: "hidden", oldValue: null });
  assert.equal(document.querySelectorAll(buttons).length, 2);
  skeleton.hidden = false;
  change({ type: "attributes", target: skeleton, attributeName: "hidden", oldValue: "" });
  assert.equal(document.querySelectorAll(buttons).length, 0);
  main.children[1].remove();
  skeleton.remove();
  change(children(main, [], [skeleton]));
  assert.equal(document.querySelectorAll(buttons).length, 1);
  const id = state.messages[0].id;
  const row = document.createElement("li");
  row.innerHTML = `<div data-navigation-stop>${post}</div>`;
  replacement.replaceWith(row);
  change(children(main, [row], [replacement]));
  assert.equal(document.querySelectorAll(buttons).length, 1);
  row.querySelector(buttons).click();
  assert.deepEqual(clicked, [id]);
});

test("X keeps reading the original post while an unmarked quote loads its status link", t => {
  const { document, state, change } = setup(t, "https://x.com/home", `<html><body>
    <div role="article" data-href="/park/status/26">
      <article role="none">
        <div class="whitespace-pre-wrap" dir="auto"><a href="https://example.com">Read more</a></div>
        <article role="none"><div class="x-avatar"></div><div class="whitespace-pre-wrap" dir="auto">An embedded quote.</div></article>
      </article>
    </div>
    <div role="article" data-href="/park/status/30">
      <article role="none"><div><a href="/park">Park<svg aria-label="Verified"></svg></a><span>@park</span></div>
        <article role="none"><div class="whitespace-pre-wrap" dir="auto">Quote only.</div></article>
      </article>
    </div></body></html>`);
  const quote = document.querySelector("article article");
  assert.equal(document.querySelectorAll(buttons).length, 1);
  assert.ok(state.messages[0].element === quote.parentElement);
  quote.setAttribute("data-tweet-id", "27");
  change({ type: "attributes", target: quote, attributeName: "data-tweet-id", oldValue: null });
  assert.equal(document.querySelectorAll(buttons).length, 1);
  assert.ok(state.messages[0].element === quote.parentElement);
});

test("X reads the post when a styled attribution links only the account name or has no link", t => {
  const { document, state } = setup(t, "https://x.com/home", `<html><body>
    ${repostRow(1, "city").replace("<div><a", '<div class="whitespace-pre-wrap" dir="auto"><a')}
    ${repostRow(2).replace("<div><a >Park news</a>", '<div class="whitespace-pre-wrap" dir="auto">Ridge')}
    ${repostRow(3, "park").replace("Park news</a> reposted", "Rose Hill Park reposted</a>")}
    </body></html>`);
  assert.equal(document.querySelectorAll(buttons).length, 3);
  assert.deepEqual(state.messages.map(message => pluginForLocation(location).extractSegments(message.element)[0].text),
    ["The park is open.", "The park is open.", "The park is open."]);
});

test("X never exposes styled repost attribution while the row and its timestamp disagree", t => {
  const html = readFileSync(path.join(__dirname, "../../fixtures/sites/x.html"), "utf8");
  const { document, state, change } = setup(t, "https://x.com/home", html);
  const row = document.querySelector('[data-href="/trails/status/24"]');
  row.setAttribute("data-href", "/trails/status/58");
  change({ type: "attributes", target: row, attributeName: "data-href", oldValue: "/trails/status/24" });
  assert.equal(row.querySelectorAll(buttons).length, 0);
  const timestamp = row.querySelector('a[href*="/status/24"]');
  row.querySelector(".whitespace-pre-wrap").textContent = "@park reposted";
  timestamp.removeAttribute("href");
  change({ type: "attributes", target: timestamp, attributeName: "href", oldValue: "/trails/status/24" });
  assert.equal(row.querySelectorAll(buttons).length, 1);
  const current = state.messages.find(message => row.contains(message.element));
  assert.ok(current.element === row.querySelector("article article"));
  assert.equal(pluginForLocation(location).extractSegments(current.element)[0].text, "The ridge trail is open again.");
});

test("X keeps separate controls for the same status reposted by different accounts", t => {
  const repostBy = (handle, href) => `<div role="article" data-href="/park/status/22">
    <article role="none">
      <div>${href ? `<a href="${href}">${handle}</a>` : handle} reposted</div>
      <article role="none"><div dir="auto" class="whitespace-pre-wrap">Park news.</div></article>
    </article>
  </div>`;
  const { document, state, change, clicked, queue, live } = setup(t, "https://x.com/home", `<html><body>
    <div role="article" data-href="/park/status/22">
      <article role="none"><div dir="auto" class="whitespace-pre-wrap">Park news.</div></article>
    </div>
    ${repostBy("city", "https://x.com/city")}${repostBy("trails", "https://x.com/trails/?ref=home")}
    ${repostBy("park")}${repostBy("ridge")}
  </body></html>`);
  const [original, repost, other, park, ridge] = state.messages;
  assert.equal(document.querySelectorAll(buttons).length, 5);
  assert.notEqual(park.id, ridge.id);
  const row = repost.element.closest("[data-href]");
  const profile = row.querySelector("a");
  profile.setAttribute("href", "/city");
  change({ type: "attributes", target: profile, attributeName: "href", oldValue: "https://x.com/city" });
  assert.equal(state.messages[1].id, repost.id);
  row.querySelector(buttons).click();
  assert.deepEqual(clicked, [repost.id]);
  queue(repost);
  assert.deepEqual(state.queue.map(item => item.text), ["Park news."]);
  row.setAttribute("data-href", "/park/status/23");
  change({ type: "attributes", target: row, attributeName: "data-href", oldValue: "/park/status/22" });
  assert.equal(state.messages[0].id, original.id);
  assert.notEqual(state.messages[1].id, repost.id);
  assert.equal(state.messages[2].id, other.id);
  assert.equal(state.messages[3].id, park.id);
  assert.equal(state.messages[4].id, ridge.id);
  assert.equal(row.querySelectorAll(buttons).length, 1);
  row.querySelector(buttons).click();
  assert.deepEqual(clicked, [repost.id, state.messages[1].id]);

  // Loading the profile link must not stop playback, but a new status
  // with the same opening words must never inherit the current reading.
  queue(park);
  function remount(node) {
    const parent = node.parentElement;
    const copy = node.cloneNode(true);
    node.replaceWith(copy);
    change(children(parent, [copy], [node]));
    return copy;
  }
  const replacement = remount(park.element);
  assert.equal(live.findLiveMessageForQueuedMessage(park, 1)?.element, replacement);
  const label = park.element.previousElementSibling;
  const link = document.createElement("a");
  link.setAttribute("href", "/park");
  label.append(link);
  change(children(label, [link], []));
  assert.equal(live.findLiveMessageForQueuedMessage(park, 1), park);
  const parkRow = remount(park.element.closest("[data-href]"));
  assert.equal(live.findLiveMessageForQueuedMessage(park, 1)?.element, parkRow.querySelector("article article"));
  parkRow.setAttribute("data-href", "/park/status/24");
  change({ type: "attributes", target: parkRow, attributeName: "data-href", oldValue: "/park/status/22" });
  assert.equal(live.findLiveMessageForQueuedMessage(park, 1), null);
  queue(ridge);
  const ridgeRow = ridge.element.closest("[data-href]");
  ridgeRow.setAttribute("data-href", "/park/status/25");
  change({ type: "attributes", target: ridgeRow, attributeName: "data-href", oldValue: "/park/status/22" });
  assert.equal(live.findLiveMessageForQueuedMessage(ridge, 1), null);
});

function repostRow(index, handle) {
  return `<div role="article" data-index="${index}" data-href="/park/status/33">
    <article role="none">
      <div><a ${handle ? `href="/${handle}"` : ""}>Park news</a> reposted</div>
      <article role="none"><div dir="auto" class="whitespace-pre-wrap">The park is open.</div></article>
    </article>
  </div>`;
}

test("X retains the identity of a repost whose text temporarily disappears", t => {
  const { document, state, change } = setup(t, "https://x.com/home",
    `<html><body>${repostRow(1, "city")}</body></html>`);
  const [original] = state.messages;
  const body = document.querySelector(".whitespace-pre-wrap");
  const text = body.firstChild;
  text.remove();
  change(children(body, [], [text]));
  assert.equal(state.messages.length, 0);
  body.append(text);
  change(children(body, [text], []));
  assert.equal(state.messages[0].id, original.id);
  const profile = document.querySelector("a");
  profile.setAttribute("href", "/other");
  change({ type: "attributes", target: profile, attributeName: "href", oldValue: "/city" });
  assert.notEqual(state.messages[0].id, original.id);
});

test("X follows a directly linked repost into a readable replacement while the old copy empties", t => {
  const direct = (index, account) => repostRow(index, account).replace("<div><a", "<a").replace("reposted</div>", "reposted");
  const { document, state, change, queue, live } = setup(t, "https://x.com/home",
    `<html><body>${direct(1, "city")}${direct(2, "trails")}</body></html>`);
  const [playing, other] = state.messages;
  queue(playing);
  const old = document.body.firstElementChild;
  old.querySelector(".whitespace-pre-wrap").textContent = "";
  const previous = document.body.lastElementChild;
  const template = document.createElement("div");
  template.innerHTML = direct(1, "trails") + direct(2, "city");
  const added = [...template.children];
  previous.replaceWith(...added);
  change(children(document.body, added, [previous]));
  assert.deepEqual(state.messages.map(message => message.id), [other.id, playing.id]);
  assert.equal(old.querySelectorAll(buttons).length, 0);
  assert.ok(live.findLiveMessageForQueuedMessage(playing, 1)?.element === added[1].querySelector("article article"));
});

test("X retains the playing row when its first profile link matches a disappearing duplicate", t => {
  const { document, state, change, queue, live } = setup(t, "https://x.com/home",
    `<html><body>${repostRow(1, "city")}${repostRow(2)}</body></html>`);
  const [removed, surviving] = document.body.children;
  const playing = state.messages[1];
  queue(playing);
  surviving.querySelector("a").setAttribute("href", "/city");
  removed.remove();
  change(children(document.body, [], [removed]));
  assert.deepEqual(state.messages.map(message => message.id), [playing.id]);
  assert.ok(live.findLiveMessageForQueuedMessage(playing, 1)?.element === surviving.querySelector("article article"));
});

test("X keeps the playing copy of a repeated account's repost through reordering and removal", t => {
  const { document, state, change, queue, live } = setup(t, "https://x.com/home",
    `<html><body>${repostRow(1, "city")}${repostRow(2, "city")}</body></html>`);
  const second = document.body.children[1];
  const [other, playing] = state.messages;
  queue(playing);
  document.body.prepend(second);
  change(children(document.body, [second], [second]));
  assert.deepEqual(state.messages.map(message => message.id), [playing.id, other.id]);
  assert.ok(live.findLiveMessageForQueuedMessage(playing, 1)?.element === second.querySelector("article article"));
  const copies = [...document.body.children];
  document.body.innerHTML = repostRow(1, "city") + repostRow(2, "city");
  change(children(document.body, [...document.body.children], copies));
  assert.deepEqual(state.messages.map(message => message.id), [other.id, playing.id]);
  const removed = document.body.firstElementChild;
  removed.remove();
  change(children(document.body, [], [removed]));
  assert.deepEqual(state.messages.map(message => message.id), [playing.id]);
  assert.equal(document.querySelectorAll(buttons).length, 1);

  // A new linked copy must not take over a surviving row that has
  // temporarily lost its profile link.
  const surviving = document.body.firstElementChild;
  surviving.querySelector("a").removeAttribute("href");
  const template = document.createElement("div");
  template.innerHTML = repostRow(3, "city");
  const added = template.firstElementChild;
  document.body.prepend(added);
  change(children(document.body, [added], []));
  assert.equal(document.querySelectorAll(buttons).length, 2);
  assert.equal(state.messages[1].id, playing.id);
  assert.ok(live.findLiveMessageForQueuedMessage(playing, 1)?.element === surviving.querySelector("article article"));
});

test("X preserves an unchanged duplicate when the other two reposts swap", t => {
  const { document, state, change } = setup(t, "https://x.com/home",
    `<html><body>${repostRow(1, "city")}${repostRow(2, "city")}${repostRow(3, "trails")}</body></html>`);
  const [first, second, third] = state.messages;
  const old = [...document.body.children];
  document.body.innerHTML = repostRow(1, "city") + repostRow(2, "trails") + repostRow(3, "city");
  change(children(document.body, [...document.body.children], old));
  assert.deepEqual(state.messages.map(message => message.id), [first.id, third.id, second.id]);
});

test("X reserves the playing account's control before matching reordered reposts by position", t => {
  const { document, state, change, queue, clicked, live } = setup(t, "https://x.com/home",
    `<html><body>${repostRow(1, "city")}${repostRow(2, "trails")}</body></html>`);
  const [city, trails] = state.messages;
  queue(trails);
  const old = [...document.body.children];
  document.body.innerHTML = repostRow(1) + repostRow(2, "city");
  const [first, second] = document.body.children;
  change(children(document.body, [first, second], old));
  assert.equal(document.querySelectorAll(buttons).length, 2);
  assert.equal(state.messages[0].id, trails.id);
  assert.ok(live.findLiveMessageForQueuedMessage(trails, 1)?.element === first.querySelector("article article"));
  assert.equal(state.messages[1].id, city.id);
  assert.ok(live.findLiveMessageForQueuedMessage(city, 1)?.element === second.querySelector("article article"));
  const link = first.querySelector("a");
  link.setAttribute("href", "/trails");
  change({ type: "attributes", target: link, attributeName: "href", oldValue: null });
  first.querySelector(buttons).click();
  second.querySelector(buttons).click();
  assert.deepEqual(clicked, [trails.id, city.id]);
  assert.ok(live.findLiveMessageForQueuedMessage(trails, 1)?.element === first.querySelector("article article"));

  // X can do the same swap without replacing either row.
  const cityLink = second.querySelector("a");
  cityLink.removeAttribute("href");
  link.setAttribute("href", "/city");
  change({ type: "attributes", target: link, attributeName: "href", oldValue: "/trails" });
  assert.deepEqual(state.messages.map(message => message.id), [city.id, trails.id]);
  cityLink.setAttribute("href", "/trails");
  change({ type: "attributes", target: cityLink, attributeName: "href", oldValue: null });
  assert.ok(live.findLiveMessageForQueuedMessage(trails, 1)?.element === second.querySelector("article article"));
});

test("X corrects provisional repost positions as reordered accounts load one at a time", t => {
  const { document, state, change, queue, live } = setup(t, "https://x.com/home",
    `<html><body>${repostRow(1, "city")}${repostRow(2, "trails")}</body></html>`);
  const [city, trails] = state.messages;
  queue(city);
  const old = [...document.body.children];
  document.body.innerHTML = repostRow(1) + repostRow(2);
  const [first, second] = document.body.children;
  change(children(document.body, [first, second], old));
  assert.deepEqual(state.messages.map(message => message.id), [city.id, trails.id]);
  for (const [row, handle] of [[second, "city"], [first, "trails"]]) {
    const link = row.querySelector("a");
    link.setAttribute("href", "/" + handle);
    change({ type: "attributes", target: link, attributeName: "href", oldValue: null });
    assert.deepEqual(state.messages.map(message => message.id), [trails.id, city.id]);
    assert.ok(live.findLiveMessageForQueuedMessage(city, 1)?.element === second.querySelector("article article"));
  }
});

test("X keeps playing a remounted repost while its attribution link loads", t => {
  const { document, state, change, queue, clicked, live } = setup(t, "https://x.com/home",
    `<html><body>${repostRow(1)}${repostRow(2, "trails")}</body></html>`);
  const [playing, other] = state.messages;
  const id = playing.id;
  queue(playing);
  const checkPlaying = replacement => {
    assert.deepEqual(state.messages.map(message => message.id), [id, other.id]);
    assert.equal(document.querySelectorAll(buttons).length, 2);
    assert.equal(live.findLiveMessageForQueuedMessage(playing, 1)?.element, replacement.querySelector("article article"));
    replacement.querySelector(buttons).click();
    assert.equal(clicked.at(-1), id);
  };
  // Use fresh site markup, without extension markers or event listeners.
  function remount(handle, both = false) {
    const previous = [...document.body.children].slice(0, both ? 2 : 1);
    const template = document.createElement("div");
    template.innerHTML = repostRow(1, handle) + (both ? repostRow(2) : "");
    const added = [...template.children];
    previous.forEach((element, index) => element.replaceWith(added[index]));
    change(children(document.body, added, previous));
    const replacement = added[0];
    checkPlaying(replacement);
    return replacement;
  }
  // The account may first appear on the replacement itself, or a link
  // that was already present can disappear while the next copy loads.
  remount("city");
  const replacement = remount();
  const profile = replacement.querySelector("a");
  profile.setAttribute("href", "/city");
  change({ type: "attributes", target: profile, attributeName: "href", oldValue: null });
  checkPlaying(replacement);
  remount("city");
  // The result must be independent of which row was remounted last.
  remount(null, true);
  remount(null, true);

  // A new repost further down the timeline can have the same original
  // author and text. Its missing profile is not evidence it's the old row.
  const old = document.body.firstElementChild;
  const template = document.createElement("div");
  template.innerHTML = repostRow(20);
  const later = template.firstElementChild;
  old.replaceWith(later);
  change(children(document.body, [later], [old]));
  const laterId = state.messages[0].id;
  assert.notEqual(laterId, id);
  assert.equal(live.findLiveMessageForQueuedMessage(playing, 1), null);
  const laterMessage = state.messages[0];
  queue(laterMessage);
  later.setAttribute("data-index", "21");
  change({ type: "attributes", target: later, attributeName: "data-index", oldValue: "20" });
  assert.equal(state.messages[0].id, laterId);
  assert.equal(live.findLiveMessageForQueuedMessage(laterMessage, 1), laterMessage);
  // The account we saw earlier returns. Playback started on this new
  // row before its handle was known, so its current ID takes priority.
  later.querySelector("a").setAttribute("href", "/city");
  change({ type: "attributes", target: later.querySelector("a"), attributeName: "href", oldValue: null });
  assert.equal(state.messages[0].id, laterId);
  template.innerHTML = repostRow(21, "city");
  const linked = template.firstElementChild;
  later.replaceWith(linked);
  change(children(document.body, [linked], [later]));
  assert.equal(state.messages[0].id, laterId);
  assert.equal(live.findLiveMessageForQueuedMessage(laterMessage, 1), laterMessage);
});

test("X moves the existing control to the visible copy of the post when the layout changes", t => {
  const { document, state, change, clicked, anchors } = setup(t, "https://x.com/home", `<html><body>
    <article data-testid="tweet">
      <header>Author · 1h</header>
      <div data-testid="tweetText" style="display:none">Same post</div>
      <div data-testid="tweetText">Same post</div>
      <footer><div role="group"><button>Reply</button></div></footer>
    </article></body></html>`);
  const post = state.messages[0];
  const [compact, expanded] = document.querySelectorAll('[data-testid="tweetText"]');
  const button = document.querySelector(buttons);
  function checkButton(copy) {
    assert.equal(document.querySelectorAll(buttons).length, 1);
    assert.equal(document.querySelector(buttons), button);
    assert.equal(anchors.get(post.element).node, copy.firstChild);
    button.click();
  }
  checkButton(expanded);
  for (const visible of [compact, expanded]) {
    const oldValue = compact.getAttribute("style");
    compact.style.display = visible === compact ? "block" : "none";
    expanded.style.display = visible === expanded ? "block" : "none";
    change({ type: "attributes", target: compact, attributeName: "style", oldValue });
    checkButton(visible);
  }
  assert.deepEqual(clicked, [post.id, post.id, post.id]);
});

test("ancestor-dependent roots track removal, restored visibility and loss of the chat container", t => {
  const { document, state, change } = setup(t, "https://www.openevidence.com/ask/demo",
    '<html><body><main class="brandable--wrapper"><article data-answer-id="a">Answer</article><article data-answer-id="a">Answer</article></main></body></html>');
  const main = document.querySelector("main");
  assert.equal(state.messages.length, 1);
  assert.equal(document.querySelectorAll(buttons).length, 1);
  const first = state.messages[0].element;
  first.remove();
  change(children(main, [], [first]));
  assert.equal(state.messages[0].element, main.firstElementChild);
  main.hidden = true;
  change({ type: "attributes", target: main, attributeName: "hidden", oldValue: null });
  assert.equal(document.querySelectorAll(buttons).length, 0);
  main.hidden = false;
  change({ type: "attributes", target: main, attributeName: "hidden", oldValue: "" });
  assert.equal(document.querySelectorAll(buttons).length, 1);
  main.className = "unrelated";
  change({ type: "attributes", target: main, attributeName: "class", oldValue: "brandable--wrapper" });
  assert.equal(state.messages.length, 0);
  assert.equal(document.querySelectorAll(buttons).length, 0);
});

test("X discovers late post text and tracks a recycled timeline wrapper without a timestamp", t => {
  const { document, state, change, queue, clicked, live } = setup(t, "https://x.com/home", `<html><body>
    <div role="link" data-href="/park/status/900">
      <article role="none"><div dir="auto" class="whitespace-pre-wrap"></div></article>
    </div></body></html>`);
  const wrapper = document.querySelector("[data-href]");
  const body = wrapper.querySelector(".whitespace-pre-wrap");
  assert.ok(state.observer.attributes.includes("data-href"));
  assert.equal(state.messages.length, 0);
  body.textContent = "Evening.";
  change(children(body, [body.firstChild], []));
  const original = state.messages[0];
  assert.equal(original.id, "local-tts-x-item-id-900");
  queue(original);
  wrapper.setAttribute("data-href", "/park/status/901");
  change({ type: "attributes", target: wrapper, attributeName: "data-href", oldValue: "/park/status/900" });
  assert.equal(live.findLiveMessageForQueuedMessage(original, 1), null);
  assert.equal(document.querySelectorAll(buttons).length, 1);
  document.querySelector(buttons).click();
  assert.deepEqual(clicked, ["local-tts-x-item-id-901"]);
});

test("X changes routes without a DOM mutation and replaces the observer, controls and queue", t => {
  const { document, state, queue, events } = setup(t, "https://x.com/home", `<html><body>
    <article data-testid="tweet"><div data-testid="tweetText">Ordinary post</div></article>
    <div data-testid="grokResponse">Conversation only.</div></body></html>`);
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].pluginId, "x");
  queue(state.messages[0]);
  location.href = "https://x.com/i/grok?conversation=a";
  events.currententrychange();
  assert.equal(state.queue.length, 0);
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].pluginId, "grok-x");
  assert.ok(state.observer.attributes.includes("data-response-id"));
  assert.equal(document.querySelectorAll(buttons).length, 1);
  assert.equal(document.querySelector("article").querySelector(buttons), null);
  queue(state.messages[0]);
  location.search = "?conversation=b";
  events.currententrychange();
  assert.equal(state.queue.length, 0);
  location.pathname = "/home";
  events.currententrychange();
  assert.equal(state.messages[0].pluginId, "x");
  assert.equal(document.querySelectorAll(buttons).length, 1);
});

test("recycling an anonymous chat or email node cannot switch the queued speech to unrelated content", t => {
  for (const [url, markup] of [
    ["https://outlook.live.com/mail/inbox", '<div id="UniqueMessageBody">Original message.</div>'],
    ["https://www.perplexity.ai/session/a", '<div data-testid="answer">Original message.</div>']
  ]) {
    const { state, live, queue, change } = setup(t, url, "<html><body>" + markup + "</body></html>");
    const message = state.messages[0];
    queue(message);
    const end = state.queue[0].messageWordEndIndex;
    const text = [...message.element.childNodes].find(node => node.nodeType === 3);
    text.nodeValue = "Original message. More text.";
    change({ type: "characterData", target: text });
    assert.equal(live.findLiveMessageForQueuedMessage(message, end), message);
    text.nodeValue = "Completely different.";
    change({ type: "characterData", target: text });
    assert.equal(live.findLiveMessageForQueuedMessage(message, end), null);
  }
});
