(function initTextHeuristics(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsTextHeuristics = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  function normalizeText(value) {
    return normalizeArrowSeparators(String(value || "")
      .replace(/\r\n?/g, "\n")
      .replace(/[^\S\n]+/g, " ")
      .replace(/[ \t]*\n[ \t]*/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim());
  }

  function normalizeArrowSeparators(value) {
    const text = String(value || "");
    const arrowPattern = /\s*(?:→|⇒|➜|➔)\s*|[ \t]+(?:->|=>)[ \t]+/g;
    const matches = [...text.matchAll(arrowPattern)].map(match => ({
      index: match.index,
      end: match.index + match[0].length,
      text: match[0],
      operator: match[0].match(/(?:→|⇒|➜|➔|->|=>)/)[0]
    })).map(match => ({
      ...match,
      arrowStart: match.index + match.text.indexOf(match.operator),
      arrowEnd: match.index + match.text.indexOf(match.operator) + match.operator.length,
      unicode: /(?:→|⇒|➜|➔)/.test(match.operator)
    }));
    if (!matches.length) {
      return text;
    }

    const asciiArrowOffsets = new Set(matches
      .filter((match, index) => !match.unicode && isAsciiArrowInChain(text, matches, index))
      .map(match => match.index));
    if (!asciiArrowOffsets.size && !matches.some(match => match.unicode)) {
      return text;
    }

    return text
      .replace(arrowPattern, (match, offset, source) => {
        if (!/(?:→|⇒|➜|➔)/.test(match) && !asciiArrowOffsets.has(offset)) {
          return match;
        }
        return arrowSeparatorReplacement(source, offset);
      })
      .trim();
  }

  function isAsciiArrowInChain(text, matches, index) {
    if (isCodeLikeFatArrow(text, matches[index])) {
      return false;
    }
    const previous = matches[index - 1];
    if (previous && arrowsShareChain(text, previous, matches[index])) {
      return true;
    }
    const next = matches[index + 1];
    return Boolean(next && arrowsShareChain(text, matches[index], next));
  }

  function arrowsShareChain(text, first, second) {
    if (isCodeLikeFatArrow(text, first) || isCodeLikeFatArrow(text, second)) {
      return false;
    }
    const between = text.slice(first.arrowEnd, second.arrowStart);
    if (hasArrowChainBoundary(between)) {
      return false;
    }
    if ((first.operator === "=>" || second.operator === "=>") && hasFatArrowCodeBoundary(between)) {
      return false;
    }
    return true;
  }

  function hasArrowChainBoundary(text) {
    return /\n|;\s*|[.!?\u2026]["')\]}\u2019\u201d]*\s+/u.test(text);
  }

  function hasFatArrowCodeBoundary(text) {
    return /\b[$\p{L}_][\p{L}\p{N}_$]*\.[\p{L}_$][\p{L}\p{N}_$]*\b|[{}()\[\];+*%|&=<>?]|\b(?:return|const|let|var|function)\b/u.test(text);
  }

  function isCodeLikeFatArrow(text, match) {
    if (match.operator !== "=>") {
      return false;
    }
    const before = arrowContextBefore(text, match.arrowStart);
    const after = text.slice(match.arrowEnd, match.arrowEnd + 80);
    const afterClause = after.split(/\n|[.!?\u2026]/u)[0] || "";
    const hasCodeContext = /(?:^|\s)(?:const|let|var|return|function)\b|[=;{}()\[\]]/u.test(before)
      || /[;{}()\[\]]/u.test(afterClause);
    return hasFatArrowParameterBefore(before)
      && (/^\s*(?:[$\p{L}_][\p{L}\p{N}_$]*\.[\p{L}_$]|[$\p{L}_][\p{L}\p{N}_$]*\s*[+*%|&<>?:]|[({\[])/u.test(after)
        || (hasCodeContext && /^\s*[$\p{L}_][\p{L}\p{N}_$]*\s*=>/u.test(after)));
  }

  function hasFatArrowParameterBefore(text) {
    return /(?:[$\p{L}_][\p{L}\p{N}_$]*|[)}\]])$/u.test(text.trimEnd());
  }

  function arrowContextBefore(text, offset) {
    const before = text.slice(Math.max(0, offset - 80), offset);
    let boundaryEnd = 0;
    const boundaryPattern = /\n|;\s*|[.!?\u2026]["')\]}\u2019\u201d]*\s+/gu;
    let match;
    while ((match = boundaryPattern.exec(before))) {
      boundaryEnd = match.index + match[0].length;
    }
    return before.slice(boundaryEnd);
  }

  function arrowSeparatorReplacement(source, offset) {
    const prefix = source.slice(0, offset).trimEnd();
    if (!prefix) {
      return "";
    }
    return /[.!?\u2026]["')\]}\u2019\u201d]*$/u.test(prefix) ? "\n" : ".\n";
  }

  function tableRowPrefix(rowIndex, options) {
    return options.announceTableRowNumbers === true ? `Row ${rowIndex + 1}. ` : "";
  }

  function ensureSentenceTerminator(text) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    if (!value || /[.!?\u2026]["')\]]*$/.test(value)) {
      return value;
    }
    return `${value.replace(/[,;:]+(["')\]]*)$/, "$1")}.`;
  }

  return {
    normalizeText,
    normalizeArrowSeparators,
    isAsciiArrowInChain,
    arrowsShareChain,
    hasArrowChainBoundary,
    hasFatArrowCodeBoundary,
    isCodeLikeFatArrow,
    hasFatArrowParameterBefore,
    arrowContextBefore,
    arrowSeparatorReplacement,
    tableRowPrefix,
    ensureSentenceTerminator
  };
});
