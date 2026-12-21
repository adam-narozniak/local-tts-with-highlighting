const assert = require("node:assert/strict");
const test = require("node:test");
require("../../../extension/core/tokenization.js");

const fixture = require("../../fixtures/kokoro-duration-cases.json");
const { prepareSpeechText } = require("../../../extension/core/speech-preparation.js");

async function capturedTimings(index, offset = 0) {
  const { durationWordTimings } = await import("../../../extension/kokoro-timing.mjs");
  const c = fixture.cases[index];
  return durationWordTimings(c.part, c.phonemes, c.durations, c.ids, fixture.vocab, offset, c.spokenText);
}

test("the reported answer keeps native word boundaries across every passage", async () => {
  const expectedStarts = [
    [0.25, 0.45, 0.8, 1.225, 2.2, 2.325, 2.6, 3.075, 3.225, 3.675, 4.1, 4.975, 5.5, 5.625, 5.75, 6.225],
    [0.3, 0.5, 1.05, 1.475, 1.65, 1.75],
    [0.25, 2.1, 2.475, 2.8],
    [0.275, 0.425, 0.575, 0.975, 1.375, 1.45, 1.825],
    [0.275, 0.675, 1.475, 3.275, 3.7, 4.05]
  ];
  for (let i = 0; i < fixture.cases.length; i++) {
    const result = await capturedTimings(i);
    assert.deepEqual(result.map(word => word.word), globalThis.LocalTtsTokenization.wordsFromText(fixture.cases[i].part));
    assert.deepEqual(result.map(word => word.start), expectedStarts[i]);
    assert.ok(result.every((word, i) => word.end >= word.start && (!i || word.start >= result[i - 1].end)));
  }
});

test("GitHub includes both spoken groups and repeated occurrences keep separate times", async () => {
  const result = await capturedTimings(0, 10);
  assert.deepEqual(result.filter(word => word.word === "GitHub"), [
    { word: "GitHub", start: 10.8, end: 11.175 },
    { word: "GitHub", start: 15.75, end: 16.175 }
  ]);
});

test("invalid model durations are rejected rather than published as native timing", async () => {
  const { durationWordTimings } = await import("../../../extension/kokoro-timing.mjs");
  const c = fixture.cases[0];
  assert.deepEqual(await durationWordTimings(c.part, c.phonemes, c.durations, c.ids.map(() => 999), fixture.vocab), []);
  assert.deepEqual(await durationWordTimings(c.part, c.phonemes, [NaN, ...c.durations.slice(1)], c.ids, fixture.vocab), []);
});

test("a long written form with few spoken tokens uses estimated timings", async () => {
  const { durationWordTimings } = await import("../../../extension/kokoro-timing.mjs");
  const c = fixture.cases[0];
  const text = c.part.replace(" ", " ".repeat(2_000));
  assert.deepEqual(await durationWordTimings(text, c.phonemes, c.durations, c.ids, fixture.vocab), []);
});

// Exercise the pinned Kokoro frontend without loading a model: model inference
// is replaced by a phoneme capture, then each token receives one test frame.
async function frontendCase(text, voice = "af_heart") {
  const { KokoroTTS } = await import("kokoro-js");
  const { durationWordTimings } = await import("../../../extension/kokoro-timing.mjs");
  const tts = new KokoroTTS(null, phonemes => ({ input_ids: phonemes }));
  tts.generate_from_ids = async phonemes => phonemes;
  const spoken = prepareSpeechText(text);
  const phonemes = await tts.generate(spoken, { voice });
  const vocab = Object.fromEntries([...new Set(phonemes)].map((character, index) => [character, index + 1]));
  const ids = [0, ...Array.from(phonemes, character => vocab[character]), 0];
  const durations = ids.map((_, index) => index ? 1 : 3);
  const result = await durationWordTimings(text, phonemes, durations, ids, vocab, 0, spoken, voice.startsWith("b") ? "en" : "en-us");
  return { result, phonemes };
}

