const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom } = require("../../helpers/env");

require("../../../extension/config.js");
const { pluginForLocation } = require("../../../extension/site-plugins");

let MessageToolbarController;

test.before(async () => {
  ({ default: MessageToolbarController } = await import("../../../extension/message-toolbar-controller.mjs"));
});

test("GitHub PR toolbar is placed under the timeline avatar instead of inside the avatar link", t => {
  const { document } = withDom(t, `<!doctype html><html><body>
    <div class="TimelineItem">
      <a class="TimelineItem-avatar circle" href="/octocat">
        <img class="avatar avatar-user" width="40" height="40" alt="@octocat">
      </a>
      <div class="TimelineItem-body">
        <div class="comment-body markdown-body js-comment-body">Pull request body</div>
      </div>
    </div>
  </body></html>`, { url: "https://github.com/octocat/hello-world/pull/1" });

  const state = {
    messages: [],
    options: { codeBehavior: "skip" },
    audioWarning: { muted: false, reason: "" }
  };
  const messageElement = document.querySelector(".markdown-body");
  messageElement.dataset.localTtsMessageId = "message-1";
  const message = { id: "message-1", element: messageElement };
  const controller = new MessageToolbarController({
    state,
    pluginForMessage() {
      return {
        toolbarPlacement: "prepend",
        isIssuePage: () => false,
        isPullPage: () => true
      };
    },
    readSingleMessage() {},
    sendMessage() {}
  });

  controller.ensureMessageToolbar(message);

  const timelineItem = document.querySelector(".TimelineItem");
  const avatar = document.querySelector(".TimelineItem-avatar");
  const toolbar = document.querySelector(".local-tts-message-toolbar");
  assert.equal(toolbar.parentElement, timelineItem);
  assert.equal(avatar.contains(toolbar), false);
  assert.equal(messageElement.contains(toolbar), false);
  assert.equal(toolbar.classList.contains("local-tts-github-pr-avatar-toolbar"), true);
  assert.equal(timelineItem.classList.contains("local-tts-github-pr-message-host"), true);
  assert.equal(toolbar.hidden, false);
});

test("Gemini lines up Play across right-aligned prompts and replies without moving the bubble", t => {
  const { document } = withDom(t, `<html><body>
    <div class="conversation-container" id="turn-1">
      <user-query><div class="query-text"><p class="query-text-line" aria-hidden="true">Why?</p></div></user-query>
      <model-response><message-content><p>Here is why.</p></message-content></model-response>
    </div>
  </body></html>`, {
    url: "https://gemini.google.com/app/demo",
    extraGlobals: {
      window: { requestAnimationFrame: () => 1 },
      getComputedStyle: () => ({ position: "relative", overflowX: "visible" })
    }
  });
  const plugin = pluginForLocation(location);
  const messages = plugin.messageElements(document).map((el, i) => plugin.messageFromElement(el, i));
  const controller = new MessageToolbarController({ state: { messages, options: {}, audioWarning: {} }, pluginForMessage: () => plugin });
  // The prompt row and response paragraph share a column. The response
  // host spans the viewport, while the prompt text hugs its right edge.
  let column = 428, promptOffset = 570;
  const [prompt, reply] = messages.map(({ element }) => element);
  prompt.getBoundingClientRect = () => ({ left: column, width: 708 });
  const line = prompt.querySelector("p");
  document.createRange = () => ({
    setStart(node) { this.block = node.parentElement; }, setEnd() {}, detach() {},
    getClientRects() {
      const padding = parseFloat(this.block.style.getPropertyValue("--local-tts-message-padding")) || 0;
      const user = this.block === line;
      return [{ left: column + (user ? promptOffset : 0) + padding, top: user ? 92 : 192, width: 10, height: 24 }];
    }
  });
  const [question, answer] = messages.map(message => {
    controller.ensureMessageToolbar(message);
    const toolbar = message.element.querySelector(".local-tts-message-toolbar");
    toolbar.getBoundingClientRect = () => ({
      left: (message.element === reply ? 0 : column) + (parseFloat(toolbar.style.left) || 0),
      top: parseFloat(toolbar.style.top) || 0, width: 28, height: 28
    });
    return toolbar;
  });
  for (const [start, offset, expected] of [[428, 570, 392], [428, 80, 392], [12, 80, 4]]) {
    column = start;
    promptOffset = offset;
    controller.updateMessageToolbarPositions();
    assert.equal(question.getBoundingClientRect().left, expected);
    assert.equal(answer.getBoundingClientRect().left, expected);
    assert.equal(question.style.top, "90px");
    assert.equal(answer.style.top, "190px");
    assert.equal(line.classList.contains("local-tts-message-inset"), false);
  }
});

