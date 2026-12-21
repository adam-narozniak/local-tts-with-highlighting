const assert = require("node:assert/strict");
const test = require("node:test");
const { installGlobals, freshImport, flushPromises } = require("../../helpers/env");

const audio = { audioBase64: "AQI=", metadata: { durationMs: 1000, wordTimings: [] } };

async function makeCache(sendMessage) {
  const { default: AudioEntryCache } = await import("../../../extension/audio-cache.mjs");
  return new AudioEntryCache({
    sendMessage, limit: 12,
    selectedModel: () => ({ id: "kokoro-browser", available: true }),
    selectedVoice: () => ({ id: "af_heart" }), options: () => ({}),
    sessionId: () => "test", currentEntry: () => null,
    timelineFromAlignedWords: () => [], debugLog() {}
  });
}

test("website playback directs users to settings when the voice model is unavailable", async () => {
  const cache = await makeCache(() => assert.fail("Unexpected synthesis request"));
  cache.selectedModel = () => ({ available: false });
  await assert.rejects(cache.ensure({ text: "Read this." }), /voice model in extension settings/);
});

test("Play reuses prepared speech and joins preparation already in progress", async () => {
  const calls = [];
  let finish;
  const cache = await makeCache(message => {
    calls.push(message);
    return new Promise(resolve => { finish = resolve; });
  });
  const item = { text: "Ready before clicking." };
  const preparing = cache.prepare(item), playing = cache.ensure(item);
  finish(audio);
  const entry = await playing;
  assert.equal(await preparing, "ready");
  assert.equal(await cache.ensure(item), entry);
  assert.deepEqual(calls.map(call => call.type), ["prepareReader"]);
});

test("Play retries a declined preparation instead of treating it as empty audio", async () => {
  const calls = [];
  let decline;
  const cache = await makeCache(message => {
    calls.push(message.type);
    return message.type === "prepareReader"
      ? new Promise(resolve => { decline = resolve; }) : Promise.resolve(audio);
  });
  const item = { text: "Foreground wins." };
  const preparing = cache.prepare(item), playing = cache.ensure(item);
  decline({ skipped: "busy" });
  assert.equal(await preparing, "busy");
  assert.equal((await playing).audioBase64, audio.audioBase64);
  assert.deepEqual(calls, ["prepareReader", "synthesizeReader"]);
});

test("edited text never reuses the previous prepared recording", async () => {
  const calls = [];
  const cache = await makeCache(async message => { calls.push(message.payload.text); return audio; });
  await cache.prepare({ text: "The old answer." });
  await cache.ensure({ text: "The corrected answer." });
  assert.deepEqual(calls, ["The old answer.", "The corrected answer."]);
});

test("idle preparation starts after the text settles and reuses two whole sentences on Play", async t => {
  const { OpeningSpeechPreparation } = await import("../../../extension/speech-buffering.mjs");
  const items = [
    { text: "The first thing you notice when you walk into the old library is how quiet it feels, even when every table is full." },
    { text: "A second sentence." }, { text: "A third sentence." }
  ];
  const calls = [];
  const cache = await makeCache(async message => { calls.push(message); return audio; });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const opening = new OpeningSpeechPreparation({
    eligible: () => true, items: () => items, prepare: item => cache.prepare(item)
  });
  opening.schedule();
  t.mock.timers.tick(300);
  opening.schedule();
  t.mock.timers.tick(349);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  await cache.ensure(items[0]);
  await cache.ensure(items[1]);
  assert.deepEqual(calls.map(({ type, payload }) => [type, payload.text]),
    items.slice(0, 2).map(item => ["prepareReader", item.text]));
});

test("the opening budget fits whole sentences and ends at code stops", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { OpeningSpeechPreparation } = await import("../../../extension/speech-buffering.mjs");
  for (const [items, expected] of [
    [[{ text: "a".repeat(360) }, { text: "b".repeat(120) }], [360, 120]],
    [[{ text: "a".repeat(360) }, { text: "b".repeat(121) }], [360]],
    [[{ text: "a".repeat(481) }, { text: "short" }], []],
    [[{ type: "code-stop" }, { text: "after code" }], []]
  ]) {
    const sizes = [];
    const opening = new OpeningSpeechPreparation({
      eligible: () => true, items: () => items, prepare(item) { sizes.push(item.text.length); return "ready"; }
    });
    opening.schedule();
    t.mock.timers.tick(350);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sizes, expected);
  }
});

