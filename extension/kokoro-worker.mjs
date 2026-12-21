import { env, Tensor, RawAudio } from "@huggingface/transformers";
import * as ort from "onnxruntime-web/webgpu";
import { KokoroTTS } from "kokoro-js";
import { prepareSpeechText } from "./core/speech-preparation.js";
import "./core/tokenization.js";
import "./core/timing.js";
import { MODEL_ID, MODEL_WEIGHTS, MODEL_FILES, MODEL_CACHE, VOICES } from "./kokoro-assets.mjs";
import { BrowserModelStore } from "./browser-model-store.mjs";
import { DURATION_OUTPUT, CONT_DUR_OUTPUT, F0_OUTPUT, N_OUTPUT, prepareKokoroModel } from "./kokoro-model.mjs";
import { durationWordTimingsWithMetadata } from "./kokoro-timing.mjs";
import { loadWordAlignerSession, refineWordTimingsWithModel } from "./kokoro-word-aligner.mjs";

import { generateKokoroUtterances, KokoroTokenLimitError } from "./kokoro-utterances.mjs";
import { encodeWav } from "./wav-encoder.mjs";

const dtype = MODEL_WEIGHTS.dtype;
const store = new BrowserModelStore();
const device = new URL(self.location.href).searchParams.get("device") === "webgpu" ? "webgpu" : "wasm";
const WORD_ALIGNER_URL = new URL("models/word-aligner.onnx", self.location.href).href;
let modelPromise, phonemes = "", vocab, durations, contDurations, f0Track, nTrack, ids;
let queue = Promise.resolve();

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = `${location.origin}/kokoro/`;
env.useBrowserCache = false;
env.useFSCache = false;
// MV3 must import the packaged WASM factory directly, never a blob script.
env.useWasmCache = false;
env.useCustomCache = true;
env.customCache = {
  async match(request) {
    const key = typeof request === "string" ? request : request.url;
    const file = MODEL_FILES.find(file => key.endsWith(`/${file.path}`));
    if (!file) return undefined;
    const response = await store.validResponse(await caches.open(MODEL_CACHE), file);
    if (!response) throw new Error("Offline voice files are missing. Open extension settings to download them again.");
    if (file.path.endsWith(".onnx")) return new Response(prepareKokoroModel(new Uint8Array(await response.arrayBuffer())));
    return response;
  },
  async put() { throw new Error("Voice files must be downloaded and verified through setup."); }
};
// The manifest isolates the offscreen page so WASM can share memory between
// threads. Leave CPU capacity for the page and cap the pool on larger machines.
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
  ? Math.min(4, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)))
  : 1;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL("vendor/onnxruntime/ort-wasm-simd-threaded.asyncify.mjs", self.location.href).href,
  wasm: new URL("vendor/onnxruntime/ort-wasm-simd-threaded.asyncify.wasm", self.location.href).href
};

async function loadModel() {
  if (!modelPromise) modelPromise = (async () => {
    const tts = await KokoroTTS.from_pretrained(MODEL_ID, { dtype, device });
    const tokenizer = tts.tokenizer;
    vocab = (await (await env.customCache.match(`${MODEL_ID}/tokenizer.json`)).json()).model.vocab;
    tts.tokenizer = (text, options) => {
      phonemes = text;
      const result = tokenizer(text, { ...options, truncation: false });
      if (result.input_ids.dims.at(-1) > 512) throw new KokoroTokenLimitError("The text exceeds Kokoro's 512-token input limit.");
      return result;
    };
    // Read every voice from the same verified extension cache, never the
    // library's separate URL-based cache or an unpinned upstream "main" URL.
    tts.generate_from_ids = async (inputIds, { voice = "af_heart", speed = 1 } = {}) => {
      ids = Array.from(inputIds.data);
      const voiceFile = MODEL_FILES.find(file => file.path === `voices/${voice}.bin`);
      const response = await store.validResponse(await caches.open(MODEL_CACHE), voiceFile);
      if (!response) throw new Error("This offline voice is missing. Please repair the download in settings.");
      const pack = new Float32Array(await response.arrayBuffer());
      const start = 256 * Math.min(Math.max(ids.length - 2, 0), 509);
      const output = await tts.model({
        input_ids: inputIds,
        style: new Tensor("float32", pack.slice(start, start + 256), [1, 256]),
        speed: new Tensor("float32", [speed], [1])
      });
      durations = output[DURATION_OUTPUT]?.data;
      contDurations = output[CONT_DUR_OUTPUT]?.data;
      f0Track = output[F0_OUTPUT]?.data;
      nTrack = output[N_OUTPUT]?.data;
      return new RawAudio(output.waveform.data, 24000);
    };
    const aligner = await loadWordAlignerSession(ort, WORD_ALIGNER_URL).catch(() => null);
    return { tts, aligner };
  })().catch(error => { modelPromise = null; throw error; });
  return modelPromise;
}

