const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom, flushPromises } = require("../../helpers/env");

test("keyboard shortcuts dispatch actions and ignore editable, modified, repeated, or disabled events", async t => {
  const { bindKeyboardShortcuts } = await import("../../../extension/reading-shortcuts.mjs");
  const { document, window } = withDom(t, `<!doctype html><html><body>
    <div id="content">Article</div>
    <input id="field" type="text">
    <div class="local-tts-panel"><button id="panelBtn">Play</button></div>
  </body></html>`);

  const actions = [];
  const state = {
    optionsReady: true,
    options: {
      keyboardShortcutsEnabled: true,
      shortcutSlow: "s",
      shortcutFast: "d",
      shortcutResetSpeed: "a",
      shortcutReadLatest: "l",
      shortcutPause: "space",
      shortcutStop: "x"
    }
  };
  let pageKind = "chatgpt";
  bindKeyboardShortcuts({
    state,
    currentPageKind: () => pageKind,
    stepSpeed: async delta => actions.push(`speed:${delta}`),
    resetSpeed: async () => actions.push("reset"),
    readLatestMessage: async () => actions.push("latest"),
    pauseOrResume: () => actions.push("pause"),
    stopPlayback: reason => actions.push(`stop:${reason}`),
    setStatus: (message, kind) => actions.push(`status:${kind}:${message}`)
  });

  function press(target, key, init = {}) {
    const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
      key,
      repeat: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      ...init
    });
    target.dispatchEvent(event);
    return event;
  }

  const content = document.querySelector("#content");
  assert.equal(press(content, "S").defaultPrevented, true);
  assert.equal(press(content, "d").defaultPrevented, true);
  assert.equal(press(content, "a").defaultPrevented, true);
  assert.equal(press(content, "l").defaultPrevented, true);
  assert.equal(press(content, " ").defaultPrevented, true);
  assert.equal(press(content, "x").defaultPrevented, true);
  await flushPromises();
  assert.deepEqual(actions, ["speed:-1", "speed:1", "reset", "latest", "pause", "stop:Stopped"]);

  // Ignored cases: editable input, inside extension panel, modifier keys, repeat, unsupported page, disabled.
  actions.length = 0;
  press(document.querySelector("#field"), "p");
  press(document.querySelector("#panelBtn"), "x");
  press(content, "x", { ctrlKey: true });
  press(content, "x", { metaKey: true });
  press(content, "x", { repeat: true });
  press(content, "l", { isTrusted: false });
  pageKind = "unsupported";
  press(content, "x");
  pageKind = "chatgpt";
  state.options.keyboardShortcutsEnabled = false;
  press(content, "x");
  await flushPromises();
  assert.deepEqual(actions, []);
});

test("word seeking responds only to word spans inside the active message", async t => {
  const { bindWordSeeking } = await import("../../../extension/reading-shortcuts.mjs");
  const { document, window } = withDom(t, `<!doctype html><html><body>
    <article id="active"><span class="local-tts-word" data-local-tts-word-index="7">target</span></article>
    <article id="other"><span class="local-tts-word" data-local-tts-word-index="2">ignored</span></article>
  </body></html>`);

  const seeks = [];
  const state = { currentMessage: { element: document.querySelector("#active") } };
  bindWordSeeking({ state, seekToMessageWord: index => seeks.push(index) });

  const activeWord = document.querySelector("#active .local-tts-word");
  const otherWord = document.querySelector("#other .local-tts-word");

  const activeEvent = new window.Event("click", { bubbles: true, cancelable: true });
  activeWord.dispatchEvent(activeEvent);
  activeWord.dispatchEvent(Object.assign(new window.Event("click", { bubbles: true }), { isTrusted: false }));
  const otherEvent = new window.Event("click", { bubbles: true, cancelable: true });
  otherWord.dispatchEvent(otherEvent);

  assert.equal(activeEvent.defaultPrevented, true);
  assert.equal(otherEvent.defaultPrevented, false);
  assert.deepEqual(seeks, [7]);
});
