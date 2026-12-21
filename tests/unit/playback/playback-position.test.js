const assert = require("node:assert/strict");
const test = require("node:test");
const { installGlobals, withGlobals, freshImport, flushPromises } = require("../../helpers/env");

let wordHighlightLagMs = 0;
globalThis.LocalTtsConfig = { normalizeWordHighlightLagMs: () => wordHighlightLagMs };

test("playback position uses frame cadence so 2x playback does not skip short words", async t => {
  wordHighlightLagMs = 0;
  const frames = [];
  const cancelledFrames = [];
  withGlobals(t, {
    window: {
      requestAnimationFrame(callback) {
        frames.push(callback);
        return frames.length;
      },
      cancelAnimationFrame(id) {
        cancelledFrames.push(id);
      },
      setInterval() {
        throw new Error("requestAnimationFrame should be used when available.");
      },
      clearInterval() {}
    }
  });

  const { default: PlaybackPositionController } = await freshImport(__dirname, "../../../extension/playback-position-controller.mjs");
  const activeWords = [];
  const audio = { paused: false, currentTime: 0 };
  const state = {
    currentAudio: audio,
    currentEntry: {
      wordTimeline: [
        { wordIndex: 0, start: 0, end: 0.04 },
        { wordIndex: 1, start: 0.05, end: 0.09 },
        { wordIndex: 2, start: 0.1, end: 0.14 },
        { wordIndex: 3, start: 0.15, end: 0.3 }
      ]
    },
    currentItem: { skipHighlight: false },
    currentMessage: {},
    activeWordIndex: -1,
    playbackStartLocalWordIndex: 0,
    options: { wordHighlightLagMs: 0 }
  };
  const controller = new PlaybackPositionController({
    state,
    messageWordIndexForLocalWord: (_, localWordIndex) => localWordIndex,
    setActiveWord(_, wordIndex) {
      state.activeWordIndex = wordIndex;
      activeWords.push(wordIndex);
    },
    cancelLiveQueueWait() {},
    updateFollowButton() {},
    clearCurrentAudio() {},
    setStatus() {},
    playQueueIndex() {},
    updatePauseButton() {},
    updatePlayerProgress() {}
  });

  controller.startTimer();
  for (const time of [0, 0.064, 0.112, 0.16]) {
    audio.currentTime = time;
    const callback = frames.shift();
    assert.equal(typeof callback, "function");
    callback();
  }
  controller.stopTimer();

  assert.deepEqual(activeWords, [0, 1, 2, 3]);
  assert.equal(cancelledFrames.length, 1);
});

test("playback position scales highlight lag by playback speed", async () => {
  wordHighlightLagMs = 100;
  try {
    const { default: PlaybackPositionController } = await freshImport(__dirname, "../../../extension/playback-position-controller.mjs");
    const activeWords = [];
    const audio = { paused: false, playbackRate: 2, currentTime: 0.25 };
    const state = {
      currentAudio: audio,
      currentEntry: {
        wordTimeline: [
          { wordIndex: 0, start: 0, end: 0.12 },
          { wordIndex: 1, start: 0.13, end: 0.3 }
        ]
      },
      currentItem: { skipHighlight: false },
      currentMessage: {},
      activeWordIndex: -1,
      playbackStartLocalWordIndex: 0,
      options: { wordHighlightLagMs: 100 }
    };
    const controller = new PlaybackPositionController({
      state,
      messageWordIndexForLocalWord: (_, localWordIndex) => localWordIndex,
      setActiveWord(_, wordIndex) {
        state.activeWordIndex = wordIndex;
        activeWords.push(wordIndex);
      }
    });

    controller.updateActiveWord();
    audio.currentTime = 0.35;
    controller.updateActiveWord();

    assert.deepEqual(activeWords, [0, 1]);
  } finally {
    wordHighlightLagMs = 0;
  }
});

