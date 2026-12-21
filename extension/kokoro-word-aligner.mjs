// V2-A: use 5 ms audio features and Kokoro's duration, pitch and energy
// tracks to predict separate seek, highlight and end times. The worker keeps
// the native timings if refinement fails. See docs/browser-kokoro.md.

const SAMPLE_RATE = 24000;
const HOP_SAMPLES = 120; // 5 ms @ 24 kHz
const FFT_SIZE = 256;
const N_BINS = FFT_SIZE / 2 + 1;
const N_MELS = 24;
const FRAME_CHANNELS = 30; // 28 real-time audio + normalized log1p(F0) + normalized N
const WINDOW_HALF = 20;
const WINDOW_LEN = 41; // +-100 ms at 5 ms step
const META_DIM = 60; // 51 F1_nostyle + 8 local contDur + cumulative quantization drift
const TOK_OFFSETS = [-4, -3, -2, -1, 0, 1, 2, 3];
const SEEK_RESIDUAL_CLIP_MS = 85;
const HL_OFFSET_CLIP_MS = 45;
const END_RESIDUAL_CLIP_MS = 95;
const MIN_WORD_GAP_SEC = 0.005;
const MIN_READABLE_DWELL_SEC = 0.085;

const VOICELESS_STOPS = new Set(["p", "t", "k"]);
const VOICED_STOPS = new Set(["b", "d", "ɡ", "g", "ɾ"]);
const FRICATIVES = new Set(["f", "v", "θ", "ð", "s", "z", "ʃ", "ʒ", "h"]);
const NASALS = new Set(["m", "n", "ŋ"]);
const LIQUIDS_GLIDES = new Set(["l", "ɹ", "r", "w", "j"]);
const VOWELS = new Set(["a", "e", "i", "o", "u", "æ", "ɑ", "ɒ", "ɔ", "ə", "ɛ", "ɪ", "ʊ", "ʌ", "ɐ", "ɚ", "ɜ", "ᵻ"]);

// Training-set statistics for models/word-aligner.onnx, in rawMeta order.
const META_MEAN = new Float32Array([
  0.094411, 0.094411, 0.5, 328.812866, 252.700241, 303.960907, 76.224052, 77.877548,
  13.401945, 4.357505, 3.847453, 3.953966, 0.131076, 0.27793, 70.869576, 2.034518,
  75.888054, 2.02967, 66.889191, 2.059503, 15.641551, 3.245136, 79.787849, 1.733132,
  105.466461, 1.995315, 78.640121, 2.125057, 84.383339, 2.356334, 0.143178, 0.085822,
  0.18996, 0.137452, 0.086505, 0.262672, 0.0, 0.157362, 0.084553, 0.232709,
  0.054688, 0.135988, 0.3347, 0.0, 0.069686, 0.021569, 0.079023, 0.107229,
  0.096428, 0.590377, 0.0, 2.048851, 2.040019, 2.072701, 3.255415, 1.744141,
  2.007056, 2.135758, 2.364496, 8.497639
]);
const META_SCALE = new Float32Array([
  0.292399, 0.292399, 0.318068, 290.801483, 234.40741, 299.990112, 68.831757, 71.463341,
  2.762764, 2.842553, 2.702624, 3.021578, 0.337483, 0.76551, 50.60672, 1.853001,
  42.630669, 2.247525, 38.899357, 2.698434, 10.45307, 3.452276, 35.960129, 0.639023,
  46.183956, 1.066519, 46.865929, 1.166966, 47.658333, 1.970652, 0.350254, 0.280101,
  0.39227, 0.344324, 0.281109, 0.440086, 1.0, 0.364142, 0.278216, 0.422558,
  0.22737, 0.342776, 0.471885, 1.0, 0.254617, 0.145273, 0.269774, 0.309404,
  0.295177, 0.491764, 1.0, 1.831807, 2.231623, 2.682175, 3.433221, 0.570259,
  1.027272, 1.135343, 1.953414, 33.967247
]);

// Precomputed DSP lookup tables (initialized once)
const HANN = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) HANN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));

