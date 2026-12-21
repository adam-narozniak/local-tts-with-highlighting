const assert = require("node:assert/strict");
const test = require("node:test");
const { withGlobals, freshImport, flushPromises } = require("../../helpers/env");

test("audio frame posts real media position snapshots while playing", async t => {
  const messages = [];
  const intervals = new Map();
  const audios = [];
  let nextIntervalId = 0;
  let messageListener = null;

  withGlobals(t, {
    window: {
      parent: {
        postMessage(message) {
          messages.push(message);
        }
      },
      addEventListener(type, listener) {
        if (type === "message") {
          messageListener = listener;
        }
      },
      setInterval(listener, delay) {
        const id = ++nextIntervalId;
        intervals.set(id, { listener, delay });
        return id;
      },
      clearInterval(id) {
        intervals.delete(id);
      },
      setTimeout: global.setTimeout,
      clearTimeout: global.clearTimeout
    },
    Audio: class FakeAudio {
      constructor() {
        this.currentTime = 0;
        this.duration = 3;
        this.ended = false;
        this.networkState = 1;
        this.paused = true;
        this.playbackRate = 1;
        this.readyState = 1;
        this.listeners = new Map();
        audios.push(this);
      }

      addEventListener(type, listener) {
        const listeners = this.listeners.get(type) || [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
      }

      removeEventListener(type, listener) {
        const listeners = this.listeners.get(type) || [];
        this.listeners.set(type, listeners.filter(candidate => candidate !== listener));
      }

      play() {
        this.paused = false;
        this.dispatch("playing");
        return Promise.resolve();
      }

      pause() {
        this.paused = true;
        this.dispatch("pause");
      }

      load() {}

      removeAttribute() {}

      dispatch(type) {
        for (const listener of this.listeners.get(type) || []) {
          listener();
        }
      }
    }
  });

  await freshImport(__dirname, "../../../extension/audio-frame.mjs");
  assert.equal(typeof messageListener, "function");

  messageListener({
    data: {
      localTtsAudioFrame: true,
      command: "load",
      requestId: "load-1",
      playerId: "player-1",
      audioBase64: "AAAA",
      contentType: "audio/wav",
      playbackRate: 1
    }
  });
  await flushPromises();

  messageListener({
    data: {
      localTtsAudioFrame: true,
      command: "play",
      requestId: "play-1",
      playerId: "player-1",
      controlRevision: 1
    }
  });
  await flushPromises();

  assert.equal(intervals.size, 1);
  assert.ok(intervals.values().next().value.delay <= 4, "position polling must stay well below one animation frame to minimize website highlight lag");
  audios[0].currentTime = 1.25;
  intervals.values().next().value.listener();

  const position = messages.find(message => message.event === "position");
  assert.equal(position.snapshot.currentTime, 1.25);
  assert.equal(position.snapshot.controlRevision, 1);

  const countBeforeStallTick = messages.length;
  intervals.values().next().value.listener();
  assert.equal(messages.length, countBeforeStallTick, "unchanged position ticks should not spam duplicate IPC messages while stalled");

  audios[0].currentTime = 1.254;
  intervals.values().next().value.listener();
  assert.equal(messages.length, countBeforeStallTick + 1);
  assert.equal(messages.at(-1).snapshot.currentTime, 1.254);

  messageListener({ data: { localTtsAudioFrame: true, command: "seek", requestId: "seek-1", playerId: "player-1", currentTime: 0.3, controlRevision: 2 } });
  await flushPromises();
  intervals.values().next().value.listener();
  assert.equal(messages.at(-1).snapshot.currentTime, 0.3);
  assert.equal(messages.at(-1).snapshot.controlRevision, 2);
  // A command queued before the latest seek cannot undo the new position.
  messageListener({ data: { localTtsAudioFrame: true, command: "seek", requestId: "old-seek", playerId: "player-1", currentTime: 2, controlRevision: 1 } });
  await flushPromises();
  assert.equal(audios[0].currentTime, 0.3);

  messageListener({
    data: {
      localTtsAudioFrame: true,
      command: "dispose",
      requestId: "dispose-1",
      playerId: "player-1"
    }
  });
  await flushPromises();

  assert.equal(intervals.size, 0);
});
