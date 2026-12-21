// Monotone edit alignment preserves order and repeated occurrences. Inserted
// sounds inherit the preceding word; substitutions allow reduced vowels and
// other context changes without moving all subsequent word boundaries.
export function alignOwners(source, target, phonetic = false) {
  const substitution = (reference, spoken) => {
    if (reference === spoken) return 0;
    if (!phonetic) return 1;
    if (reference === " " || spoken === " ") return 3;
    // In connected speech a /t/ or /d/ can become a tap. Matching it to
    // its original consonant keeps the boundary in "at a" (æɾ | ə).
    if (spoken === "ɾ" && (reference === "t" || reference === "d")) return 0;
    return 1;
  };
  const width = target.length + 1;
  const costs = new Uint32Array((source.length + 1) * width);
  for (let i = 0; i <= source.length; i++) costs[i * width] = i;
  for (let j = 0; j <= target.length; j++) costs[j] = j;
  for (let i = 1; i <= source.length; i++) {
    for (let j = 1; j <= target.length; j++) {
      costs[i * width + j] = Math.min(
        costs[(i - 1) * width + j - 1] + substitution(source[i - 1].value, target[j - 1]),
        costs[(i - 1) * width + j] + 1,
        costs[i * width + j - 1] + 1
      );
    }
  }
  const owners = new Array(target.length);
  let i = source.length, j = target.length;
  while (j > 0) {
    const cost = costs[i * width + j];
    if (i > 0 && cost === costs[(i - 1) * width + j - 1] + substitution(source[i - 1].value, target[j - 1])) {
      owners[--j] = source[--i].owner;
    } else if (i > 0 && cost === costs[(i - 1) * width + j] + 1) {
      i--;
    } else {
      // Insertions immediately after a word-boundary space belong to the
      // following word rather than leaking across the space into the previous word.
      const ownerIndex = phonetic && i > 0 && i < source.length && source[i - 1].value === " " ? i : Math.max(0, i - 1);
      owners[--j] = source[ownerIndex].owner;
    }
  }
  return owners;
}