const BIT_REV = new Uint16Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  let x = i, r = 0;
  for (let b = 0; b < 8; b++) { r = (r << 1) | (x & 1); x >>= 1; }
  BIT_REV[i] = r;
}

const COS_T = new Float32Array(FFT_SIZE / 2);
const SIN_T = new Float32Array(FFT_SIZE / 2);
for (let i = 0; i < FFT_SIZE / 2; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  COS_T[i] = Math.cos(angle);
  SIN_T[i] = Math.sin(angle);
}

const { melFb: MEL_FB, melRanges: MEL_RANGES } = buildMelFilterbank();
const HF_START_BIN = Math.ceil((2500 * FFT_SIZE) / SAMPLE_RATE);

const reBuf = new Float32Array(FFT_SIZE);
const imBuf = new Float32Array(FFT_SIZE);
const powBuf = new Float32Array(N_BINS);

function buildMelFilterbank() {
  const hzToMel = f => 2595 * Math.log10(1 + f / 700);
  const melToHz = m => 700 * (Math.pow(10, m / 2595) - 1);
  const mMin = hzToMel(80), mMax = hzToMel(10000);
  const hzPts = new Float32Array(N_MELS + 2);
  for (let i = 0; i < N_MELS + 2; i++) hzPts[i] = melToHz(mMin + ((mMax - mMin) * i) / (N_MELS + 1));
  const melFb = new Float32Array(N_MELS * N_BINS);
  const melRanges = [];
  for (let m = 0; m < N_MELS; m++) {
    const fl = hzPts[m], fc = hzPts[m + 1], fr = hzPts[m + 2];
    let sum = 0, lo = N_BINS, hi = -1;
    for (let k = 0; k < N_BINS; k++) {
      const freq = (k * (SAMPLE_RATE / 2)) / (N_BINS - 1);
      const up = (freq - fl) / Math.max(1e-6, fc - fl);
      const down = (fr - freq) / Math.max(1e-6, fr - fc);
      const w = Math.max(0, Math.min(up, down));
      melFb[m * N_BINS + k] = w;
      if (w > 0) {
        sum += w;
        if (k < lo) lo = k;
        hi = k;
      }
    }
    if (sum > 0) for (let k = lo; k <= hi; k++) melFb[m * N_BINS + k] /= sum;
    melRanges.push([lo, hi]);
  }
  return { melFb, melRanges };
}