async function withPlayer(run) {
  wordHighlightLagMs = 0;
  let now = 1000;
  const env = installExtensionAudioFrameHarness(() => now);
  try {
    const [{ createHighQualityAudioPlayer }, { default: PlaybackPositionController }] = await Promise.all([
      freshImport(__dirname, "../../../extension/audio-player.mjs"),
      freshImport(__dirname, "../../../extension/playback-position-controller.mjs")
    ]);
    const player = await createHighQualityAudioPlayer({ audioBase64: "AAAA", metadata: { contentType: "audio/wav" } }, () => {
      throw new Error("Unexpected WebAudio fallback");
    });
    const activeWords = [];
    const state = {
      currentAudio: player,
      currentEntry: { wordTimeline: [
        { wordIndex: 0, start: 0.3, end: 0.45 },
        { wordIndex: 1, start: 0.5, end: 0.975 },
        { wordIndex: 2, start: 1.05, end: 1.425 }
      ] },
      currentItem: {}, currentMessage: {}, activeWordIndex: -1,
      playbackStartLocalWordIndex: 0, options: { wordHighlightLagMs: 0 }
    };
    const controller = new PlaybackPositionController({
      state,
      messageWordIndexForLocalWord: (_, index) => index,
      setActiveWord(_, index) { state.activeWordIndex = index; activeWords.push(index); }
    });
    await run({ player, env, state, activeWords,
      tick(ms = 0) { now += ms; controller.updateActiveWord(); },
      position(time, extra = {}) { env.postFrameEvent("audio-1", "position", { currentTime: time, paused: false, ...extra }); controller.updateActiveWord(); }
    });
  } finally {
    await flushPromises();
    env.restore();
  }
}

test("cold startup never runs ahead of the media or flickers back across Your/website", async () => {
  await withPlayer(async ({ player, tick, position, activeWords }) => {
    player.currentTime = 0.3;
    await player.play();
    tick();
    for (let i = 0; i < 10; i++) {
      tick(80);
      position(0.3);
    }
    assert.equal(player.currentTime, 0.3);
    assert.deepEqual(activeWords, [0]);
    position(0.52);
    assert.deepEqual(activeWords, [0, 1]);
    position(0.35); // delayed/regressing sample, never an intentional seek
    tick(600);
    assert.equal(player.currentTime, 0.52);
    assert.deepEqual(activeWords, [0, 1]);
    position(1.1);
    assert.deepEqual(activeWords, [0, 1, 2]);
  });
});

test("buffering and delayed snapshots do not invent audio progress", async () => {
  await withPlayer(async ({ player, env, tick, position, activeWords }) => {
    await player.play();
    position(0.4);
    env.postFrameEvent("audio-1", "waiting", { currentTime: 0.4, paused: false });
    tick(5000);
    assert.equal(player.currentTime, 0.4);
    assert.deepEqual(activeWords, [0]);
    position(0.42, { sampledAtMs: 1000 });
    assert.equal(player.currentTime, 0.42);
    position(0.6);
    assert.deepEqual(activeWords, [0, 1]);
  });
});

test("backward seeking resets the highlight while older in-flight samples cannot undo it", async () => {
  await withPlayer(async ({ player, env, tick, position, activeWords }) => {
    await player.play(); // control revision 1
    position(1.1);
    player.currentTime = 0.3; // revision 2
    tick();
    env.postFrameEvent("audio-1", "position", { currentTime: 1.2, paused: false, controlRevision: 1 });
    tick();
    assert.equal(player.currentTime, 0.3);
    assert.deepEqual(activeWords, [2, 0]);
    await Promise.resolve();
    position(0.55);
    assert.deepEqual(activeWords, [2, 0, 1]);
  });
});

test("pause/resume ignores events sent before pause and waits for real media progress", async () => {
  await withPlayer(async ({ player, env, tick, position, activeWords }) => {
    await player.play();
    position(0.4);
    player.pause();
    env.postFrameEvent("audio-1", "playing", { currentTime: 0.6, paused: false, controlRevision: 1 });
    tick(1000);
    assert.equal(player.paused, true);
    assert.equal(player.currentTime, 0.4);
    await player.play();
    tick(1000);
    assert.equal(player.currentTime, 0.4);
    position(0.55);
    assert.deepEqual(activeWords, [0, 1]);
  });
});

