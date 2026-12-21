const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom, withGlobals, freshImport, flushPromises } = require("../../helpers/env");
const localStorageArea = require("../../helpers/local-storage");
require("../../../extension/config.js");
require("../../../extension/site-plugins");
require("../../../extension/site-plugins/selection");

async function openPage(t, { delay, url = "https://example.org/story" } = {}) {
  const { CATALOG } = await import("../../../extension/kokoro-assets.mjs");
  const { document, window: dom } = withDom(t,
    '<html><body><main data-testid="assistant-message"><p>First line.</p><p>Last line.</p></main><aside>Clock</aside></body></html>', { url });
  const requests = [], playing = new Set(), highlights = new Map(), local = localStorageArea();
  const responses = {
    getOptions: { options: { autoFollow: false } }, models: { catalog: CATALOG },
    voiceStatus: { state: { phase: "ready" } }, synthesizeReader: { audioBase64: "AAAA" }
  };
  let release, receive;
  // Linkedom lacks text-offset ranges. Keep the actual Text nodes and offsets
  // so a highlighted word must come from the correct document and occurrence.
  document.createRange = () => ({
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
    setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
    toString() { return this.startContainer.data.slice(this.startOffset, this.endOffset); }
  });
  withGlobals(t, {
    LocalTtsReadRequest: undefined, LocalTtsStartAutomaticPlay: undefined,
    Range: { START_TO_START: 0, END_TO_END: 2 },
    CSS: { highlights }, Highlight: class extends Set { constructor(...ranges) { super(ranges); } },
    MutationObserver: dom.MutationObserver,
    chrome: {
      runtime: { id: "test", onMessage: { addListener(listener) { receive = listener; } }, sendMessage(message, callback) {
        requests.push(message);
        const respond = () => callback({ ok: true, ...responses[message.type] });
        if (message.type === delay && !release) release = respond;
        else respond();
      } },
      storage: { local }
    },
    window: Object.assign(new EventTarget(), {
      navigation: new EventTarget(), getComputedStyle: element => element.style,
      setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout,
      requestAnimationFrame: () => 1, cancelAnimationFrame() {},
      AudioContext: class {
        currentTime = 0;
        async resume() {}
        async decodeAudioData() { return { duration: 1 }; }
        createBufferSource() {
          return { playbackRate: {}, connect() {}, stop() {},
            start() { playing.add(this); }, disconnect() { playing.delete(this); } };
        }
      }
    })
  });
  window.parent = window;
  await freshImport(__dirname, "../../../extension/content.mjs");
  return {
    document, requests, playing, highlights, local, release: () => release(), receive,
    panel: () => document.querySelector(".local-tts-panel"),
    active: () => [...(highlights.get("local-tts-current-word") || [])].join(""),
    spoken: () => requests.filter(m => m.type === "synthesizeReader").map(m => m.payload.text),
    async endChunk() {
      assert.equal(playing.size, 1);
      [...playing][0].onended();
      await flushPromises();
    },
    async read(url = location.href) {
      globalThis.LocalTtsReadRequest({ kind: "page", url });
      await flushPromises();
    }
  };
}

test("a stale request does nothing and ambiguous pages suggest Read selection without starting speech", async t => {
  const ctx = await openPage(t);
  await ctx.read("https://example.org/previous");
  assert.equal(ctx.panel(), null);
  ctx.document.body.innerHTML = "<nav>Home</nav><main><button>Log in</button></main>";
  await ctx.read();
  assert.ok(ctx.panel().classList.contains("is-notice"));
  assert.match(ctx.panel().textContent, /Read selection/);
  assert.deepEqual(ctx.requests, []);
  location.pathname = "/elsewhere";
  window.navigation.dispatchEvent(new Event("currententrychange"));
  assert.equal(ctx.panel().hidden, true);
});

test("a route change cancels page reading even before the options arrive", async t => {
  const ctx = await openPage(t, { delay: "models" });
  await ctx.read();
  location.pathname = "/another-story";
  window.navigation.dispatchEvent(new Event("currententrychange"));
  ctx.release();
  await flushPromises();
  assert.deepEqual(ctx.requests.map(m => m.type), ["getOptions", "models"]);
  assert.equal(ctx.panel()?.hidden ?? true, true);
});