function percentileLinear(values, q) {
  const sorted = Float32Array.from(values).sort();
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function resampleTrackLinear(track, targetLen) {
  const out = new Float32Array(targetLen);
  if (!track || !track.length) return out;
  const srcLen = track.length;
  if (srcLen === 1 || targetLen === 1) {
    out.fill(Number(track[0]) || 0);
    return out;
  }
  const scale = (srcLen - 1) / (targetLen - 1);
  for (let i = 0; i < targetLen; i++) {
    const pos = i * scale;
    const lo = Math.floor(pos);
    const hi = Math.min(srcLen - 1, lo + 1);
    const frac = pos - lo;
    const v0 = Number(track[lo]) || 0;
    const v1 = Number(track[hi]) || 0;
    out[i] = v0 + (v1 - v0) * frac;
  }
  return out;
}

export function extractNormalizedAudioFrames(samples, f0Track = null, nTrack = null) {
  const n = samples.length;
  const nFrames = Math.max(1, Math.floor((n - FFT_SIZE) / HOP_SAMPLES) + 1);
  const frames = new Float32Array(nFrames * FRAME_CHANNELS);
  const lrmsCol = new Float32Array(nFrames);

  let melSum = 0;
  let melSqSum = 0;

  for (let f = 0; f < nFrames; f++) {
    const base = f * HOP_SAMPLES;
    let sumSq = 0, zc = 0;
    let prev = base < n ? samples[base] : 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = base + i < n ? samples[base + i] : 0;
      sumSq += s * s;
      if (i > 0 && prev * s < 0) zc++;
      prev = s;
      const rev = BIT_REV[i];
      reBuf[rev] = s * HANN[i];
      imBuf[rev] = 0;
    }

    for (let size = 2; size <= FFT_SIZE; size <<= 1) {
      const half = size >> 1;
      const step = FFT_SIZE / size;
      for (let i = 0; i < FFT_SIZE; i += size) {
        for (let j = 0; j < half; j++) {
          const tw = j * step;
          const wr = COS_T[tw], wi = SIN_T[tw];
          const k = i + j, l = k + half;
          const tr = wr * reBuf[l] - wi * imBuf[l];
          const ti = wr * imBuf[l] + wi * reBuf[l];
          reBuf[l] = reBuf[k] - tr;
          imBuf[l] = imBuf[k] - ti;
          reBuf[k] += tr;
          imBuf[k] += ti;
        }
      }
    }

    let totPow = 1e-12, hfPow = 0;
    for (let k = 0; k < N_BINS; k++) {
      const p = reBuf[k] * reBuf[k] + imBuf[k] * imBuf[k];
      powBuf[k] = p;
      totPow += p;
      if (k >= HF_START_BIN) hfPow += p;
    }

    const row = f * FRAME_CHANNELS;
    for (let m = 0; m < N_MELS; m++) {
      const [lo, hi] = MEL_RANGES[m];
      let e = 1e-7;
      const mOff = m * N_BINS;
      for (let k = lo; k <= hi; k++) e += powBuf[k] * MEL_FB[mOff + k];
      const lm = Math.log(e);
      frames[row + m] = lm;
      melSum += lm;
      melSqSum += lm * lm;
    }

    const lrms = Math.log(Math.sqrt(sumSq / FFT_SIZE + 1e-12) + 1e-6);
    lrmsCol[f] = lrms;
    frames[row + 24] = lrms;
    frames[row + 25] = zc / (FFT_SIZE - 1);
    frames[row + 26] = hfPow / totPow;

    if (f > 0) {
      const prevRow = (f - 1) * FRAME_CHANNELS;
      let fluxSq = 0;
      for (let m = 0; m < N_MELS; m++) {
        const d = frames[row + m] - frames[prevRow + m];
        if (d > 0) fluxSq += d * d;
      }
      frames[row + 27] = Math.min(4.0, Math.sqrt(fluxSq / N_MELS) / 3.0);
    }
  }

  // Per-utterance audio normalization matching training exactly
  const melCount = nFrames * N_MELS;
  const melMean = melSum / melCount;
  const melStd = Math.sqrt(Math.max(0, melSqSum / melCount - melMean * melMean)) + 1e-4;
  const lrmsP95 = percentileLinear(lrmsCol, 0.95);

  // Channel 28: Kokoro internal F0 (80 fps -> 200 fps, log1p, voiced z-score)
  const f0Resampled = resampleTrackLinear(f0Track, nFrames);
  const f0Log = new Float32Array(nFrames);
  let f0Sum = 0, f0SqSum = 0, f0Count = 0;
  for (let f = 0; f < nFrames; f++) {
    const v = Math.log1p(Math.max(0, f0Resampled[f]));
    f0Log[f] = v;
    if (v > 0.1) { f0Sum += v; f0SqSum += v * v; f0Count++; }
  }
  const f0Mean = f0Count > 0 ? f0Sum / f0Count : 0;
  const f0Std = (f0Count > 0 ? Math.sqrt(Math.max(0, f0SqSum / f0Count - f0Mean * f0Mean)) : 0) + 0.15;

  // Channel 29: Kokoro internal N energy (80 fps -> 200 fps, utterance z-score)
  const nResampled = resampleTrackLinear(nTrack, nFrames);
  let nSum = 0, nSqSum = 0;
  for (let f = 0; f < nFrames; f++) { nSum += nResampled[f]; nSqSum += nResampled[f] * nResampled[f]; }
  const nMean = nSum / nFrames;
  const nStd = Math.sqrt(Math.max(0, nSqSum / nFrames - nMean * nMean)) + 1e-4;
  const hasN = Boolean(nTrack && nTrack.length);

  for (let f = 0; f < nFrames; f++) {
    const row = f * FRAME_CHANNELS;
    for (let m = 0; m < N_MELS; m++) {
      frames[row + m] = (frames[row + m] - melMean) / melStd;
    }
    frames[row + 24] = Math.max(-8.0, Math.min(1.5, frames[row + 24] - lrmsP95));
    frames[row + 28] = f0Count > 0 && f0Log[f] > 0.1
      ? Math.max(-3.0, Math.min(3.0, (f0Log[f] - f0Mean) / f0Std))
      : -2.0;
    frames[row + 29] = hasN
      ? Math.max(-5.0, Math.min(5.0, (nResampled[f] - nMean) / nStd))
      : 0.0;
  }

  return { frames, nFrames };
}