test("cancelling an in-flight opening prevents follow-up work and busy retries", async t => {
  const { OpeningSpeechPreparation } = await import("../../../extension/speech-buffering.mjs");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const status of ["busy", "ready"]) {
    let calls = 0, finish;
    const opening = new OpeningSpeechPreparation({
      eligible: () => true, items: () => [{ text: "One." }, { text: "Two." }],
      prepare() { calls++; return new Promise(resolve => { finish = resolve; }); }
    });
    opening.schedule();
    t.mock.timers.tick(350);
    opening.cancel();
    finish(status);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1500);
    assert.equal(calls, 1);
  }
});

async function withEngine(run, { downloaded = true, options = {}, failFirstWarm = false } = {}) {
  const { MODEL_FILES } = await import("../../../extension/kokoro-assets.mjs");
  let listener, heldInspection;
  const requests = [], workers = [];
  const restoreGlobals = installGlobals({
    chrome: { runtime: {
      id: "test", getURL: path => path,
      sendMessage: async () => ({ ok: true, options }),
      onMessage: { addListener(fn) { listener = fn; } }
    } },
    caches: { async keys() { return []; }, async open() { return { async delete() {}, async match(key) {
      const gate = heldInspection;
      heldInspection = null;
      if (gate) { gate.started(); await gate.wait; }
      const file = MODEL_FILES.find(file => key.endsWith("/" + file.path));
      return downloaded && file ? new Response(null, { headers: { "content-length": String(file.size), "x-model-sha256": file.sha256 } }) : undefined;
    } }; } },
    Worker: class {
      constructor(url) { this.device = new URL(url, "https://test/").searchParams.get("device"); workers.push(this); }
      postMessage(message) {
        if (message.type === "warm" && failFirstWarm) {
          failFirstWarm = false;
          queueMicrotask(() => this.onmessage({ data: { requestId: message.requestId, ok: false, error: "Initialization failed", retryOnCpu: this.device === "webgpu" } }));
          return;
        }
        if (message.type === "warm") queueMicrotask(() => this.onmessage({ data: { requestId: message.requestId, ok: true, result: { ready: true, device: this.device } } }));
        else requests.push({ ...message, fail: () => this.onmessage({ data: { requestId: message.requestId, ok: false, error: "Device lost", retryOnCpu: this.device === "webgpu" } }), finish: () => this.onmessage({ data: {
          requestId: message.requestId, ok: true,
          result: { audioBuffer: new Uint8Array([1, 2]).buffer, metadata: { device: this.device } }
        } }) });
      }
      terminate() { this.terminated = true; }
    },
    setTimeout: () => 1,
    setInterval: () => 1,
    clearTimeout: () => {}
  });
  try {
    await freshImport(__dirname, "../../../extension/offscreen.mjs");
    const send = type => new Promise(resolve => listener({ target: "voice-engine", type, payload: { text: "Some speech." } }, { id: "test" }, resolve));
    const reached = async count => {
      for (let attempt = 0; requests.length < count && attempt < 20; attempt++) await flushPromises();
      assert.equal(requests.length, count);
    };
    const holdNextInspection = () => {
      let started, release;
      const inspecting = new Promise(resolve => { started = resolve; });
      const wait = new Promise(resolve => { release = resolve; });
      heldInspection = { started, wait };
      return { inspecting, release };
    };
    await run({ send, requests, workers, reached, holdNextInspection, setOptions: value => { options = value; listener({ target: "voice-engine", type: "configure", options: value }, { id: "test" }, () => {}); } });
  } finally {
    restoreGlobals();
  }
}

test("preparation never queues behind active playback in another tab", async () => {
  await withEngine(async ({ send, requests, reached }) => {
    const playing = send("synthesize");
    await reached(1);
    assert.equal((await send("prepareSpeech")).result.skipped, "busy");
    assert.equal(requests.length, 1);
    requests[0].finish();
    assert.equal((await playing).ok, true);
    const preparing = send("prepareSpeech");
    await reached(2);
    requests[1].finish();
    assert.equal((await preparing).result.audioBase64, audio.audioBase64);
  });
});

test("a running preparation admits Play but declines further speculative work", async () => {
  await withEngine(async ({ send, requests, reached }) => {
    const preparing = send("prepareSpeech");
    await reached(1);
    const playing = send("synthesize");
    await reached(2);
    assert.equal((await send("prepareSpeech")).result.skipped, "busy");
    requests[0].finish();
    requests[1].finish();
    assert.equal((await preparing).ok, true);
    assert.equal((await playing).ok, true);
  });
});

test("Play arriving during cache inspection prevents preparation from queuing behind it", async () => {
  await withEngine(async ({ send, requests, reached, holdNextInspection }) => {
    await send("warm");
    const gate = holdNextInspection();
    const preparing = send("prepareSpeech");
    await gate.inspecting;
    const playing = send("synthesize");
    await reached(1);
    gate.release();
    assert.equal((await preparing).result.skipped, "busy");
    assert.equal(requests.length, 1);
    requests[0].finish();
    assert.equal((await playing).ok, true);
  });
});