test("X centers Play below the author photo without moving the post text", t => {
  const { document } = withDom(t, `<html><body>
    <div role="article" data-href="/park/status/22">
      <article role="none">
        <img alt="">
        <a href="/park"><div class="x-avatar"></div></a>
        <div class="whitespace-pre-wrap" dir="auto">Hello world.</div>
      </article>
    </div>
  </body></html>`, {
    url: "https://x.com/home",
    extraGlobals: {
      window: { requestAnimationFrame(callback) { callback(); return 0; } },
      getComputedStyle: ({ style, classList }) => ({
        position: classList.contains("relative") ? "relative" : "static",
        overflowX: "visible", overflowY: style.overflowY || "visible", paddingTop: style.paddingTop
      })
    }
  });
  const plugin = pluginForLocation(location);
  const article = document.querySelector("article");
  const avatar = article.querySelector(".x-avatar");
  const body = article.querySelector(".whitespace-pre-wrap");
  const message = plugin.messageFromElement(article, 0);
  const controller = new MessageToolbarController({
    state: { messages: [message], options: {}, audioWarning: {} },
    pluginForMessage: () => plugin
  });
  // The text starts 48px from the card edge, 22px below the author's name.
  let scale = 1, lineX = 48, lineY = 22;
  const rect = (x, y, w, h) => ({
    left: 100 + x * scale, top: 70 + y * scale, width: w * scale, height: h * scale,
    right: 100 + (x + w) * scale, bottom: 70 + (y + h) * scale
  });
  let height = 74;
  Object.defineProperties(article, { clientHeight: { get: () => height }, clientTop: { value: 0 }, clientLeft: { value: 0 } });
  article.getBoundingClientRect = () => rect(0, 0, 360, height);
  article.querySelector("img").getBoundingClientRect = () => rect(16, -20, 16, 16);
  avatar.getBoundingClientRect = () => rect(0, 0, 40, 40);
  document.createRange = () => ({
    setStart() {}, setEnd() {}, detach() {},
    getClientRects: () => {
      const padding = parseFloat(body.style.getPropertyValue("--local-tts-message-padding")) || 0;
      return [rect(lineX + padding, lineY, 10, 20)];
    }
  });
  controller.ensureMessageToolbar(message);
  const toolbar = article.querySelector(".local-tts-message-toolbar");
  assert.ok(toolbar.querySelector("button > .local-tts-audio-warning"), "the mute badge must not widen the toolbar");
  Object.defineProperties(toolbar, { offsetWidth: { value: 28 }, offsetHeight: { value: 28 } });
  toolbar.getBoundingClientRect = () => rect(parseFloat(toolbar.style.left), parseFloat(toolbar.style.top), 28, 28);
  for (const zoom of [1, 2, 1]) {
    scale = zoom;
    controller.updateMessageToolbarPositions();
    assert.equal(toolbar.style.left, "6px");
    assert.equal(toolbar.style.top, "44px");
    assert.equal(body.classList.contains("local-tts-message-inset"), false);
    assert.equal(avatar.parentElement.contains(toolbar), false);
    assert.equal(article.classList.contains("local-tts-message-min-height"), false);
  }

  // A single line without actions can be shorter than the photo and Play.
  height = 42;
  for (const overflow of ["hidden", "visible"]) {
    article.style.overflowY = overflow;
    controller.updateMessageToolbarPositions();
    assert.equal(toolbar.style.top, "44px");
    assert.equal(article.style.getPropertyValue("--local-tts-message-min-height"), "72px");
    assert.equal(article.classList.contains("local-tts-message-min-height"), true);
    assert.equal(body.classList.contains("local-tts-message-inset"), false);
  }

  // The expanded post has full-width text beneath the header.
  height = 120;
  lineX = 0;
  lineY = 52;
  controller.updateMessageToolbarPositions();
  assert.equal(article.classList.contains("local-tts-message-min-height"), false);
  assert.ok(!article.style.getPropertyValue("--local-tts-message-min-height"));
  assert.equal(toolbar.style.left, "-36px");
  assert.equal(toolbar.style.top, "48px");
  assert.ok(article.hasAttribute("data-local-tts-item-host"));
  article.classList.add("relative");
  controller.updateMessageToolbarPositions();
  article.className = "flex flex-col gap-1";
  assert.ok(article.hasAttribute("data-local-tts-item-host"), "the button stays relative to the article when X resets classes");

  // The host can expand, but a fixed-height wrapper can still clip Play.
  const row = article.parentElement;
  row.style.overflowY = "hidden";
  row.getBoundingClientRect = () => rect(0, 0, 360, 42);
  lineX = 48;
  lineY = 22;
  controller.updateMessageToolbarPositions();
  assert.equal(toolbar.style.left, "44px");
  assert.equal(toolbar.style.top, "14px");
  assert.ok(toolbar.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom);
  row.style.overflowY = "auto";
  controller.updateMessageToolbarPositions();
  assert.equal(toolbar.style.top, "14px");
  assert.ok(toolbar.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom);
  row.style.paddingTop = "24px";
  row.getBoundingClientRect = () => rect(0, -24, 360, 84);
  controller.updateMessageToolbarPositions();
  assert.equal(toolbar.style.top, "18px");
  assert.ok(toolbar.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom);
  row.style.paddingTop = "0px";
  // The row starts below the visible edge of a scrollable feed. Scrolling
  // alone need not trigger another measurement when it comes into view.
  document.body.style.overflowY = "hidden";
  document.body.getBoundingClientRect = () => rect(0, -400, 360, 400);
  row.getBoundingClientRect = () => rect(0, -400, 360, 400);
  controller.updateMessageToolbarPositions();
  assert.equal(toolbar.style.left, "6px");
  assert.equal(toolbar.style.top, "44px");
  assert.equal(body.classList.contains("local-tts-message-inset"), false);
  document.body.style.overflowY = "visible";
  row.style.overflowY = "visible";

  // A tiny avatar does not guarantee room for the whole button.
  avatar.getBoundingClientRect = () => rect(0, 0, 16, 16);
  lineX = 18;
  lineY = 12;
  controller.updateMessageToolbarPositions();
  assert.equal(body.classList.contains("local-tts-message-inset"), true);
  assert.equal(toolbar.style.left, "20px");

  // A short, centered article headline leaves space on the left, but
  // the cover image fills the row between the avatar and the headline.
  avatar.getBoundingClientRect = () => rect(0, 0, 40, 40);
  height = 280;
  lineX = 120;
  lineY = 200;
  const title = document.createElement("h1");
  title.className = "font-article";
  title.textContent = "Night walk";
  article.insertBefore(title, body);
  body.classList.add("x-article-body");
  controller.updateMessageToolbarPositions();
  assert.equal(toolbar.style.left, "84px");
  assert.equal(toolbar.style.top, "196px");
  assert.equal(title.classList.contains("local-tts-message-inset"), false);
  controller.clearMessageToolbars();
  assert.equal(article.hasAttribute("data-local-tts-item-host"), false);
});