test("speed changes retain media seconds rather than multiplying elapsed wall time", async () => {
  await withPlayer(async ({ player, tick, position, activeWords }) => {
    await player.play();
    position(0.4);
    player.playbackRate = 2;
    tick(200);
    assert.equal(player.currentTime, 0.4);
    await Promise.resolve();
    position(0.8);
    assert.equal(player.currentTime, 0.8);
    assert.deepEqual(activeWords, [0, 1]);
  });
});

for (const waitForReply of [false, true]) {
  const stage = waitForReply ? "while waiting for the load reply" : "before sending the load command";
  test(`disposing the audio frame ${stage} cancels playback without starting Web Audio`, async t => {
    const env = installExtensionAudioFrameHarness(() => 0);
    t.after(env.restore);
    const { createHighQualityAudioPlayer, disposeAudioFrame } = await freshImport(__dirname, "../../../extension/audio-player.mjs");
    env.deferReply("load");
    const pending = createHighQualityAudioPlayer({ audioBase64: "AAAA" }, () => assert.fail("Unexpected Web Audio fallback"));
    if (waitForReply) await flushPromises();
    assert.ok(env.frameConnected());
    disposeAudioFrame();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(env.frameConnected(), false);
    assert.equal(env.listenerCount(), 0);
  });
}

function installExtensionAudioFrameHarness(getNow) {
  const messageListeners = [];
  const frames = [];
  let media = mediaSnapshot();
  const deferredCommands = new Set(), heldReplies = new Map();

  const window = {
    addEventListener(type, listener) {
      if (type === "message") {
        messageListeners.push(listener);
      }
    },
    removeEventListener(type, listener) {
      const index = messageListeners.indexOf(listener);
      if (type === "message" && index >= 0) messageListeners.splice(index, 1);
    },
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout
  };
  const restore = installGlobals({
    window,
    performance: { timeOrigin: 0, now: getNow },
    document: createFakeDocument(frames, message => {
      if (Number.isInteger(message.controlRevision)) media.controlRevision = message.controlRevision;
      if (message.command === "play") media.paused = false;
      if (message.command === "pause") media.paused = true;
      if (message.command === "seek") media.currentTime = message.currentTime;
      if (message.command === "setPlaybackRate") media.playbackRate = message.playbackRate;
      const payload = { ...media };
      const respond = (error = "", overrides = {}) => {
        postWindowMessage(messageListeners, frames[0].contentWindow, {
          localTtsAudioFrame: true,
          replyTo: message.requestId,
          ok: !error,
          error,
          payload: { ...payload, ...overrides }
        });
      };
      if (deferredCommands.has(message.command)) {
        heldReplies.set(message.command, respond);
        deferredCommands.delete(message.command);
      } else {
        queueMicrotask(respond);
      }
    }),
    chrome: {
      runtime: {
        getURL(value = "") {
          return `chrome-extension://local-tts/${String(value).replace(/^\//, "")}`;
        }
      }
    }
  });

  return {
    frameConnected: () => frames[0]?.isConnected,
    listenerCount: () => messageListeners.length,
    deferReply(command) { deferredCommands.add(command); },
    resolveHeldReply(command, overrides = {}) { assert.ok(heldReplies.has(command)); heldReplies.get(command)("", overrides); heldReplies.delete(command); },
    rejectHeldReply(error, command = "play") { assert.ok(heldReplies.has(command)); heldReplies.get(command)(error); heldReplies.delete(command); },
    setMediaState(snapshot) { media = { ...media, ...snapshot }; },
    postFrameEvent(playerId, event, snapshot = {}) {
      if (snapshot.controlRevision === undefined) media = { ...media, ...snapshot };
      postWindowMessage(messageListeners, frames[0].contentWindow, {
        localTtsAudioFrame: true,
        playerId,
        event,
        snapshot: { ...media, ...snapshot }

      });
    },
    restore
  };
}