test("visiting a page without a downloaded model skips speech preparation", async () => {
  await withEngine(async ({ send, requests }) => {
    assert.equal((await send("prepareSpeech")).result.skipped, "unavailable");
    assert.equal(requests.length, 0);
  }, { downloaded: false });
});


test("disabled preparation does no work, including when switched off during inspection", async () => {
  await withEngine(async ({ send, requests, setOptions, holdNextInspection }) => {
    assert.equal((await send("prepareSpeech")).result.skipped, "disabled");
    setOptions({ preemptiveGeneration: true });
    await send("warm");
    const gate = holdNextInspection();
    const preparing = send("prepareSpeech");
    await gate.inspecting;
    setOptions({ preemptiveGeneration: false });
    gate.release();
    assert.equal((await preparing).result.skipped, "disabled");
    assert.equal(requests.length, 0);
  }, { options: { preemptiveGeneration: false } });
});

test("changing GPU mode rejects old audio and permits fresh synthesis", async () => {
  await withEngine(async ({ send, requests, reached, setOptions }) => {
    const old = send("synthesize");
    await reached(1);
    setOptions({ useGpu: true });
    assert.equal((await old).ok, false);
    const next = send("synthesize");
    await reached(2);
    requests[0].finish();
    requests[1].finish();
    assert.equal((await next).ok, true);
    assert.equal((await send("status")).result.useGpu, true);
  });
});

test("switching devices during setup keeps one download and warms the selected device", async () => {
  await withEngine(async ({ send, workers, setOptions, holdNextInspection }) => {
    const gate = holdNextInspection();
    assert.equal((await send("download")).result.phase, "downloading");
    await gate.inspecting;
    setOptions({ useGpu: true });
    assert.equal((await send("status")).result.phase, "downloading");
    assert.equal((await send("download")).result.phase, "downloading");
    gate.release();
    await new Promise(resolve => setImmediate(resolve));
    const state = (await send("status")).result;
    assert.equal(state.phase, "ready");
    assert.equal(state.device, "webgpu");
    assert.deepEqual(workers.map(worker => worker.device), ["webgpu"]);
    setOptions({ useGpu: false });
    assert.equal((await send("warm")).result.device, "wasm");
  });
});

test("a GPU change during cache inspection cannot warm the old engine", async () => {
  await withEngine(async ({ send, requests, setOptions, holdNextInspection }) => {
    await send("status");
    const gate = holdNextInspection();
    const old = send("synthesize");
    await gate.inspecting;
    setOptions({ useGpu: true });
    gate.release();
    assert.equal((await old).ok, false);
    assert.equal(requests.length, 0);
    assert.equal((await send("status")).result.phase, "downloaded");
  });
});


test("a startup failure with saved files lets the next reading retry locally", async () => {
  const { ensureOfflineVoice } = await import("../../../extension/voice-setup.mjs");
  await withEngine(async ({ send, requests, reached }) => {
    assert.equal((await send("warm")).ok, false);
    const { result: state } = await send("status");
    assert.equal(state.phase, "error");
    assert.equal(await ensureOfflineVoice(async () => ({ state })), true);
    const playing = send("synthesize");
    await reached(1);
    requests[0].finish();
    assert.equal((await playing).ok, true);
    assert.equal((await send("status")).result.phase, "ready");
  }, { failFirstWarm: true });
});

test("GPU initialization failure starts a clean CPU worker", async () => {
  await withEngine(async ({ send, workers }) => {
    assert.equal((await send("warm")).result.ready, true);
    assert.equal(workers.length, 2);
    assert.equal(workers[0].terminated, true);
    assert.deepEqual(workers.map(worker => worker.device), ["webgpu", "wasm"]);
  }, { options: { useGpu: true }, failFirstWarm: true });
});

test("GPU device loss replays pending requests once without losing callers", async () => {
  await withEngine(async ({ send, requests, workers, reached }) => {
    const a = send("synthesize"), b = send("synthesize");
    await reached(2);
    requests[0].fail();
    await reached(4);
    assert.equal(workers.length, 2);
    assert.deepEqual(requests.slice(2).map(r => r.requestId), requests.slice(0, 2).map(r => r.requestId));
    requests[0].finish(); // Late events from the dead worker must be ignored.
    requests[2].finish(); requests[3].finish();
    assert.equal((await a).ok, true); assert.equal((await b).ok, true);
    const c = send("synthesize"); await reached(5); requests[4].fail();
    assert.equal((await c).ok, false);
    assert.equal(workers.length, 2);
  }, { options: { useGpu: true } });
});