test("Play follows the text, makes room for obstacles and clipping, and restores the site's own spacing", t => {
  const frames = [];
  const { document } = withDom(t, `<html><body>
    <article data-testid="tweet" style="position:absolute">
      <img><header>Author</header><p data-testid="tweetText" style="padding-left:6px">Hello world.</p>
    </article>
  </body></html>`, {
    url: "https://x.com/home",
    extraGlobals: {
      window: { requestAnimationFrame(callback) { return frames.push(callback); } },
      getComputedStyle: ({ style }) => ({
        overflowX: style.overflowX || "visible", position: style.position || "static",
        paddingLeft: style.paddingLeft, direction: style.direction
      })
    }
  });
  const plugin = pluginForLocation(location);
  const article = document.querySelector("article");
  const body = article.querySelector("p");
  const avatar = article.querySelector("img");
  const message = plugin.messageFromElement(article, 0);
  const controller = new MessageToolbarController({
    state: { messages: [message], options: {}, audioWarning: {} },
    pluginForMessage: () => plugin
  });
  controller.ensureMessageToolbar(message);
  controller.ensureMessageToolbar(message);
  assert.equal(frames.length, 1);
  const toolbar = article.querySelector(".local-tts-message-toolbar");
  const padding = () => parseFloat(body.style.getPropertyValue("--local-tts-message-padding") || body.style.paddingLeft);
  // Model an article at (100,50) with the first line centered at y=104.
  let scale = 1;
  article.getBoundingClientRect = () => ({ left: 100 });
  Object.defineProperty(article, "clientLeft", { value: 0 });
  Object.defineProperties(toolbar, { offsetWidth: { value: 28 }, offsetHeight: { value: 28 } });
  toolbar.getBoundingClientRect = () => ({
    left: 100 + scale * (parseFloat(toolbar.style.left) || 0), top: 50 + scale * (parseFloat(toolbar.style.top) || 0),
    width: 28 * scale, height: 28 * scale
  });
  document.createRange = () => ({
    setStart() {}, setEnd() {}, detach() {},
    getClientRects: () => [{ top: 50 + 44 * scale, left: 100 + (padding() - 6) * scale, width: 10 * scale, height: 20 * scale }]
  });
  frames.shift()();
  assert.equal(article.classList.contains("local-tts-message-host"), false, "preserve absolute positioning");
  assert.equal(article.hasAttribute("data-local-tts-item-host"), false);
  assert.equal(toolbar.style.left, "-36px");
  assert.equal(toolbar.style.top, "40px");

  avatar.getBoundingClientRect = () => ({ right: 92, top: 70, bottom: 110 });
  controller.updateMessageToolbarPositions();
  assert.equal(toolbar.style.left, "-4px");
  assert.equal(padding(), 38);

  article.style.overflowX = "hidden";
  for (let i = 0; i < 2; ++i) {
    controller.updateMessageToolbarPositions();
    assert.equal(toolbar.style.left, "4px");
    assert.equal(padding(), 46, "the inset must not accumulate on subsequent frames");
  }
  scale = 2;
  for (let i = 0; i < 2; ++i) {
    controller.updateMessageToolbarPositions();
    assert.equal(toolbar.style.left, "2px");
    assert.equal(toolbar.style.top, "40px");
    assert.equal(padding(), 44);
  }
  scale = 1;
  article.style.overflowX = "visible";
  avatar.remove();
  controller.updateMessageToolbarPositions();
  assert.equal(toolbar.style.left, "-36px");
  assert.equal(padding(), 6);

  article.style.overflowX = "hidden";
  controller.updateMessageToolbarPositions();
  toolbar.remove(); // A virtualizer can detach the control before discarding the row.
  controller.state.messages = [];
  controller.syncMessageToolbars();
  assert.equal(padding(), 6);
  article.classList.add("local-tts-message-min-height");
  controller.clearMessageToolbars();
  assert.equal(article.classList.contains("local-tts-message-min-height"), false);
  assert.equal(article.querySelector(".local-tts-message-inset, .local-tts-message-toolbar"), null);
  assert.equal(padding(), 6);
});