function createFakeDocument(frames, handleFrameMessage) {
  return {
    body: {
      append(frame) {
        frame.isConnected = true;
        frames.push(frame);
        frame.dispatch("load");
      }
    },
    documentElement: null,
    createElement(tagName) {
      if (tagName !== "iframe") {
        throw new Error(`Unexpected element: ${tagName}`);
      }
      return createFakeFrame(handleFrameMessage);
    }
  };
}

function createFakeFrame(handleFrameMessage) {
  const listeners = new Map();
  const frame = {
    isConnected: false,
    contentWindow: {
      postMessage(message) {
        handleFrameMessage(message);
      }
    },
    style: {},
    setAttribute() {},
    addEventListener(type, listener) {
      const current = listeners.get(type) || [];
      current.push(listener);
      listeners.set(type, current);
    },
    removeEventListener(type, listener) {
      const current = listeners.get(type) || [];
      listeners.set(type, current.filter(candidate => candidate !== listener));
    },
    remove() {
      frame.isConnected = false;
    },
    dispatch(type) {
      for (const listener of listeners.get(type) || []) {
        listener();
      }
    }
  };
  return frame;
}

function mediaSnapshot(overrides = {}) {
  return {
    currentTime: 0,
    duration: 3,
    ended: false,
    networkState: 1,
    paused: true,
    playbackRate: 1,
    readyState: 4,
    controlRevision: 0,
    ...overrides
  };
}

function postWindowMessage(listeners, source, data) {
  for (const listener of listeners) {
    listener({ source, data });
  }
}