function writePhoneClass(dest, offset, phone) {
  dest[offset + 0] = VOICELESS_STOPS.has(phone) ? 1 : 0;
  dest[offset + 1] = VOICED_STOPS.has(phone) ? 1 : 0;
  dest[offset + 2] = FRICATIVES.has(phone) ? 1 : 0;
  dest[offset + 3] = NASALS.has(phone) ? 1 : 0;
  dest[offset + 4] = LIQUIDS_GLIDES.has(phone) ? 1 : 0;
  dest[offset + 5] = VOWELS.has(phone) ? 1 : 0;
  dest[offset + 6] = phone === " " ? 1 : 0;
}

export function buildAlignerInputs(wordMeta, samples, { inputIds, durations, contDurations = null, f0Track = null, nTrack = null, durationMs }) {
  const W = wordMeta.length;
  const { frames, nFrames } = extractNormalizedAudioFrames(samples, f0Track, nTrack);
  const patch = new Float32Array(W * FRAME_CHANNELS * WINDOW_LEN);
  const tokIds = new BigInt64Array(W * 8);
  const meta = new Float32Array(W * META_DIM);
  const rawMeta = new Float32Array(META_DIM);
  const nTok = inputIds.length;
  const bosIntDur = Number(durations[0] || 0);

  // Cumulative quantization drift up to each token (contDur - intDur, in frames)
  const cumQuant = new Float32Array(nTok + 1);
  for (let ti = 0; ti < nTok; ti++) {
    const idV = Number(durations[ti] || 0);
    const cdV = contDurations && ti < contDurations.length ? Number(contDurations[ti]) : idV;
    cumQuant[ti + 1] = cumQuant[ti] + (cdV - idV);
  }

  for (let i = 0; i < W; i++) {
    const cur = wordMeta[i];
    const prev = i > 0 ? wordMeta[i - 1] : null;
    const next = i + 1 < W ? wordMeta[i + 1] : null;

    // 1. Local [30, 41] patch centered on cur.startMs (channel-first)
    const centerFrame = Math.round(cur.startMs / 5);
    const patchBase = i * FRAME_CHANNELS * WINDOW_LEN;
    for (let k = 0; k < WINDOW_LEN; k++) {
      const t = Math.max(0, Math.min(nFrames - 1, centerFrame + k - WINDOW_HALF));
      const srcRow = t * FRAME_CHANNELS;
      for (let ch = 0; ch < FRAME_CHANNELS; ch++) {
        patch[patchBase + ch * WINDOW_LEN + k] = frames[srcRow + ch];
      }
    }

    // 2. 60-dim standardized metadata + 8 token IDs around tokStart
    const ks = cur.startMs, ke = cur.endMs;
    const pe = prev ? prev.endMs : 0;
    const ns = next ? next.startMs : durationMs;
    const ts = cur.tokStart;
    const phones = cur.phones || [];
    const prevPhones = prev?.phones || [];
    const nextPhones = next?.phones || [];

    rawMeta[0] = i === 0 ? 1 : 0;
    rawMeta[1] = i === W - 1 ? 1 : 0;
    rawMeta[2] = i / Math.max(1, W - 1);
    rawMeta[3] = ke - ks;
    rawMeta[4] = prev ? prev.endMs - prev.startMs : 0;
    rawMeta[5] = next ? next.endMs - next.startMs : 0;
    rawMeta[6] = prev ? ks - pe : ks;
    rawMeta[7] = ns - ke;
    rawMeta[8] = bosIntDur;
    rawMeta[9] = phones.length;
    rawMeta[10] = prevPhones.length;
    rawMeta[11] = nextPhones.length;
    rawMeta[12] = cur.hasStressStart ? 1 : 0;
    rawMeta[13] = Number(cur.stressDurInt || 0);

    for (let tIdx = 0; tIdx < 8; tIdx++) {
      const pos = ts >= 0 ? ts + TOK_OFFSETS[tIdx] : -1;
      const valid = pos >= 0 && pos < nTok;
      const tid = valid ? Number(inputIds[pos]) : 0;
      const idV = valid ? Number(durations[pos]) : 0;
      const cdV = valid ? (contDurations && pos < contDurations.length ? Number(contDurations[pos]) : idV) : 0;
      tokIds[i * 8 + tIdx] = BigInt(tid);
      rawMeta[14 + tIdx * 2] = tid;
      rawMeta[15 + tIdx * 2] = idV;
      rawMeta[51 + tIdx] = cdV;
    }

    writePhoneClass(rawMeta, 30, prevPhones.length ? prevPhones[prevPhones.length - 1] : "");
    writePhoneClass(rawMeta, 37, phones.length ? phones[0] : "");
    writePhoneClass(rawMeta, 44, phones.length > 1 ? phones[1] : "");
    rawMeta[59] = ts >= 0 ? cumQuant[Math.max(0, Math.min(nTok, ts))] * 25.0 : 0;

    const metaBase = i * META_DIM;
    for (let j = 0; j < META_DIM; j++) {
      const z = (rawMeta[j] - META_MEAN[j]) / META_SCALE[j];
      meta[metaBase + j] = Math.max(-8.0, Math.min(8.0, z));
    }
  }

  return { patch, tokIds, meta, wordCount: W };
}