test("expanded filenames, numbers and contractions retain source-word identity", async () => {
  for (const text of ["Open server.js and .env", "Pay $12.50 in 2020, then repeat repeat.", "It's autosave; don't split it.", "😀 GitHub works", "Use archive.tar.gz now"]) {
    const { result } = await frontendCase(text);
    assert.deepEqual(result.map(word => word.word), globalThis.LocalTtsTokenization.wordsFromText(text));
    assert.ok(result.every((word, index) => word.end > word.start && (!index || word.start >= result[index - 1].end)), text);
  }
});

test("British voices use their own pronunciations for word alignment", async () => {
  const { result, phonemes } = await frontendCase("Your GitHub repository works.", "bf_emma");
  assert.deepEqual(result.map(word => word.word), ["Your", "GitHub", "repository", "works"]);
  // Boundaries are still measured in the whole utterance's duration frames.
  assert.equal(result[1].start, phonemes.indexOf("ɡ") / 40);
  assert.equal(result[2].start, phonemes.indexOf("ɹ", phonemes.indexOf("ɡ")) / 40);
});

test("reduced repeated words do not collapse into a neighbouring occurrence", async () => {
  const { result, phonemes } = await frontendCase("a a a");
  assert.deepEqual(result.map(word => Array.from(phonemes).slice(Math.round(word.start * 40), Math.round(word.end * 40)).join("")), ["ɐ", "ɐ", "ˈeɪ"]);
});

test("a tapped final t belongs to the preceding word when connected speech drops the space", async () => {
  for (const [text, left, right, joined] of [
    ["Brainstorming product features: At a high level, should a company launch a particular new product?", "At", "a", "æɾə"],
    ["Out of town.", "Out", "of", "aʊɾəv"]
  ]) {
    const {result, phonemes} = await frontendCase(text);
    const tap = phonemes.indexOf(joined) + joined.indexOf("ɾ");
    assert.ok(phonemes.includes(joined), text);
    const first = result.find(word => word.word === left);
    const second = result.find(word => word.word === right);
    // The model fixture allocates one 25 ms frame per phoneme character.
    assert.equal(first.end, (tap + 1) / 40, text);
    assert.equal(second.start, first.end, text);
  }
});

test("leading currency and filename dots belong to their word rather than the previous word", async () => {
  for (const [text, expected] of [
    ["Smith paid £12 now", ["Smith", "paid", "12", "now"]],
    ["Open server.js and .env", ["Open", "server", "js", "and", "env"]]
  ]) {
    const { result, phonemes } = await frontendCase(text);
    assert.deepEqual(result.map(word => word.word), expected);
    const sounds = result.map(word => Array.from(phonemes).slice(Math.round(word.start * 40), Math.round(word.end * 40)).join(""));
    if (text.includes("£")) {
      assert.equal(sounds[1], "pˈeɪd");
      assert.equal(sounds[2], "twˈɛlv pˈaʊndz");
    } else {
      assert.equal(sounds[3], "ænd");
      assert.equal(sounds[4], "dˈɑːt ˈɛnv");
    }
  }
});

test("currency expansion cannot consume the end of its preceding word", async () => {
  for (const [text, before, amount] of [
    ["It cost $1.11 each.", "kˈɔst", "wˈʌn dˈɑːlɚ ænd ɪlˈɛvən sˈɛnts"],
    ["I paid £1.01 for this.", "pˈeɪd", "wˈʌn pˈaʊnd ænd wˈʌn pˈɛni"]
  ]) {
    const { result, phonemes } = await frontendCase(text);
    const sounds = result.map(word => Array.from(phonemes).slice(Math.round(word.start * 40), Math.round(word.end * 40)).join(""));
    assert.equal(sounds[1], before);
    assert.equal(sounds[2], amount);
  }
});