test("heading fragment updates keep reading, but hash routes stop playback", async t => {
  const ctx = await openPage(t);
  const main = ctx.document.querySelector("main");
  main.innerHTML = '<p>Opening.</p><h2 id="second section">Section two</h2><p>Body.</p>';
  await ctx.read();
  location.hash = "#second%20section";
  window.navigation.dispatchEvent(new Event("currententrychange"));
  main.classList.add("scrolled");
  await flushPromises();
  assert.equal(ctx.active(), "Opening");
  location.hash = "";
  main.classList.remove("scrolled");
  await flushPromises();
  assert.equal(ctx.playing.size, 1);
  location.hash = "#/other-story";
  window.dispatchEvent(new Event("hashchange"));
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.panel().hidden, true);
});

test("a replacement story at the same address cancels pending speech and requires another command", async t => {
  const ctx = await openPage(t, { delay: "synthesizeReader" });
  await ctx.read();
  assert.deepEqual(ctx.spoken(), ["First line."]);
  ctx.document.querySelector("main").innerHTML = "<p>A new story.</p>";
  await flushPromises();
  ctx.release();
  await flushPromises();
  assert.equal(ctx.panel().hidden, true);
  assert.equal(ctx.playing.size, 0);
  assert.deepEqual(ctx.spoken(), ["First line."]);
  await ctx.read();
  assert.equal(ctx.active(), "A");
  ctx.document.querySelector("aside").textContent = "The time changed.";
  await flushPromises();
  assert.equal(ctx.playing.size, 1);
  ctx.document.querySelector("p").hidden = true;
  await flushPromises();
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.highlights.size, 0);
});

test("scroll markers do not repeatedly walk the article and a hidden tail still stops playback", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ctx = await openPage(t);
  ctx.document.querySelector("main").innerHTML = "<p>Example.</p>".repeat(2000);
  let reads = 0;
  withGlobals(t, { getComputedStyle: element => {
    reads++;
    return element.matches("html.hide-tail p:last-child") ? { display: "none" } : element.style;
  } });
  await ctx.read();
  const html = ctx.document.documentElement;
  reads = 0;
  for (let step = 0; step < 5; step++) {
    html.dataset.scrollY = String(step * 50);
    await flushPromises();
    t.mock.timers.tick(16);
  }
  assert.ok(reads < 100, `unexpected style reads during scrolling: ${reads}`);
  assert.equal(ctx.playing.size, 1);
  html.classList.add("hide-tail");
  for (let step = 5; step < 20; step++) {
    html.dataset.scrollY = String(step * 50);
    await flushPromises();
    t.mock.timers.tick(16);
  }
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.panel().hidden, true);
});

test("collapsing a source container stops playback even when its text stays in the DOM", async t => {
  const ctx = await openPage(t);
  await ctx.read();
  assert.equal(ctx.active(), "First");
  const main = ctx.document.querySelector("main");
  main.style.cssText = "max-height:0px;overflow:hidden";
  await flushPromises();
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.panel().hidden, true);
});

test("a visible container can switch stories via CSS during synthesis or playback", async t => {
  const ctx = await openPage(t, { delay: "synthesizeReader" });
  const main = ctx.document.querySelector("main");
  main.innerHTML = '<article class="first"><p>Old view.</p></article><article class="second"><p>New view.</p></article>';
  main.className = "first";
  withGlobals(t, { getComputedStyle: element => element.matches("main.first .second, main.second .first, main[data-view=first] .second")
    ? { display: "none" } : element.style });
  await ctx.read();
  assert.deepEqual(ctx.spoken(), ["Old view."]);
  main.className = "second";
  await flushPromises();
  ctx.release();
  await flushPromises();
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.panel().hidden, true);
  await ctx.read();
  assert.equal(ctx.active(), "New");
  main.className = "";
  main.dataset.view = "first";
  await flushPromises();
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.panel().hidden, true);
});

test("a stylesheet replacement or load can switch views without touching either story", async t => {
  const ctx = await openPage(t);
  const { document } = ctx;
  document.head.innerHTML = '<style>.new {display:none}</style><link rel="stylesheet" href="/view.css">';
  document.querySelector("main").innerHTML = '<article class="old"><p>Old view.</p></article><article class="new"><p>New view.</p></article>';
  let loaded = false;
  withGlobals(t, { getComputedStyle: element => element.matches(loaded ? ".new" : document.querySelector("style").textContent.split(" ")[0])
    ? { display: "none" } : element.style });
  await ctx.read();
  assert.equal(ctx.active(), "Old");
  document.querySelector("style").outerHTML = "<style>.old {display:none}</style>";
  await flushPromises();
  assert.equal(ctx.playing.size, 0);
  await ctx.read();
  assert.equal(ctx.active(), "New");
  loaded = true;
  document.querySelector("link").dispatchEvent(new document.defaultView.Event("load", { bubbles: true }));
  await flushPromises();
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.panel().hidden, true);
});