// Subtract the cumulative minimum gaps, then pool adjacent blocks whose
// means are out of order. Adding the gaps back preserves short-word dwell.
function projectPavaMinGaps(rawStarts, baseStarts, durationSeconds) {
  const W = rawStarts.length;
  const cumG = new Float64Array(W);
  for (let i = 1; i < W; i++) {
    const kd = Math.max(MIN_WORD_GAP_SEC, baseStarts[i] - baseStarts[i - 1]);
    const minGap = kd >= MIN_READABLE_DWELL_SEC
      ? Math.min(kd, Math.max(MIN_READABLE_DWELL_SEC, 0.72 * kd))
      : Math.max(MIN_WORD_GAP_SEC, 0.85 * kd);
    cumG[i] = cumG[i - 1] + minGap;
  }

  const blocks = [];
  for (let i = 0; i < W; i++) {
    blocks.push([rawStarts[i] - cumG[i], 1]);
    while (
      blocks.length >= 2 &&
      blocks[blocks.length - 2][0] / blocks[blocks.length - 2][1] >
        blocks[blocks.length - 1][0] / blocks[blocks.length - 1][1]
    ) {
      const top = blocks.pop();
      blocks[blocks.length - 1][0] += top[0];
      blocks[blocks.length - 1][1] += top[1];
    }
  }

  const starts = new Float64Array(W);
  let cursor = 0;
  for (let b = 0; b < blocks.length; b++) {
    const meanVal = blocks[b][0] / blocks[b][1];
    const count = blocks[b][1];
    for (let k = 0; k < count; k++) {
      starts[cursor] = meanVal + cumG[cursor];
      cursor++;
    }
  }

  if (starts[0] < 0) {
    const shift = -starts[0];
    for (let i = 0; i < W; i++) starts[i] += shift;
  }
  const maxStart = Math.max(0, durationSeconds - MIN_WORD_GAP_SEC);
  if (starts[W - 1] > maxStart) {
    const shiftBack = Math.min(starts[0], starts[W - 1] - maxStart);
    for (let i = 0; i < W; i++) starts[i] -= shiftBack;
    if (starts[W - 1] > maxStart && starts[W - 1] > starts[0]) {
      const scale = (maxStart - starts[0]) / (starts[W - 1] - starts[0]);
      for (let i = 0; i < W; i++) starts[i] = starts[0] + (starts[i] - starts[0]) * scale;
    }
  }
  for (let i = 0; i < W; i++) {
    const floor = i > 0 ? starts[i - 1] : 0;
    starts[i] = Math.max(floor, Math.min(durationSeconds, starts[i]));
  }
  return starts;
}