test("reference normalization stays compatible with the pinned Kokoro frontend", async () => {
  const { normalizeKokoroText } = await import("../../../extension/kokoro-normalization.mjs");
  const { phonemize } = await import("phonemizer");
  const { KokoroTTS } = await import("kokoro-js");
  const tts = new KokoroTTS(null, phonemes => ({ input_ids: phonemes }));
  tts.generate_from_ids = async phonemes => phonemes;
  const sounds = value => value.replace(/(?<=nˈaɪn)ti(?!ː)/g, "di").replace(/r/g, "ɹ").replace(/x/g, "k").replace(/ɬ/g, "l").replace(/ʲ/g, "j").replace(/[^\p{L}]/gu, "").replace(/[ˈˌː]/gu, "");
  for (const text of ["$1.11", "$12.50", "£1.01", "$1 million", "2020", "1990s", "1100", "1905", "12:30", "9:05", "9:00", "1.23", "1,234.56", "Dr. Smith", "Mr. Jones", "yeah", "1-2"]) {
    const reference = (await phonemize(normalizeKokoroText(text), "en-us")).join(" ");
    assert.equal(sounds(reference), sounds(await tts.generate(text)), text);
  }
});

test("time expansions preserve the boundary between hours and minutes", async () => {
  for (const [text, minutes] of [["It is 9:00 now.", "əklˈɑːk"], ["It is 9:05 now.", "ˈoʊ fˈaɪv"]]) {
    const { result, phonemes } = await frontendCase(text);
    const sounds = result.map(word => Array.from(phonemes).slice(Math.round(word.start * 40), Math.round(word.end * 40)).join(""));
    assert.equal(sounds[2], "nˈaɪn");
    assert.equal(sounds[3], minutes);
  }
});

test("phonetic alignment never steals inserted word onsets across inter-word spaces", async () => {
  const { alignOwners } = await import("../../../extension/kokoro-alignment.mjs");
  const source = [
    { value: "æ", owner: 0 },
    { value: "z", owner: 0 },
    { value: " ", owner: 0 },
    { value: "w", owner: 1 },
    { value: "æ", owner: 1 },
    { value: "v", owner: 1 }
  ];
  const target = Array.from("æz dʌbəljueɪvi");
  const owners = alignOwners(source, target, true);
  assert.deepEqual(owners.slice(0, 2), [0, 0]);
  assert.deepEqual(owners.slice(3), Array(target.length - 3).fill(1));
});

test("all-caps acronyms in mixed-case clauses keep their full spoken onset on both US and UK voices", async () => {
  const cases = [
    ["af_heart", "Download pasted text as WAV audio.", 3, "æz", 4, "dˌʌbəljˌuːˌeɪvˈiː"],
    ["bf_emma", "Download pasted text as WAV audio.", 3, "az", 4, "dˌʌbəljˌuːˌeɪvˈiː"],
    ["af_heart", "Each file is verified by size and SHA 256.", 6, "ænd", 7, "ˌɛsˌeɪtʃˈeɪ"],
    ["af_heart", "Later runs use HF HUB caches.", 3, "ˌeɪtʃˈɛf", 4, "ˌeɪtʃjˌuːbˈiː"],
    ["af_heart", "Read the User Data FAQ page.", 3, "dˈeɪɾə", 4, "ˌɛfˌeɪkjˈuː"],
    ["af_heart", "Upload that ZIP file from the DOM.", 2, "zˌiːˌaɪpˈiː", 6, "dˌiːˌoʊˈɛm"],
    ["bf_emma", "Upload that ZIP file from the DOM.", 2, "zˌɛdˌaɪpˈiː", 6, "dˌiːˌəʊˈɛm"],
    ["af_heart", "DOWNLOAD WAV AUDIO NOW.", 0, "dˈaʊnloʊd", 1, "wˈæv"]
  ];
  for (const [voice, text, firstIndex, firstSound, secondIndex, secondSound] of cases) {
    const { result, phonemes } = await frontendCase(text, voice);
    const sounds = result.map(word => Array.from(phonemes).slice(Math.round(word.start * 40), Math.round(word.end * 40)).join(""));
    assert.equal(sounds[firstIndex], firstSound, `${voice}: ${text}`);
    assert.equal(sounds[secondIndex], secondSound, `${voice}: ${text}`);
  }
});

