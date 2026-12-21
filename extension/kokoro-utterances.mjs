export class KokoroTokenLimitError extends Error {}

// Let the tokenizer decide whether the whole sentence fits. Each successful
// call produces its own intonation and lead-in, so every extra cut is audible.
export async function generateKokoroUtterances(text, generate) {
  try {
    await generate(text);
  } catch (error) {
    if (!(error instanceof KokoroTokenLimitError)) throw error;
    const split = overflowSplitIndex(text);
    if (split <= 0 || split >= text.length) throw error;
    await generateKokoroUtterances(text.slice(0, split).trimEnd(), generate);
    await generateKokoroUtterances(text.slice(split).trimStart(), generate);
  }
}

function overflowSplitIndex(text) {
  const middle = Math.floor(text.length / 2);
  // Keep punctuation with the preceding clause. Requiring following whitespace
  // avoids dots in filenames and commas or periods inside numbers.
  for (const pattern of [/[.,;:!?…–—]["'’”)\]]*(?=\s)/gu, /\s+/gu]) {
    let closest = -1;
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length;
      if (closest < 0 || Math.abs(end - middle) < Math.abs(closest - middle)) closest = end;
    }
    if (closest >= 0) return closest;
  }
  // Only a single over-limit unbroken token needs a cut inside a word.
  return middle > 0 && text.codePointAt(middle - 1) > 0xffff ? middle + 1 : middle;
}