for (const delay of ["synthesizeReader", null]) {
  test("replacing selected text stops " + (delay ? "pending" : "playing") + " speech at the same address", async t => {
    const ctx = await openPage(t, { delay });
    const main = ctx.document.querySelector("main");
    const range = {
      startContainer: main.firstChild.firstChild, startOffset: 0,
      endContainer: main.lastChild.firstChild, endOffset: 10,
      commonAncestorContainer: main, compareBoundaryPoints: () => 0
    };
    ctx.document.getSelection = () => ({ rangeCount: 1, getRangeAt: () => range, removeAllRanges() {} });
    globalThis.LocalTtsReadRequest({ kind: "selection", range, url: location.href });
    await flushPromises();
    assert.equal(ctx.playing.size, delay ? 0 : 1);
    if (!delay) assert.equal(main.querySelector(".is-current").textContent, "First");
    main.innerHTML = "<p>A different story.</p>";
    await flushPromises();
    if (delay) ctx.release();
    await flushPromises();
    assert.equal(ctx.panel().hidden, true);
    assert.equal(ctx.playing.size, 0);
    assert.equal(main.textContent, "A different story.");
    if (delay) assert.deepEqual(ctx.spoken(), ["First line."]);
  });
}

test("the first summary stays selectable while closing details stops a selection in its body", async t => {
  const ctx = await openPage(t);
  const main = ctx.document.querySelector("main");
  main.innerHTML = "<details><summary>My selected passage.</summary><p>My hidden paragraph.</p></details>";
  const details = main.firstChild;
  async function select(text) {
    const range = {
      startContainer: text, startOffset: 3, endContainer: text, endOffset: text.nodeValue.length,
      commonAncestorContainer: text, compareBoundaryPoints: () => 0
    };
    ctx.document.getSelection = () => ({ rangeCount: 1, getRangeAt: () => range, removeAllRanges() {} });
    globalThis.LocalTtsReadRequest({ kind: "selection", range, url: location.href });
    await flushPromises();
  }
  await select(details.firstChild.firstChild);
  assert.equal(ctx.playing.size, 1);
  assert.equal(main.querySelector(".is-current").textContent, "selected");
  await ctx.endChunk();
  details.setAttribute("open", "");
  await select(details.lastChild.firstChild);
  assert.equal(ctx.playing.size, 1);
  details.removeAttribute("open");
  await flushPromises();
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.panel().hidden, true);
});

test("restarting and switching between page and precise selection keep just one player and audio source", async t => {
  const ctx = await openPage(t);
  const text = ctx.document.querySelector("p").firstChild;
  await ctx.read();
  const panel = ctx.panel();
  assert.equal(ctx.active(), "First");
  const range = {
    startContainer: text, startOffset: 6, endContainer: text, endOffset: 10,
    commonAncestorContainer: text, compareBoundaryPoints: () => 0
  };
  ctx.document.getSelection = () => ({ rangeCount: 1, getRangeAt: () => range, removeAllRanges() {} });
  globalThis.LocalTtsReadRequest({ kind: "selection", range, url: location.href });
  await flushPromises();
  assert.equal(ctx.playing.size, 1);
  assert.equal(ctx.highlights.size, 0);
  assert.deepEqual(ctx.spoken(), ["First line.", "Last line.", "line"]);
  assert.equal(ctx.document.querySelector(".local-tts-word.is-current").textContent, "line");

  await ctx.read();
  await ctx.read();
  assert.equal(ctx.document.querySelector("p").firstChild, text);
  assert.equal(ctx.document.querySelectorAll(".local-tts-word, .local-tts-message-button").length, 0);
  assert.deepEqual([...ctx.document.querySelectorAll(".local-tts-panel")], [panel]);
  assert.equal(ctx.active(), "First");
  assert.equal(ctx.playing.size, 1);
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(ctx.playing.size, 0);
  assert.equal(ctx.highlights.size, 0);
  assert.equal(panel.hidden, true);
});

test("page highlights return after a table whose only spoken words are generated labels", async t => {
  const ctx = await openPage(t);
  const main = ctx.document.querySelector("main");
  main.innerHTML = "<p>Today.</p><table><tr><td>⭐</td></tr><tr><td>⭐</td></tr></table><p>Done.</p><p>After.</p>";
  await ctx.read();
  assert.equal(ctx.active(), "Today");
  await ctx.endChunk();
  assert.equal(ctx.active(), "");
  await ctx.endChunk();
  assert.equal(ctx.active(), "Done");
  await ctx.endChunk();
  assert.equal(ctx.active(), "After");
  await ctx.endChunk();
  assert.equal(ctx.highlights.size, 0);
});

