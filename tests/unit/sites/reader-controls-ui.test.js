const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom } = require("../../helpers/env");

const DEFAULT_OPTIONS = {
  speed: 1,
  speedStep: 0.05,
  developerMode: false,
  playerPlacement: "top",
  autoFollow: true
};

globalThis.LocalTtsConfig = { DEFAULT_OPTIONS };

let ReaderControlsUI;
let createFloatingPlayer;

test.before(async () => {
  ({ default: ReaderControlsUI } = await import("../../../extension/reader-controls-ui.mjs"));
  ({ createFloatingPlayer } = await import("../../../extension/floating-player-ui.mjs"));
});

test("shared floating player renders progress and dispatches actions", t => {
  const { window } = withDom(t);

  const actions = [];
  const player = createFloatingPlayer({ onAction: action => actions.push(action) });
  player.setProgress({ elapsedSeconds: 65, totalSeconds: 125, currentWords: 3, totalWords: 10 });
  player.setPlaybackButton({ icon: "play", label: "Read from beginning", disabled: false });
  player.setSpeed(1.5);
  player.show();

  assert.equal(player.timeProgress.textContent, "1:05 / 2:05");
  assert.equal(player.wordProgress.textContent, "3 / 10 words");
  assert.equal(player.timeProgress.querySelector(".local-tts-progress-value").style.getPropertyValue("--local-tts-progress-width"), "4ch");
  assert.equal(player.wordProgress.querySelector(".local-tts-progress-value").style.getPropertyValue("--local-tts-progress-width"), "2ch");
  assert.equal(player.speedValue.textContent, "1.50x");
  assert.equal(player.pauseButton.dataset.localTtsIcon, "play");
  assert.equal(player.pauseButton.getAttribute("aria-label"), "Read from beginning");

  player.pauseButton.dispatchEvent(new window.Event("click", { bubbles: true }));

  assert.deepEqual(actions, ["pause"]);
});

test("developer mode controls session id visibility in the floating player", t => {
  withDom(t);

  const state = {
    options: { ...DEFAULT_OPTIONS, developerMode: false },
    catalog: null,
    queue: [],
    queueIndex: 0,
    playbackState: "idle",
    sessionId: "SESSION-123",
    ui: {}
  };
  const controls = new ReaderControlsUI({
    state,
    pauseOrResume() {},
    stopPlayback() {},
    saveOptions() {},
    schedulePreemptivePrepare() {},
    applyPlaybackSpeed() {},
    currentPageKind: () => "chatgpt",
    scheduleMessageToolbarPositions() {},
    debugLog() {}
  });

  controls.injectPanel();

  assert.equal(state.ui.session.hidden, true);
  assert.equal(state.ui.session.style.display, "none");
  assert.equal(state.ui.sessionId.textContent, "SESSION-123");

  state.options.developerMode = true;
  controls.renderDeveloperInfo();

  assert.equal(state.ui.session.hidden, false);
  assert.equal(state.ui.session.style.display, "");
});
