import { alignOwners } from "./kokoro-alignment.mjs";

// Adapted text normalization from kokoro-js 1.2.1 (Apache-2.0, hexgrad/Xenova).
// The pinned library does not export its normalizer. Keep reference words in
// the same spoken form as synthesis; the frontend parity tests guard upgrades.
// The extension distributes the upstream license as KOKORO-LICENSE.
function normalize(text) {
  return text
    .replace(/[‘’]/g, "'").replace(/«/g, "“").replace(/»/g, "”").replace(/[“”]/g, '"')
    .replace(/\(/g, "«").replace(/\)/g, "»")
    .replace(/、/g, ", ").replace(/。/g, ". ").replace(/！/g, "! ").replace(/，/g, ", ")
    .replace(/：/g, ": ").replace(/；/g, "; ").replace(/？/g, "? ")
    .replace(/[^\S \n]/g, " ").replace(/  +/, " ").replace(/(?<=\n) +(?=\n)/g, "")
    .replace(/\bD[Rr]\.(?= [A-Z])/g, "Doctor")
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, "Mister")
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, "Miss")
    .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, "Mrs")
    .replace(/\betc\.(?! [A-Z])/gi, "etc").replace(/\b(y)eah?\b/gi, "$1e'a")
    .replace(/\d*\.\d+|\b\d{4}s?\b|(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, normalizeYearOrTime)
    .replace(/(?<=\d),(?=\d)/g, "")
    .replace(/[$£]\d+(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b|[$£]\d+\.\d\d?\b/gi, normalizeMoney)
    .replace(/\d*\.\d+/g, value => {
      const [whole, fraction] = value.split(".");
      return `${whole} point ${fraction.split("").join(" ")}`;
    })
    .replace(/(?<=\d)-(?=\d)/g, " to ").replace(/(?<=\d)S/g, " S")
    .replace(/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S").replace(/(?<=X')S\b/g, "s")
    .replace(/(?:[A-Za-z]\.){2,} [a-z]/g, value => value.replace(/\./g, "-"))
    .replace(/(?<=[A-Z])\.(?=[A-Z])/gi, "-").trim();
}

function normalizeYearOrTime(value) {
  if (value.includes(".")) return value;
  if (value.includes(":")) {
    const [hour, minute] = value.split(":").map(Number);
    return minute === 0 ? `${hour} o'clock` : minute < 10 ? `${hour} oh ${minute}` : `${hour} ${minute}`;
  }
  const year = parseInt(value.slice(0, 4), 10);
  if (year < 1100 || year % 1000 < 10) return value;
  const century = value.slice(0, 2), rest = parseInt(value.slice(2, 4), 10), plural = value.endsWith("s") ? "s" : "";
  if (year % 1000 >= 100 && year % 1000 <= 999) {
    if (rest === 0) return `${century} hundred${plural}`;
    if (rest < 10) return `${century} oh ${rest}${plural}`;
  }
  return `${century} ${rest}${plural}`;
}

function normalizeMoney(value) {
  const currency = value[0] === "$" ? "dollar" : "pound";
  if (isNaN(Number(value.slice(1)))) return `${value.slice(1)} ${currency}s`;
  if (!value.includes(".")) return `${value.slice(1)} ${currency}${value.slice(1) === "1" ? "" : "s"}`;
  const [whole, fraction] = value.slice(1).split(".");
  const cents = parseInt(fraction.padEnd(2, "0"), 10);
  const unit = value[0] === "$" ? (cents === 1 ? "cent" : "cents") : (cents === 1 ? "penny" : "pence");
  return `${whole} ${currency}${whole === "1" ? "" : "s"} and ${cents} ${unit}`;
}

export function normalizeKokoroText(text) {
  return normalize(text);
}

// Normalize the entire utterance, preserving ownership at each replacement.
// Normalizing words separately changes context-sensitive expansions such as
// "$1 million"; aligning only the final strings can attach inserted sounds to
// neighbouring words. Replacement-local provenance avoids both problems.
export function normalizeKokoroReferences(references) {
  const owners = references.flatMap((text, owner) => new Array(text.length).fill(owner));
  const normalized = normalize(new OwnedText(references.join(""), owners));
  const result = references.map(() => "");
  for (let index = 0; index < normalized.text.length; index++) {
    result[normalized.owners[index]] += normalized.text[index];
  }
  return result;
}

// A private annotated string lets the same normalization rules serve synthesis
// parity checks and reference ownership. Indices follow JS regex UTF-16 offsets.
class OwnedText {
  constructor(text, owners) {
    this.text = text;
    this.owners = owners;
  }

  replace(pattern, replacement) {
    const owners = [];
    let cursor = 0;
    const text = this.text.replace(pattern, (...args) => {
      const match = args[0], offset = args.at(-2);
      const value = typeof replacement === "function" ? replacement(...args)
        : replacement.replace(/\$(\d)/g, (_, group) => args[Number(group)] || "");
      owners.push(...this.owners.slice(cursor, offset));
      const originalOwners = this.owners.slice(offset, offset + match.length);
      if (replacement === normalizeYearOrTime && match.includes(":")) {
        // "9:00" has two source words: the nonliteral "o'clock" belongs
        // wholly to the minutes, as does "oh five" in "9:05". Character
        // alignment cannot recover that relationship from the spelling.
        const boundary = value.indexOf(" ");
        owners.push(...new Array(boundary).fill(originalOwners[0]),
          ...new Array(value.length - boundary).fill(originalOwners[match.indexOf(":") + 1]));
      } else if (originalOwners.every(owner => owner === originalOwners[0])) {
        owners.push(...new Array(value.length).fill(originalOwners[0]));
      } else {
        let index = 0;
        const source = Array.from(match, character => {
          const owner = originalOwners[index];
          index += character.length;
          return { value: character.toLowerCase(), owner };
        });
        const characters = Array.from(value);
        const mapped = alignOwners(source, characters.map(character => character.toLowerCase()));
        characters.forEach((character, index) => owners.push(...new Array(character.length).fill(mapped[index])));
      }
      cursor = offset + match.length;
      return value;
    });
    owners.push(...this.owners.slice(cursor));
    return new OwnedText(text, owners);
  }

  trim() {
    const start = this.text.length - this.text.trimStart().length;
    const text = this.text.trim();
    return new OwnedText(text, this.owners.slice(start, start + text.length));
  }
}
