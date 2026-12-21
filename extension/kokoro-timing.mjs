import { phonemize } from "phonemizer";
import { normalizeKokoroReferences } from "./kokoro-normalization.mjs";
import { alignOwners } from "./kokoro-alignment.mjs";

// Match kokoro-js 1.2.1's clause split and post-phonemization rewrites so
// reference pronunciations align cleanly with the synthesized phoneme stream.
const KOKORO_PUNCTUATION = /(\s*[;:,.!?¡¿—…"«»“”(){}\[\]]+\s*)+/gu;
const PUNCTUATION_SEPARATOR = /[;:,.!?¡¿—…"«»“”(){}\[\]]/u;
const MIXED_CASE_ANCHOR = "notebooks";
const anchorPhonesCache = new Map();

// Align sounds, not spaces: one displayed word can contain several spoken
// groups (GitHub, numbers), and a URL can join several displayed words into one
// group. Reference pronunciations locate words in the *unchanged* sentence's
// native duration sequence. Contextual pronunciation differences stay local.
export async function durationWordTimings(text, phonemes, durations, inputIds, vocab, offsetSeconds = 0, spokenText = text, language = "en-us") {
  return (await durationWordTimingsWithMetadata(text, phonemes, durations, inputIds, vocab, offsetSeconds, spokenText, language)).timings;
}

export async function durationWordTimingsWithMetadata(text, phonemes, durations, inputIds, vocab, offsetSeconds = 0, spokenText = text, language = "en-us") {
  // Text that normalizes to very few phonemes can fit Kokoro but still require
  // a huge character-alignment matrix. Estimate its timings and keep the audio intact.
  if ((text.length + 1) * (spokenText.length + 1) > 4_000_000) return { timings: [], wordMeta: [] };
  const words = globalThis.LocalTtsTokenization.wordRangesFromText(text);
  const phones = timedPhones(phonemes, durations, inputIds, vocab);
  if (!words.length || !phones.length) return { timings: [], wordMeta: [] };

  // Carry source ownership through filename expansion, so "J S" and "dot"
  // do not introduce fictitious page words. Punctuation belongs to the word
  // before it, unless whitespace separates it from that word ("Pay £12",
  // "and .env"). Leading symbols then belong to the following word.
  let wordIndex = 0, textOffset = 0;
  const source = Array.from(text, character => {
    while (wordIndex + 1 < words.length && textOffset >= words[wordIndex + 1].start) wordIndex++;
    const owner = wordIndex + 1 < words.length && textOffset >= words[wordIndex].end
      && /\s/u.test(text.slice(words[wordIndex].end, textOffset + character.length)) ? wordIndex + 1 : wordIndex;
    textOffset += character.length;
    return { value: character.toLowerCase(), owner };
  });
  const spoken = Array.from(spokenText);
  const owners = mapCharacterOwners(source, spoken.map(character => character.toLowerCase()));
  const references = words.map(() => "");
  spoken.forEach((character, index) => { references[owners[index]] += character; });
  const normalizedReferences = normalizeKokoroReferences(references);
  const mixedAtOffset = mixedCaseClauseMask(normalizedReferences.join(""));
  const expected = [];
  let cursor = 0;
  for (let owner = 0; owner < normalizedReferences.length; owner++) {
    const reference = normalizedReferences[owner];
    let segmentStart = 0;
    const pieces = [];
    for (const match of reference.matchAll(KOKORO_PUNCTUATION)) {
      if (segmentStart < match.index) pieces.push({ text: reference.slice(segmentStart, match.index), offset: cursor + segmentStart });
      segmentStart = match.index + match[0].length;
    }
    if (segmentStart < reference.length) pieces.push({ text: reference.slice(segmentStart), offset: cursor + segmentStart });
    cursor += reference.length;

    let emittedForOwner = false;
    for (const piece of pieces) {
      const leading = piece.text.length - piece.text.trimStart().length;
      const trimmed = piece.text.trim();
      if (!trimmed) continue;
      const values = await phonemizeReferenceSegment(trimmed, mixedAtOffset[piece.offset + leading] === 1, language);
      if (!values.length) continue;
      if (emittedForOwner && expected.at(-1)?.value !== " ") expected.push({ value: " ", owner });
      for (const value of values) {
        if (value === " ") {
          if (expected.length && expected.at(-1).value !== " ") expected.push({ value: " ", owner });
        } else {
          expected.push({ value, owner });
          emittedForOwner = true;
        }
      }
    }
    if (expected.length && expected.at(-1).value !== " " && owner + 1 < normalizedReferences.length) expected.push({ value: " ", owner });
  }
  if (!expected.length) return { timings: [], wordMeta: [] };
  const phoneOwners = alignOwners(expected, phones.map(phone => phone.value), true);
  const spans = words.map(() => null);
  phones.forEach((phone, index) => {
    if (phone.value === " ") return;
    const owner = phoneOwners[index];
    if (!spans[owner]) {
      spans[owner] = {
        start: phone.start,
        end: phone.end,
        tokStart: phone.tokStart,
        phones: [phone.value],
        hasStressStart: phone.hasStress,
        stressDurInt: phone.stressDurInt
      };
    } else {
      spans[owner].end = phone.end;
      spans[owner].phones.push(phone.value);
    }
  });
  // A silent/unmatched word must not discard its neighbours' measured times.
  // It occupies the gap between those neighbours, possibly a zero-length gap.
  for (let index = 0; index < spans.length; index++) {
    if (spans[index]) continue;
    const start = spans[index - 1]?.end ?? phones[0].start;
    const end = spans.slice(index + 1).find(Boolean)?.start ?? phones.at(-1).end;
    spans[index] = { start, end: Math.max(start, end), tokStart: -1, phones: [], hasStressStart: false, stressDurInt: 0 };
  }
  const timings = words.map((word, index) => ({ word: word.text, start: offsetSeconds + spans[index].start / 40, end: offsetSeconds + spans[index].end / 40 }));
  const wordMeta = spans.map(span => ({
    startMs: span.start * 25,
    endMs: span.end * 25,
    tokStart: span.tokStart,
    phones: span.phones,
    hasStressStart: span.hasStressStart,
    stressDurInt: span.stressDurInt
  }));
  return { timings, wordMeta };
}

function mapCharacterOwners(source, spokenLower) {
  // Preserve unchanged prefix/suffix ownership directly so expansions such as
  // "C:\\docs\\notes.txt" -> "C colon backslash ..." cannot steal adjacent words.
  const owners = new Array(spokenLower.length);
  let prefix = 0;
  while (prefix < source.length && prefix < spokenLower.length && source[prefix].value === spokenLower[prefix]) {
    owners[prefix] = source[prefix].owner;
    prefix++;
  }
  let suffix = 0;
  while (
    source.length - suffix > prefix
    && spokenLower.length - suffix > prefix
    && source[source.length - 1 - suffix].value === spokenLower[spokenLower.length - 1 - suffix]
  ) {
    owners[spokenLower.length - 1 - suffix] = source[source.length - 1 - suffix].owner;
    suffix++;
  }
  if (prefix + suffix < spokenLower.length) {
    const midSource = source.slice(prefix, source.length - suffix);
    const midTarget = spokenLower.slice(prefix, spokenLower.length - suffix);
    if (midSource.length) {
      const midOwners = alignOwners(midSource, midTarget);
      for (let i = 0; i < midOwners.length; i++) owners[prefix + i] = midOwners[i];
    } else {
      const fallback = source[Math.max(0, prefix - 1)].owner;
      for (let i = prefix; i < spokenLower.length - suffix; i++) owners[i] = fallback;
    }
  }
  return owners;
}

function isMixedCaseClause(text) {
  const lower = (text.match(/\p{Ll}/gu) || []).length;
  const upper = (text.match(/\p{Lu}/gu) || []).length;
  return lower >= 4 && lower >= upper;
}

function mixedCaseClauseMask(text) {
  const mask = new Uint8Array(text.length);
  let last = 0;
  for (const match of text.matchAll(KOKORO_PUNCTUATION)) {
    if (last < match.index && isMixedCaseClause(text.slice(last, match.index))) mask.fill(1, last, match.index);
    last = match.index + match[0].length;
  }
  if (last < text.length && isMixedCaseClause(text.slice(last))) mask.fill(1, last, text.length);
  return mask;
}

function postProcessPronunciation(text, language) {
  let result = text
    .replace(/kəkˈoːɹoʊ/g, "kˈoʊkəɹoʊ")
    .replace(/kəkˈɔːɹəʊ/g, "kˈəʊkəɹəʊ")
    .replace(/ʲ/g, "j").replace(/r/g, "ɹ").replace(/x/g, "k").replace(/ɬ/g, "l")
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, " ")
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, "z");
  if (language === "en-us") result = result.replace(/(?<=nˈaɪn)ti(?!ː)/g, "di");
  return result.trim();
}

function phoneValuesFromPronunciation(pronunciation) {
  const values = [];
  for (const character of pronunciation) {
    const value = phoneValue(character);
    if (value && !(value === " " && values.at(-1) === " ")) values.push(value);
  }
  return values;
}

async function anchorPrefixPhones(language) {
  if (!anchorPhonesCache.has(language)) {
    const pron = postProcessPronunciation((await phonemize(MIXED_CASE_ANCHOR, language)).join(" "), language);
    anchorPhonesCache.set(language, phoneValuesFromPronunciation(pron).filter(value => value !== " "));
  }
  return anchorPhonesCache.get(language);
}

async function phonemizeReferenceSegment(trimmed, mixedCaseClause, language) {
  const lower = (trimmed.match(/\p{Ll}/gu) || []).length;
  const upper = (trimmed.match(/\p{Lu}/gu) || []).length;
  // Isolated all-caps words like "WAV" or "SHA" are read as shouted words by
  // eSpeak instead of spelled-out acronyms. Supply lowercase context when the
  // enclosing Kokoro clause is mixed-case so reference sounds match synthesis.
  if (mixedCaseClause && upper > 0 && !(lower >= 4 && lower >= upper)) {
    const repeats = Math.max(1, Math.ceil(upper / MIXED_CASE_ANCHOR.length));
    const prefixText = Array(repeats).fill(MIXED_CASE_ANCHOR).join(" ");
    const anchor = await anchorPrefixPhones(language);
    const pron = postProcessPronunciation((await phonemize(`${prefixText} ${trimmed}`, language)).join(" "), language);
    const values = phoneValuesFromPronunciation(pron);
    let index = 0;
    for (let repeat = 0; repeat < repeats; repeat++) {
      let matched = true;
      for (let offset = 0; offset < anchor.length; offset++) {
        if (values[index + offset] !== anchor[offset]) { matched = false; break; }
      }
      if (!matched) { index = 0; break; }
      index += anchor.length;
      if (values[index] === " ") index++;
    }
    if (index > 0) return values.slice(index);
  }
  return phoneValuesFromPronunciation(postProcessPronunciation((await phonemize(trimmed, language)).join(" "), language));
}

function phoneValue(character) {
  if (/\s/u.test(character)) return " ";
  if (/[ˈˌːˑ]/u.test(character)) return "";
  if (character === "ʲ") return "j";
  if (character === "r") return "ɹ";
  if (character === "x") return "k";
  if (character === "ɬ") return "l";
  return /\p{L}/u.test(character) ? character : "";
}

function timedPhones(phonemes, durations, inputIds, vocab) {
  if (durations.length !== inputIds?.length || !durations.length || !Array.from(durations).every(value => Number.isFinite(Number(value)) && Number(value) >= 0)) return [];
  const phones = [];
  let frame = Math.max(0, Number(durations[0]) - 3), tokenIndex = 1, stressStart = null, stressTok = -1;
  for (const character of phonemes) {
    const id = vocab[character];
    if (id === undefined) {
      if (PUNCTUATION_SEPARATOR.test(character)) {
        if (phones.length && phones.at(-1).value !== " ") phones.push({ value: " ", start: frame, end: frame, tokStart: tokenIndex, hasStress: false, stressDurInt: 0 });
        stressStart = null; stressTok = -1;
      }
      continue;
    }
    if (Number(inputIds[tokenIndex]) !== id || tokenIndex >= durations.length - 1) return [];
    const currentTok = tokenIndex++;
    const end = frame + Number(durations[currentTok]);
    const value = phoneValue(character);
    if (value === " ") {
      if (phones.length && phones.at(-1).value !== " ") phones.push({ value, start: frame, end, tokStart: currentTok, hasStress: false, stressDurInt: 0 });
      stressStart = null; stressTok = -1;
    } else if (value) {
      phones.push({
        value,
        start: stressStart ?? frame,
        end,
        tokStart: stressTok >= 0 ? stressTok : currentTok,
        hasStress: stressTok >= 0,
        stressDurInt: stressTok >= 0 ? Number(durations[stressTok]) : 0
      });
      stressStart = null; stressTok = -1;
    } else if (/[ˈˌ]/u.test(character)) {
      if (stressStart === null) { stressStart = frame; stressTok = currentTok; }
    } else if (/[ːˑ]/u.test(character) && phones.length) {
      phones.at(-1).end = end;
    } else if (PUNCTUATION_SEPARATOR.test(character)) {
      if (phones.length && phones.at(-1).value !== " ") phones.push({ value: " ", start: frame, end, tokStart: currentTok, hasStress: false, stressDurInt: 0 });
      stressStart = null; stressTok = -1;
    } else {
      stressStart = null; stressTok = -1;
    }
    frame = end;
  }
  return tokenIndex === durations.length - 1 ? phones : [];
}
