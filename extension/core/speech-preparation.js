const { normalizeArrowSeparators } = require("./text-heuristics");

const FILEISH_TOKEN_PATTERN = /(?:[A-Za-z]:[\\/])?(?:\.{1,2}[\\/])?(?:[\p{L}\p{N}_~.-]+[\\/])*[\p{L}\p{N}_~.-]*\.[\p{L}\p{N}_~-]+/gu;
const DOTTED_ABBREVIATIONS = new Set(["a.m", "e.g", "i.e", "m.d", "p.m", "ph.d"]);
const FILE_EXTENSION_SPEECH = new Map([
  ["7z", "7 Z"],
  ["bz2", "B Z 2"],
  ["c", "C"],
  ["cc", "C C"],
  ["cjs", "C J S"],
  ["cpp", "C P P"],
  ["cs", "C S"],
  ["css", "C S S"],
  ["csv", "C S V"],
  ["cts", "C T S"],
  ["docx", "D O C X"],
  ["gz", "G Z"],
  ["h", "H"],
  ["htm", "H T M"],
  ["html", "H T M L"],
  ["ini", "I N I"],
  ["jpeg", "J P E G"],
  ["jpg", "J P G"],
  ["js", "J S"],
  ["json", "json"],
  ["jsonl", "json L"],
  ["jsx", "J S X"],
  ["kt", "K T"],
  ["m4a", "M 4 A"],
  ["md", "M D"],
  ["mjs", "M J S"],
  ["mp3", "M P 3"],
  ["mp4", "M P 4"],
  ["mts", "M T S"],
  ["pdf", "P D F"],
  ["php", "P H P"],
  ["png", "P N G"],
  ["ppt", "P P T"],
  ["pptx", "P P T X"],
  ["py", "P Y"],
  ["rb", "R B"],
  ["rs", "R S"],
  ["scss", "S C S S"],
  ["sh", "S H"],
  ["sql", "S Q L"],
  ["svg", "S V G"],
  ["tgz", "T G Z"],
  ["ts", "T S"],
  ["tsv", "T S V"],
  ["tsx", "T S X"],
  ["txt", "T X T"],
  ["xls", "X L S"],
  ["xlsx", "X L S X"],
  ["xml", "X M L"],
  ["xz", "X Z"],
  ["yaml", "yaml"],
  ["yml", "Y M L"],
  ["zsh", "Z S H"]
]);

function prepareSpeechText(value) {
  const text = normalizeArrowSeparators(String(value || "")).replace(/(?<=\d)–(?=\d)/gu, " to ");
  return text.replace(FILEISH_TOKEN_PATTERN, (token, offset) => {
    if (!shouldExpandFileishToken(text, token, offset)) {
      return token;
    }
    return expandFileishTokenForSpeech(token);
  });
}

function shouldExpandFileishToken(text, token, offset) {
  if (isEmailContext(text, offset, offset + token.length) || isUrlContext(text, offset)) {
    return false;
  }

  return token
    .split(/[\\/]+/)
    .some(segment => shouldExpandDottedSegment(segment));
}

function isEmailContext(text, start, end) {
  return text[start - 1] === "@" || text[end] === "@";
}

function isUrlContext(text, start) {
  const runStart = lastWhitespaceIndexBefore(text, start) + 1;
  const beforeToken = text.slice(runStart, start);
  return /[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(beforeToken);
}

function lastWhitespaceIndexBefore(text, offset) {
  for (let index = offset - 1; index >= 0; index -= 1) {
    if (/\s/.test(text[index])) {
      return index;
    }
  }
  return -1;
}

function shouldExpandDottedSegment(segment) {
  if (
    !segment
    || !segment.includes(".")
    || /^\.{1,2}$/.test(segment)
    || DOTTED_ABBREVIATIONS.has(segment.toLowerCase())
    || isDottedNumberOrVersion(segment)
  ) {
    return false;
  }

  const parts = segment.split(".").filter(Boolean);
  if (!parts.length || !parts.some(part => /\p{L}/u.test(part))) {
    return false;
  }

  if (isDottedInitialismParts(parts)) {
    return false;
  }

  if (segment.startsWith(".") && parts.length === 1) {
    return true;
  }

  const extension = parts[parts.length - 1].toLowerCase();
  if (FILE_EXTENSION_SPEECH.has(extension)) {
    return true;
  }

  return parts.length >= 2 && /\p{L}/u.test(parts[0]) && /\p{L}/u.test(extension) && extension.length <= 8;
}

function isDottedInitialismParts(parts) {
  return parts.length >= 2 && parts.every(part => /^[A-Z]$/u.test(part));
}

function isDottedNumberOrVersion(segment) {
  return /^[vV]?\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?$/.test(segment);
}

function expandFileishTokenForSpeech(token) {
  return token
    .split(/([\\/])/)
    .map(part => {
      if (part === "\\") {
        return " backslash ";
      }
      if (part === "/" || !shouldExpandDottedSegment(part)) {
        return part;
      }
      return expandDottedSegmentForSpeech(part);
    })
    .join("")
    .replace(/^([A-Za-z]):(?=\s*backslash\b)/, "$1 colon")
    .replace(/ {2,}/g, " ")
    .trim();
}

function expandDottedSegmentForSpeech(segment) {
  const parts = segment.split(".");
  const spokenParts = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) {
      spokenParts.push("dot");
      continue;
    }
    if (index > 0 && parts[index - 1]) {
      spokenParts.push("dot");
    }
    spokenParts.push(speechForFilenamePart(part, index > 0 || segment.startsWith(".")));
  }
  return spokenParts.join(" ");
}

function speechForFilenamePart(part, isExtension) {
  if (!isExtension) {
    return part;
  }
  return FILE_EXTENSION_SPEECH.get(part.toLowerCase()) || part;
}

module.exports = {
  prepareSpeechText,
  shouldExpandFileishToken,
  shouldExpandDottedSegment,
  expandFileishTokenForSpeech,
  expandDottedSegmentForSpeech
};