test("completion overtaken by a speed change still advances the queue exactly once", async () => {
  await withPlayer(async ({ player, env }) => {
    await player.play();
    let ended = 0;
    player.onended = () => { ended++; };
    env.setMediaState({ currentTime: 3, ended: true, paused: true });
    player.playbackRate = 2;
    env.postFrameEvent("audio-1", "ended", { currentTime: 3, ended: true, paused: true, controlRevision: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ended, 1);
    assert.equal(player.ended, true);
    env.postFrameEvent("audio-1", "ended", { currentTime: 3, ended: true, paused: true, controlRevision: 2 });
    assert.equal(ended, 1);
  });
});

test("actual positions at display cadence retain short words at 6x speed", async () => {
  await withPlayer(async ({ player, env, state, tick, activeWords }) => {
    state.currentEntry.wordTimeline = [0.3, 0.5, 1.05, 1.475, 1.65, 1.75].map((start, wordIndex) => ({ start, end: start + 0.05, wordIndex }));
    player.currentTime = 0.3;
    await player.play();
    player.playbackRate = 6;
    await new Promise(resolve => setImmediate(resolve));
    for (let elapsedMs = 0; elapsedMs <= 512; elapsedMs += 16) {
      env.postFrameEvent("audio-1", "position", { currentTime: 0.3 + elapsedMs / 1000 * 6, paused: false, playbackRate: 6 });
      tick(16);
    }
    assert.deepEqual(activeWords, [0, 1, 2, 3, 4, 5]);
  });
});

test("changing speed during startup does not hide a pending play failure", async () => {
  await withPlayer(async ({ player, env }) => {
    env.deferReply("play");
    const pendingPlay = player.play();
    const rejection = assert.rejects(pendingPlay, /Autoplay denied/);
    await new Promise(resolve => setImmediate(resolve));
    player.playbackRate = 2;
    await new Promise(resolve => setImmediate(resolve));
    env.rejectHeldReply("Autoplay denied");
    await rejection;
  });
});

test("a newer speed reply restores the playing UI when startup notifications were overtaken", async () => {
  await withPlayer(async ({ player, env }) => {
    let uiState = "starting";
    player.onplaying = () => { uiState = "playing"; };
    env.deferReply("play");
    env.deferReply("setPlaybackRate");
    const pendingPlay = player.play();
    player.playbackRate = 2;
    await new Promise(resolve => setImmediate(resolve));
    env.postFrameEvent("audio-1", "playing", { paused: false, controlRevision: 1 });
    env.resolveHeldReply("play");
    await pendingPlay;
    uiState = player.paused ? "paused" : "playing";
    env.resolveHeldReply("setPlaybackRate");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(player.paused, false);
    assert.equal(uiState, "playing");
  });
});

test("terminal media errors survive a newer seek without applying the stale position", async () => {
  await withPlayer(async ({ player, env }) => {
    await player.play();
    let errors = 0;
    player.onerror = () => { errors++; };
    player.currentTime = 2;
    env.postFrameEvent("audio-1", "error", { currentTime: 0.5, paused: false, controlRevision: 1 });
    assert.equal(errors, 1);
    assert.equal(player.currentTime, 2);
    assert.equal(player.error.message, "Audio playback error");
  });
});

test("clicking words seeks accurately within the same chunk (forward, backward, paused) and across chunks", async t => {
  wordHighlightLagMs = 0;
  withGlobals(t, {
    window: {
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      setInterval() { throw new Error("unexpected interval"); },
      clearInterval() {}
    }
  });
  const { default: PlaybackPositionController } = await freshImport(__dirname, "../../../extension/playback-position-controller.mjs");
  const message = { id: "m1", wordSpans: Array.from({ length: 6 }, () => ({})) };
  const chunk0 = { type: "speech", message, messageWordStartIndex: 0, messageWordEndIndex: 3, messageWordIndexes: [0, 1, 2] };
  const chunk1 = { type: "speech", message, messageWordStartIndex: 3, messageWordEndIndex: 6, messageWordIndexes: [3, 4, 5] };
  const entry0 = {
    wordTimeline: [
      { wordIndex: 0, start: 0.25, end: 0.5 },
      { wordIndex: 1, start: 0.55, end: 0.9 },
      { wordIndex: 2, start: 0.95, end: 1.4 }
    ]
  };
  let playCalls = 0;
  const audio = {
    duration: 1.6,
    currentTime: 0.25,
    paused: false,
    playbackRate: 1.5,
    async play() {
      playCalls++;
      this.paused = false;
    }
  };
  const jumps = [];
  const activated = [];
  const state = {
    options: { autoFollow: true, wordHighlightLagMs: 0 },
    autoFollow: false,
    queue: [chunk0, chunk1],
    queueIndex: 0,
    queueRunId: 1,
    playRequestId: 1,
    currentAudio: audio,
    currentEntry: entry0,
    currentItem: chunk0,
    currentMessage: message,
    activeWordIndex: 0,
    playbackStartLocalWordIndex: 0,
    playbackState: "playing",
    queuePlan: {
      itemForMessageWord(msg, wordIndex) {
        if (msg !== message) return null;
        if (wordIndex >= 0 && wordIndex < 3) return { item: chunk0, queueIndex: 0, localWordIndex: wordIndex };
        if (wordIndex >= 3 && wordIndex < 6) return { item: chunk1, queueIndex: 1, localWordIndex: wordIndex - 3 };
        return null;
      }
    }
  };
  const controller = new PlaybackPositionController({
    state,
    messageWordIndexForLocalWord: (item, local) => item.messageWordIndexes[local] ?? -1,
    setActiveWord(_, wordIndex, cause) {
      state.activeWordIndex = wordIndex;
      activated.push([cause || "clock", wordIndex]);
    },
    cancelLiveQueueWait() {},
    updateFollowButton() {},
    clearCurrentAudio() { state.currentAudio = null; state.currentItem = null; },
    setStatus() {},
    playQueueIndex(queueIndex, runId, localWordIndex) { jumps.push({ queueIndex, runId, localWordIndex }); },
    updatePauseButton() {},
    updatePlayerProgress() {}
  });

  // Forward seek in same chunk
  controller.seekToMessageWord(2);
  assert.equal(audio.currentTime, 0.95);
  assert.equal(state.playbackStartLocalWordIndex, 2);
  assert.equal(state.activeWordIndex, 2);

  // Backward seek in same chunk while paused resumes from clicked word
  audio.paused = true;
  state.playbackState = "paused";
  controller.seekToMessageWord(1);
  assert.equal(audio.currentTime, 0.55);
  assert.equal(state.playbackStartLocalWordIndex, 1);
  await flushPromises();
  assert.equal(playCalls, 1);
  assert.equal(audio.paused, false);
  assert.equal(state.playbackState, "playing");

  // Progressing clock after backward seek advances from word 1 -> word 2
  audio.currentTime = 1.0;
  controller.updateActiveWord();
  assert.equal(state.activeWordIndex, 2);

  // Cross-chunk seek jumps to exact chunk and local word offset
  controller.seekToMessageWord(4);
  assert.deepEqual(jumps, [{ queueIndex: 1, runId: 2, localWordIndex: 1 }]);
  assert.deepEqual(activated, [["seek", 2], ["seek", 1], ["clock", 2], ["seek", 4]]);
});

test("negative highlight offset leads visual highlights without moving click-to-seek or skipping the start word", async () => {
  wordHighlightLagMs = -50;
  try {
    const { default: PlaybackPositionController } = await freshImport(__dirname, "../../../extension/playback-position-controller.mjs");
    const message = { id: "m1", wordSpans: [{}, {}, {}] };
    const item = { type: "speech", message, messageWordStartIndex: 0, messageWordEndIndex: 3, messageWordIndexes: [0, 1, 2] };
    const entry = {
      wordTimeline: [
        { wordIndex: 0, start: 0.275, end: 0.65 },
        { wordIndex: 1, start: 0.675, end: 0.75 },
        { wordIndex: 2, start: 0.825, end: 1.125 }
      ]
    };
    const audio = { duration: 1.5, currentTime: 0.275, paused: false, playbackRate: 1 };
    const state = {
      options: { autoFollow: true, wordHighlightLagMs: -50 },
      autoFollow: true,
      queue: [item],
      queueIndex: 0,
      queueRunId: 1,
      playRequestId: 1,
      currentAudio: audio,
      currentEntry: entry,
      currentItem: item,
      currentMessage: message,
      activeWordIndex: 0,
      playbackStartLocalWordIndex: 0,
      playbackState: "playing",
      queuePlan: {
        itemForMessageWord: (msg, wordIndex) => (msg === message ? { item, queueIndex: 0, localWordIndex: wordIndex } : null)
      }
    };
    const controller = new PlaybackPositionController({
      state,
      messageWordIndexForLocalWord: (queueItem, local) => queueItem.messageWordIndexes[local] ?? -1,
      setActiveWord(_, wordIndex) { state.activeWordIndex = wordIndex; },
      cancelLiveQueueWait() {},
      updateFollowButton() {},
      clearCurrentAudio() {},
      setStatus() {},
      playQueueIndex() {},
      updatePauseButton() {},
      updatePlayerProgress() {}
    });

    // At 1x with -50 ms offset, "the" (0.675) highlights at 0.625 instead of waiting until 0.675.
    audio.currentTime = 0.62;
    controller.updateActiveWord();
    assert.equal(state.activeWordIndex, 0);

    audio.currentTime = 0.625;
    controller.updateActiveWord();
    assert.equal(state.activeWordIndex, 1);

    // At 1.5x, -50 ms wall lead scales to -75 ms media lead ("app" at 0.825 highlights at 0.750).
    audio.playbackRate = 1.5;
    audio.currentTime = 0.75;
    controller.updateActiveWord();
    assert.equal(state.activeWordIndex, 2);

    // Click-to-seek stays decoupled at the exact word onset (0.675), never shifting audio earlier.
    controller.seekToMessageWord(1);
    assert.equal(audio.currentTime, 0.675);
    assert.equal(state.activeWordIndex, 1);

    // Even with a large lead exceeding a short word's dwell, hold the clicked word until audio advances.
    wordHighlightLagMs = -200;
    state.options.wordHighlightLagMs = -200;
    audio.playbackRate = 1;
    controller.updateActiveWord();
    assert.equal(state.activeWordIndex, 1);
  } finally {
    wordHighlightLagMs = 0;
  }
});