test("remeasuring a comment leaves a nested reply's layout intact", t => {
  const { document } = withDom(t, `<html><body>
    <ytd-comment-view-model comment-id="parent"><div id="content-text">Parent</div>
      <ytd-comment-view-model comment-id="child"><div id="content-text">Child</div></ytd-comment-view-model>
    </ytd-comment-view-model>
  </body></html>`, {
    url: "https://www.youtube.com/watch?v=a",
    extraGlobals: {
      window: { requestAnimationFrame(callback) { callback(); return 0; } },
      getComputedStyle: () => ({ position: "static", overflowX: "visible" })
    }
  });
  document.createRange = () => ({
    setStart() {}, setEnd() {}, detach() {},
    getClientRects: () => [{ left: 4, top: 12, width: 8, height: 18 }]
  });
  const plugin = pluginForLocation(location);
  const messages = plugin.messageElements(document).map((el, i) => plugin.messageFromElement(el, i));
  const controller = new MessageToolbarController({ state: { messages, options: {}, audioWarning: {} }, pluginForMessage: () => plugin });
  for (const message of messages) controller.ensureMessageToolbar(message);
  const reply = messages[1].element.querySelector("#content-text");
  assert.ok(reply.classList.contains("local-tts-message-inset"));
  controller.ensureMessageToolbar(messages[0]);
  assert.ok(reply.classList.contains("local-tts-message-inset"));
  controller.clearMessageToolbars();
  assert.equal(document.querySelector(".local-tts-message-inset, .local-tts-message-host"), null);
});