test("quoted words, unspaced em-dashes, parentheses, URLs, and Windows paths keep exact word boundaries", async () => {
  const cases = [
    ["It switches to “a” at the following vowel.", [
      ["to", "tuː"], ["a", "ˈeɪ"]
    ]],
    ["He said—was it really broken?—yesterday.", [
      ["said", "sˈɛd"], ["was", "wʌz"], ["it", "ɪt"], ["broken", "bɹˈoʊkən"], ["yesterday", "jˈɛstɚdˌeɪ"]
    ]],
    ["Wait—what—why—how—when?", [
      ["Wait", "wˈeɪt"], ["what", "wˈʌt"], ["why", "wˈaɪ"], ["how", "hˈaʊ"], ["when", "wˈɛn"]
    ]],
    ["Check foo(bar) and item(was) today.", [
      ["foo", "fˈuː"], ["bar", "bˈɑːɹ"], ["item", "ˈaɪɾəm"], ["was", "wˈʌz"]
    ]],
    ["Check C:\\docs\\notes.txt was saved.", [
      ["Check", "tʃˈɛk"], ["C", "sˈiː kˈoʊlən bˈækslæʃ"], ["docs", "dˈɑːks bˈækslæʃ"], ["notes", "nˈoʊts dˈɑːt"], ["txt", "tˈiː ˈɛks tˈiː"], ["was", "wʌz"]
    ]],
    ["Open chrome://extensions and enable Developer mode.", [
      ["chrome", "kɹˈoʊm:slˈæʃslæʃ"], ["extensions", "ɛkstˈɛnʃənz"]
    ]],
    ["The ninety Kokoro voices ran smoothly.", [
      ["ninety", "nˈaɪndi"], ["Kokoro", "kˈoʊkəɹoʊ"]
    ]]
  ];
  for (const [text, checks] of cases) {
    const { result, phonemes } = await frontendCase(text);
    const sounds = result.map(word => Array.from(phonemes).slice(Math.round(word.start * 40), Math.round(word.end * 40)).join(""));
    assert.ok(result.every((word, index) => word.end > word.start && (!index || word.start >= result[index - 1].end)), text);
    for (const [wordText, expectedSound] of checks) {
      const idx = result.findIndex(word => word.word === wordText);
      assert.ok(idx >= 0, `${text}: missing word ${wordText}`);
      assert.equal(sounds[idx], expectedSound, `${text}: ${wordText}`);
    }
  }
});

test("connected-speech function words keep their own onset consonants without leaking into adjacent words", async () => {
  for (const voice of ["af_heart", "bf_emma"]) {
    for (const [text, targetWord, expectedOnset] of [
      ["It was a bright cold day.", "was", "w"],
      ["There was a quiet pause.", "was", "w"],
      ["That was when it was off.", "was", "w"],
      ["Sometimes the word was is spoken quickly.", "was", "w"],
      ["The door was open when she arrived.", "was", "w"]
    ]) {
      const { result, phonemes } = await frontendCase(text, voice);
      const sounds = result.map(word => Array.from(phonemes).slice(Math.round(word.start * 40), Math.round(word.end * 40)).join(""));
      result.forEach((word, index) => {
        assert.ok(word.end > word.start, `${voice}: ${text} [${word.word}]`);
        if (index > 0) assert.ok(word.start >= result[index - 1].end, `${voice}: overlap in ${text}`);
        if (word.word === targetWord) {
          assert.equal(sounds[index][0], expectedOnset, `${voice}: ${text} [${word.word}] got ${sounds[index]}`);
        }
      });
    }
  }
});

test("word alignment rejects invalid predictions, bounds seek corrections and preserves short-word dwell", async () => {
  const { applyDecoupledWordResiduals } = await import("../../../extension/kokoro-word-aligner.mjs");
  const native = [
    { word: "test", start: 3.725, end: 3.975 },
    { word: "of", start: 4.0, end: 4.05 },
    { word: "highlighting", start: 4.1, end: 4.925 }
  ];
  assert.equal(applyDecoupledWordResiduals(native, [0, 0], 3, 2.2), null);
  assert.equal(applyDecoupledWordResiduals(native, [0, 0, 0, NaN, 0, 0, 0, 0, 0], 3, 2.2), null);
  const refined = applyDecoupledWordResiduals(native, [400, 0, 0, 35, 0, 0, -35, 25, 0], 3, 2.2);
  assert.ok(Math.abs(refined[0].start - 3.810) < 1e-6);
  assert.ok(refined[2].highlightStart - refined[1].highlightStart >= 0.0849);
  assert.ok(refined[2].start <= refined[2].highlightStart);
  assert.ok(refined[1].end >= refined[1].start);
  assert.ok(refined[1].end <= refined[2].highlightStart);
});