export function applyDecoupledWordResiduals(timings, outputsFlat, offsetSeconds, durationSeconds) {
  const W = timings.length;
  if (!W || !outputsFlat || outputsFlat.length !== W * 3) return null;
  for (let i = 0; i < outputsFlat.length; i++) {
    if (!Number.isFinite(outputsFlat[i])) return null;
  }

  const base = new Float64Array(W);
  const rawSeek = new Float64Array(W);
  const rawHl = new Float64Array(W);
  const rawEnd = new Float64Array(W);
  for (let i = 0; i < W; i++) {
    base[i] = timings[i].start - offsetSeconds;
    const baseEnd = timings[i].end - offsetSeconds;
    const seekDelta = Math.max(-SEEK_RESIDUAL_CLIP_MS, Math.min(SEEK_RESIDUAL_CLIP_MS, outputsFlat[i * 3])) / 1000;
    const hlOffset = Math.max(0, Math.min(HL_OFFSET_CLIP_MS, outputsFlat[i * 3 + 1])) / 1000;
    const endDelta = Math.max(-END_RESIDUAL_CLIP_MS, Math.min(END_RESIDUAL_CLIP_MS, outputsFlat[i * 3 + 2])) / 1000;
    rawSeek[i] = base[i] + seekDelta;
    rawHl[i] = rawSeek[i] + hlOffset;
    rawEnd[i] = baseEnd + endDelta;
  }

  const hl = projectPavaMinGaps(rawHl, base, durationSeconds);

  // Click-to-seek stays strictly monotonic (>= 5 ms apart) and never later than visual highlightStart
  const maxSeek = Math.max(0, durationSeconds - MIN_WORD_GAP_SEC);
  const seek = new Float64Array(W);
  for (let i = 0; i < W; i++) {
    let s = Math.max(0, Math.min(maxSeek, rawSeek[i]));
    if (i > 0) s = Math.max(seek[i - 1] + MIN_WORD_GAP_SEC, s);
    s = Math.min(s, hl[i]);
    if (i > 0 && s < seek[i - 1]) s = seek[i - 1];
    seek[i] = Math.max(0, Math.min(durationSeconds, s));
  }

  return timings.map((timing, i) => {
    const start = offsetSeconds + seek[i];
    const highlightStart = offsetSeconds + Math.max(seek[i], hl[i]);
    const maxEndLocal = i + 1 < W ? Math.max(seek[i], hl[i + 1]) : durationSeconds;
    const endLocal = Math.max(seek[i], Math.min(maxEndLocal, rawEnd[i]));
    return { word: timing.word, start, highlightStart, end: offsetSeconds + endLocal };
  });
}

export async function loadWordAlignerSession(ort, modelUrl) {
  const response = await fetch(modelUrl);
  if (!response.ok) throw new Error(`Failed to load word aligner (${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
}

export async function refineWordTimingsWithModel(
  timings,
  wordMeta,
  samples,
  { inputIds, durations, contDurations = null, f0Track = null, nTrack = null, offsetSeconds = 0, durationSeconds = 0, session, TensorCtor }
) {
  if (!session || !TensorCtor || !timings?.length || timings.length !== wordMeta?.length || !samples?.length) {
    return null;
  }
  if (!f0Track?.length || !nTrack?.length || contDurations?.length !== inputIds.length) return null;
  const durSec = durationSeconds > 0 ? durationSeconds : samples.length / SAMPLE_RATE;
  const { patch, tokIds, meta, wordCount } = buildAlignerInputs(wordMeta, samples, {
    inputIds,
    durations,
    contDurations,
    f0Track,
    nTrack,
    durationMs: durSec * 1000
  });
  const feeds = {
    patch: new TensorCtor("float32", patch, [wordCount, FRAME_CHANNELS, WINDOW_LEN]),
    tok_ids: new TensorCtor("int64", tokIds, [wordCount, 8]),
    meta: new TensorCtor("float32", meta, [wordCount, META_DIM])
  };
  const output = await session.run(feeds);
  return applyDecoupledWordResiduals(timings, output.outputs_ms?.data, offsetSeconds, durSec);
}