async function synthesize(payload) {
  const text = String(payload.text || "").trim();
  if (!text) throw new Error("Add text to read.");
  const voice = VOICES.find(voice => voice.id === payload.voiceId)?.id || "af_heart";
  const speed = Math.min(9, Math.max(0.05, Number(payload.speed) || 1));
  const { tts, aligner } = await loadModel();
  const chunks = [], timings = [];
  let offsetSeconds = 0, estimatedChunks = 0, mlAlignedChunks = 0, generationMs = 0, alignmentMs = 0;
  await generateKokoroUtterances(text, async part => {
    const started = performance.now();
    const spokenText = prepareSpeechText(part);
    const audio = await tts.generate(spokenText, { voice, speed });
    const generated = performance.now();
    generationMs += generated - started;
    const { timings: baseTimings, wordMeta } = await durationWordTimingsWithMetadata(
      part, phonemes, durations || [], ids, vocab, offsetSeconds, spokenText, voice.startsWith("b") ? "en" : "en-us"
    );
    let wordTimings = baseTimings;
    // The model was trained at 1× synthesis. Reader speed is applied during playback.
    if (wordTimings.length && aligner && speed === 1) {
      const refined = await refineWordTimingsWithModel(wordTimings, wordMeta, audio.audio, {
        inputIds: ids,
        durations: durations || [],
        contDurations,
        f0Track,
        nTrack,
        offsetSeconds,
        durationSeconds: audio.audio.length / 24000,
        session: aligner,
        TensorCtor: ort.Tensor
      }).catch(() => null);
      if (refined) {
        wordTimings = refined;
        mlAlignedChunks++;
      }
    }
    if (!wordTimings.length) {
      const timingWords = globalThis.LocalTtsTokenization.wordRangesFromText(part);
      wordTimings = globalThis.LocalTtsTiming.buildEstimatedTimeline({ text: part, timingWords }, audio.audio.length / 24000)
        .map(timing => ({ word: timingWords[timing.wordIndex].text, start: offsetSeconds + timing.start, end: offsetSeconds + timing.end }));
      if (timingWords.length) estimatedChunks++;
    }
    alignmentMs += performance.now() - generated;
    timings.push(...wordTimings);
    chunks.push(audio.audio);
    offsetSeconds += audio.audio.length / 24000;
  });
  const samples = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let cursor = 0;
  for (const chunk of chunks) { samples.set(chunk, cursor); cursor += chunk.length; }
  const audioBuffer = encodeWav(samples, 24000);
  const durationMs = samples.length / 24;
  return { contentType: "audio/wav", audioBuffer, metadata: {
    modelId: "kokoro-browser", voiceId: voice, engine: "browser", device, dtype, durationMs, sampleRate: 24000,
    speechBounds: { startMs: 0, endMs: durationMs },
    wordTimings: timings, generationMs, alignmentMs,
    alignment: {
      enabled: timings.length > 0,
      source: mlAlignedChunks > 0 && estimatedChunks === 0 ? "kokoro-ml-word-alignment" : "kokoro-phoneme-alignment",
      estimatedChunks
    }
  } };
}

self.onmessage = ({ data: { requestId, type, payload } }) => {
  queue = queue.catch(() => {}).then(async () => {
    try {
      const result = type === "synthesize" ? await synthesize(payload) : (await loadModel(), { ready: true, device });
      self.postMessage({ requestId, ok: true, result }, result.audioBuffer ? [result.audioBuffer] : []);
    } catch (error) { self.postMessage({ requestId, ok: false, error: error.message, retryOnCpu: device === "webgpu" }); }
  });
};