test("auto-follow measures the word after each nested pane scrolls", async t => {
  const { default: PageHighlights } = await import("../../../extension/page-highlights.mjs");
  const ctx = await openPage(t);
  const inner = ctx.document.querySelector("p");
  const outer = inner.parentElement;
  const moved = [];
  let top = 4600;
  window.innerHeight = 800;
  withGlobals(t, { getComputedStyle: box => ({ overflowY: box === inner || box === outer ? "auto" : "visible" }) });
  for (const pane of [inner, outer]) {
    Object.assign(pane, { scrollHeight: 6000, clientHeight: 500,
      getBoundingClientRect: () => ({ top: 100, bottom: 600 }),
      scrollBy(delta) { moved.push(pane.tagName); top -= delta.top; }
    });
  }
  ctx.document.createRange = () => ({
    setStart(node) { this.startContainer = node; }, setEnd() {},
    getBoundingClientRect: () => ({ top, bottom: top + 20 })
  });
  const marks = new PageHighlights([[{ node: inner.firstChild, startOffset: 0, endOffset: 5 }]], { sentenceName: "sentence" });
  marks.showWord(0, true);
  assert.deepEqual(moved, ["P"]);
  assert.equal(top, 350);
  marks.clear();
});

test("scrolling to seek moves the player away from the last line even without a new word", async t => {
  const ctx = await openPage(t);
  const scroller = ctx.document.scrollingElement = { scrollHeight: 5000, scrollTop: 0 };
  window.innerHeight = 800;
  const range = ctx.document.createRange;
  ctx.document.createRange = () => ({
    ...range(),
    getBoundingClientRect: () => ({ top: 10 - scroller.scrollTop, bottom: 30 - scroller.scrollTop })
  });
  await ctx.read();
  const panel = ctx.panel();
  panel.dataset.placement = "top";
  Object.defineProperty(panel, "offsetHeight", { value: 80 });
  window.dispatchEvent(new Event("scroll"));
  assert.ok(panel.classList.contains("local-tts-avoid-word"));
  scroller.scrollTop = 4200;
  window.dispatchEvent(new Event("scroll"));
  assert.ok(!panel.classList.contains("local-tts-avoid-word"));
  assert.equal(ctx.active(), "First");
  window.dispatchEvent(new Event("pagehide"));
  scroller.scrollTop = 0;
  window.dispatchEvent(new Event("scroll"));
  assert.ok(!panel.classList.contains("local-tts-avoid-word"));
});

test("manual playback on a built-in site survives rule changes and ends with the original snapshot", async t => {
  const { setSiteMode } = await import("../../../extension/site-rules.mjs");
  const ctx = await openPage(t, { url: "https://claude.ai/chat/42" });
  await ctx.read();
  globalThis.LocalTtsStartAutomaticPlay();
  await flushPromises();
  assert.ok(ctx.document.querySelector(".local-tts-message-button"));
  await setSiteMode(ctx.local, "whitelist");
  assert.equal(ctx.document.querySelector(".local-tts-message-button"), null);
  assert.equal(ctx.active(), "First");
  ctx.document.querySelector("main").append("A later update.");
  await ctx.endChunk();
  assert.equal(ctx.active(), "Last");
  await ctx.endChunk();
  assert.equal(ctx.panel().hidden, true);
  assert.equal(ctx.highlights.size, 0);
  assert.equal(ctx.playing.size, 0);
  assert.deepEqual(ctx.spoken(), ["First line.", "Last line."]);
});

test("starting in another frame of this tab dismisses the previous page reader", async t => {
  const ctx = await openPage(t);
  window.length = 1;
  await ctx.read();
  const claim = ctx.requests.find(m => m.type === "readerStarted");
  assert.ok(claim);
  ctx.receive(claim);
  ctx.receive({ ...claim, sessionId: "other", startedAt: claim.startedAt - 1 });
  assert.equal(ctx.active(), "First");
  ctx.receive({ ...claim, sessionId: "other", startedAt: claim.startedAt + 1 });
  assert.equal(ctx.panel().hidden, true);
  assert.equal(ctx.highlights.size, 0);
  assert.equal(ctx.playing.size, 0);
});