test("the bundled word aligner runs in WASM with Kokoro token metadata and audio features", async t => {
  const fs = require("node:fs");
  const path = require("node:path");
  const ort = require("onnxruntime-web");
  ort.env.wasm.numThreads = 1;
  const { durationWordTimingsWithMetadata } = await import("../../../extension/kokoro-timing.mjs");
  const {
    buildAlignerInputs,
    refineWordTimingsWithModel
  } = await import("../../../extension/kokoro-word-aligner.mjs");

  const c = fixture.cases[0];
  const { timings, wordMeta } = await durationWordTimingsWithMetadata(
    c.part, c.phonemes, c.durations, c.ids, fixture.vocab, 0, c.spokenText
  );
  assert.equal(timings.length, wordMeta.length);
  assert.ok(wordMeta.every(m => Array.isArray(m.phones) && m.phones.length > 0 && Number.isInteger(m.tokStart)));

  // Real-time feature extraction (30 channels incl. F0/N, 60 meta dims incl. contDur) & bundled ONNX execution
  const durSec = Math.max(c.durations.reduce((a, b) => a + b, 0) / 40, 1);
  const samples = new Float32Array(Math.round(durSec * 24000));
  for (let i = 0; i < samples.length; i++) samples[i] = 0.06 * Math.sin(i * 0.09);
  const f0Track = Float32Array.from({ length: 80 }, (_, i) => (i % 10 < 7 ? 180 + i : 0));
  const nTrack = Float32Array.from({ length: 80 }, (_, i) => -2 + 0.02 * i);
  const inputs = buildAlignerInputs(wordMeta, samples, {
    inputIds: c.ids, durations: c.durations, contDurations: c.durations, f0Track, nTrack, durationMs: durSec * 1000
  });
  assert.equal(inputs.patch.length, wordMeta.length * 30 * 41);
  assert.equal(inputs.tokIds.length, wordMeta.length * 8);
  assert.equal(inputs.meta.length, wordMeta.length * 60);
  assert.ok(inputs.patch.every(Number.isFinite));
  assert.ok(inputs.meta.every(v => Number.isFinite(v) && v >= -8 && v <= 8));

  const modelBytes = new Uint8Array(fs.readFileSync(path.join(__dirname, "../../../extension/models/word-aligner.onnx")));
  const session = await ort.InferenceSession.create(modelBytes, { executionProviders: ["wasm"] });
  t.after(() => session.release());
  const options = {
    inputIds: c.ids, durations: c.durations, contDurations: c.durations, f0Track, nTrack,
    offsetSeconds: 0, durationSeconds: durSec, session, TensorCtor: ort.Tensor
  };
  assert.equal(await refineWordTimingsWithModel(timings, wordMeta, samples, { ...options, f0Track: null }), null);
  const refined = await refineWordTimingsWithModel(timings, wordMeta, samples, options);
  assert.equal(refined.length, timings.length);
  for (let i = 0; i < refined.length; i++) {
    assert.equal(refined[i].word, timings[i].word);
    assert.ok(Number.isFinite(refined[i].start) && Number.isFinite(refined[i].highlightStart) && Number.isFinite(refined[i].end));
    assert.ok(refined[i].start >= 0 && refined[i].highlightStart >= refined[i].start - 1e-9);
    assert.ok(refined[i].end >= refined[i].start && refined[i].end <= durSec + 1e-6);
    if (i > 0) {
      assert.ok(refined[i].highlightStart >= refined[i - 1].highlightStart + 0.0049);
      assert.ok(refined[i].start >= refined[i - 1].start - 1e-9);
      assert.ok(refined[i].highlightStart >= refined[i - 1].end - 1e-9);
    }
  }
});
