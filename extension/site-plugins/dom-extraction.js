(function initDomExtraction(root, factory) {
  const readerCore = root.LocalTtsReaderCore || (typeof require === "function" ? require("../core/reader-core") : null);
  const constants = root.LocalTtsSitePluginConstants || (typeof require === "function" ? require("./constants") : null);
  const tableNarration = root.LocalTtsTableNarration || (typeof require === "function" ? require("./table-narration") : null);
  const api = factory(readerCore, constants, tableNarration);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsDomExtraction = api;
})(typeof globalThis !== "undefined" ? globalThis : this, (readerCore, constants, tableNarration) => {
  if (!readerCore || !constants || !tableNarration) {
    throw new Error("Reader core, plugin constants, and table narration must be loaded before DOM extraction.");
  }

  const defaultHooks = {
    includeNode: () => true,
    normalizeText: readerCore.normalizeText,
    ensureSentenceTerminator: readerCore.ensureSentenceTerminator,
    narrateTable: tableNarration.formatHtmlTableForSpeechSegment,
    skipSelector: constants.SKIP_SELECTOR,
    sourceSkipSelector: constants.SOURCE_SKIP_SELECTOR,
    sourceHighlightBoundarySelector: constants.SOURCE_HIGHLIGHT_BOUNDARY_SELECTOR,
    headingSelector: constants.HEADING_SELECTOR,
    listItemSelector: constants.LIST_ITEM_SELECTOR,
    textBlockSelector: constants.TEXT_BLOCK_SELECTOR,
    headingPauseAfterMs: 350,
    codeLinePauseAfterMs: 350
  };

  function extractDomSegments(root, context = {}, hooks = defaultHooks) {
    const mergedHooks = { ...defaultHooks, ...hooks };
    const include = mergedHooks.includeNode;
    // Visit code stops in DOM order in the same pass as prose. A document
    // with an example after every paragraph must not be rescanned per example.
    const includeNode = context.codeBehavior === "include" ? include : node =>
      include(node) && !node.parentElement?.closest("pre");
    return collectTextSegments(root, includeNode, context, mergedHooks);
  }

  function collectTextSegments(root, includeNode, context, hooks) {
    const codeBehavior = context.codeBehavior || "stop";
    const options = context.options || {};
    const segments = [];
    const textParts = [];
    const emittedTables = new Set();
    const emittedPreBlocks = new Set();
    const seenHeadings = new Set();
    let currentListItem = null;
    let previousTextBlock = null;
    const flushText = () => {
      const source = sourceFromParts(textParts, hooks);
      const text = currentListItem ? hooks.ensureSentenceTerminator(source.text) : source.text;
      textParts.length = 0;
      currentListItem = null;
      previousTextBlock = null;
      if (text) {
        const segment = { type: "text", ...source, text };
        if (source.text !== text && !source.highlightText) segment.highlightText = source.text;
        segments.push(segment);
      }
    };

    const document = root.ownerDocument || root;
    const walker = document.createTreeWalker(root, 1 | NodeFilter.SHOW_TEXT);
    let node;
    const sections = createSectionTracker(root, hooks, flushText);
    while ((node = walker.nextNode())) {
      if (node.nodeType === 1) {
        if ((node.tagName === "BR" || node.tagName === "HR") && !sections.skippingSources
          && !node.closest("pre, " + hooks.headingSelector) && !closestTable(node, root, hooks)
          && !node.closest(hooks.skipSelector) && !isInsideSourceContent(node, hooks) && includeNode(node)) {
          textParts.push(textPart("\n"));
        }
        if (node.tagName === "PRE" && codeBehavior !== "include" && !sections.skippingSources
          && includeNode(node) && !node.closest(hooks.skipSelector) && !isInsideSourceContent(node, hooks)) {
          if (codeBehavior === "stop") {
            flushText();
            const sourceText = hooks.normalizeText(preReadableText(node, hooks.includeNode, hooks));
            segments.push({ type: "code-stop", element: node, sourceText });
          } else {
            textParts.push(textPart("\n"));
          }
        }
        continue;
      }
      if (!isReadableTextNode(node, includeNode, hooks)) {
        continue;
      }
      if (!node.nodeValue.trim()) {
        if (previousTextBlock && closestTextBlock(node, root, hooks) === previousTextBlock) {
          textParts.push(textPart(node.nodeValue, node));
        }
        continue;
      }
      const table = closestTable(node, root, hooks);
      const heading = sections.advance(node, table);
      if (sections.skippingSources) continue;
      if (heading) {
        if (!seenHeadings.has(heading)) {
          seenHeadings.add(heading);
          flushText();
          const source = collectElementSource(heading, includeNode, hooks);
          const text = hooks.ensureSentenceTerminator(source.text);
          if (text) {
            segments.push({ type: "text", ...source, text, pauseAfterMs: hooks.headingPauseAfterMs });
          }
        }
        continue;
      }
      const pre = codeBehavior === "include" ? closestPre(node, root) : null;
      if (pre) {
        if (!emittedPreBlocks.has(pre)) {
          flushText();
          const source = preReadableSource(pre, includeNode, hooks);
          const highlightText = hooks.normalizeText(source.text);
          const hasCodeLinePauses = shouldAddCodeLinePauses(highlightText);
          const text = codeBlockTextForSpeech(highlightText);
          if (text) {
            const segment = { type: "text", text, sourceKind: "code", sourceWords: source.sourceWords };
            if (hasCodeLinePauses) {
              segment.chunkPauseAfterMs = hooks.codeLinePauseAfterMs;
            }
            if (highlightText && highlightText !== text) {
              segment.highlightText = highlightText;
            }
            segments.push(segment);
          }
          emittedPreBlocks.add(pre);
        }
        continue;
      }
      if (table) {
        if (!emittedTables.has(table)) {
          flushText();
          const tableHooks = {
            ...hooks,
            collectElementText: (element, childIncludeNode) => collectElementText(element, childIncludeNode, hooks),
            collectElementSource: (element, childIncludeNode) => collectElementSource(element, childIncludeNode, hooks)
          };
          const tableSegment = hooks.narrateTable(table, includeNode, options, tableHooks);
          if (tableSegment.text && tableSegment.highlightText) {
            segments.push({ type: "text", ...tableSegment });
          } else if (tableSegment.text) {
            segments.push({ type: "text", text: tableSegment.text, skipHighlight: true });
          }
          emittedTables.add(table);
        }
        continue;
      }
      const listItem = closestListItem(node, root, hooks);
      if (listItem !== currentListItem) {
        flushText();
        currentListItem = listItem;
      }
      const textBlock = closestTextBlock(node, root, hooks);
      if (previousTextBlock && textBlock !== previousTextBlock && textParts.length && !textParts.at(-1).text.endsWith("\n")) {
        textParts.push(textPart("\n"));
      }
      previousTextBlock = textBlock;
      const text = node.nodeValue;
      textParts.push(textPart(text, node));
    }
    flushText();
    return segments;
  }

  function textPart(text, node = null, nodeOffset = 0) {
    const value = String(text || "");
    return { text: node && !preservesLineBreaks(node) ? value.replace(/[\t\n\r\f]/g, " ") : value, node, nodeOffset };
  }

  function preservesLineBreaks(node) {
    const view = node.ownerDocument && node.ownerDocument.defaultView;
    if (view && typeof view.getComputedStyle === "function") {
      return /^(pre|pre-wrap|pre-line|break-spaces)$/.test(view.getComputedStyle(node.parentElement).whiteSpace);
    }
    // DOM fixtures lack computed styles; honor inline inheritance and pre defaults.
    for (let element = node.parentElement; element; element = element.parentElement) {
      const whitespace = element.style && element.style.whiteSpace;
      if (whitespace && whitespace !== "inherit") return /^(pre|pre-wrap|pre-line|break-spaces)$/.test(whitespace);
      if (element.tagName === "PRE") return true;
    }
    return false;
  }

  function joinTextParts(parts) {
    return parts.map(part => part.text).join("");
  }

  // Word identities are captured before normalization. A word may cross inline nodes.
  // Transformations that change the word sequence explicitly opt out of source mapping.
  function sourceWordsFromParts(parts, normalizedText) {
    const raw = joinTextParts(parts);
    const rawWords = readerCore.wordRangesFromText(raw);
    const words = readerCore.wordRangesFromText(normalizedText);
    if (rawWords.length !== words.length || rawWords.some((word, i) =>
      word.text !== words[i].text && readerCore.normalizeWord(word.text) !== readerCore.normalizeWord(words[i].text))) {
      return null;
    }
    let offset = 0;
    const runs = parts.map(part => {
      const run = { ...part, start: offset, end: offset + part.text.length };
      offset = run.end;
      return run;
    });
    let runIndex = 0;
    return rawWords.map(word => {
      while (runIndex < runs.length && runs[runIndex].end <= word.start) runIndex += 1;
      const spans = [];
      for (let i = runIndex; i < runs.length && runs[i].start < word.end; i += 1) {
        const run = runs[i];
        if (!run.node) continue;
        const startOffset = Math.max(word.start, run.start) - run.start + (run.nodeOffset || 0);
        const endOffset = Math.min(word.end, run.end) - run.start + (run.nodeOffset || 0);
        spans.push({ node: run.node, startOffset, endOffset, text: run.node.nodeValue.slice(startOffset, endOffset) });
      }
      return spans;
    });
  }

  function isReadableTextNode(node, includeNode, hooks) {
    const parent = node.parentElement;
    return Boolean(parent && !parent.closest(hooks.skipSelector) && !isInsideSourceContent(node, hooks) && includeNode(node) && node.nodeValue);
  }

  // Both speech and Play walk readable text in document order. Only a
  // section heading outside a table can start or end a sources section.
  function createSectionTracker(root, hooks, onSourcesStart) {
    let sourceHeading = null;
    return {
      get skippingSources() { return Boolean(sourceHeading); },
      advance(node, table = closestTable(node, root, hooks)) {
        if (table) return null;
        const heading = closestHeading(node, root, hooks);
        if (!heading || heading === sourceHeading) return null;
        if (sourceHeading && headingRank(heading) > headingRank(sourceHeading)) return null;
        sourceHeading = hooks.skipSources !== false && isSourceHeading(heading, hooks) ? heading : null;
        if (sourceHeading) onSourcesStart?.();
        return heading;
      }
    };
  }

  function closestHeading(node, root, hooks) {
    const heading = node.parentElement && node.parentElement.closest(hooks.headingSelector);
    return heading && (heading === root || root.contains(heading)) ? heading : null;
  }

  function closestListItem(node, root, hooks) {
    const listItem = node.parentElement && node.parentElement.closest(hooks.listItemSelector);
    return listItem && (listItem === root || root.contains(listItem)) ? listItem : null;
  }

  function closestTable(node, root, hooks) {
    const table = node.parentElement && node.parentElement.closest("table");
    return table && !hooks.layoutTables?.has(table) && (table === root || root.contains(table)) ? table : null;
  }

  function closestPre(node, root) {
    const pre = node.parentElement && node.parentElement.closest("pre");
    return pre && (pre === root || root.contains(pre)) ? pre : null;
  }

  function closestTextBlock(node, root, hooks) {
    const block = node.parentElement && node.parentElement.closest(hooks.textBlockSelector);
    return block && (block === root || root.contains(block)) ? block : root;
  }

  function collectElementText(element, includeNode, hooks = defaultHooks) {
    return collectElementSource(element, includeNode, hooks).text;
  }

  function collectElementSource(element, includeNode, hooks = defaultHooks) {
    const parts = [];
    const document = element.ownerDocument || element;
    const walker = document.createTreeWalker(element, 1 | NodeFilter.SHOW_TEXT);
    let previousBlock = null;
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === 1) {
        if ((node.tagName === "BR" || node.tagName === "HR") && !node.closest(hooks.skipSelector) && !isInsideSourceContent(node, hooks) && includeNode(node)) {
          parts.push(textPart("\n"));
        }
        continue;
      }
      if (!isReadableTextNode(node, includeNode, hooks)) {
        continue;
      }
      const block = closestTextBlock(node, element, hooks);
      if (previousBlock && block !== previousBlock && node.nodeValue.trim() && !parts.at(-1)?.text.endsWith("\n")) {
        parts.push(textPart("\n"));
      }
      parts.push(textPart(node.nodeValue, node));
      if (node.nodeValue.trim()) previousBlock = block;
    }
    return sourceFromParts(parts, hooks);
  }

  function sourceFromParts(parts, hooks = defaultHooks) {
    const raw = joinTextParts(parts);
    const text = hooks.normalizeText(raw);
    const sourceWords = sourceWordsFromParts(parts, text);
    if (sourceWords) return { text, sourceWords };
    // Normalization can introduce tokens such as a standalone dot at an
    // arrow. Match speech to the original words, keeping their exact offsets.
    const highlightText = raw.trim();
    return { text, highlightText, sourceWords: sourceWordsFromParts(parts, highlightText) };
  }

  function preReadableText(pre, includeNode, hooks) {
    return preReadableSource(pre, includeNode, hooks).text;
  }

  function preReadableSource(pre, includeNode, hooks) {
    const parts = [];
    // Some syntax highlighters wrap each line separately. Reading just
    // the first code element would silently drop the rest of the example.
    const blocks = pre.querySelectorAll("code");
    const readableRoot = blocks.length === 1 ? blocks[0] : pre;
    const document = readableRoot.ownerDocument || readableRoot;
    const walker = document.createTreeWalker(readableRoot, NodeFilter.SHOW_TEXT);
    let node;
    let previousLineElement = null;
    while ((node = walker.nextNode())) {
      if (!isReadablePreTextNode(node, includeNode, hooks)) {
        continue;
      }
      const lineElement = closestPreLineElement(node, readableRoot);
      if (parts.length && lineElement && previousLineElement && lineElement !== previousLineElement && !parts[parts.length - 1].text.endsWith("\n")) {
        parts.push(textPart("\n"));
      }
      parts.push(textPart(node.nodeValue, node));
      previousLineElement = lineElement || previousLineElement;
    }
    const raw = joinTextParts(parts);
    const text = stripLeadingCodeLanguageLabel(raw);
    let skip = raw.length - text.length;
    const includedParts = parts.flatMap(part => {
      if (skip >= part.text.length) { skip -= part.text.length; return []; }
      const included = { ...part, text: part.text.slice(skip), nodeOffset: skip };
      skip = 0;
      return [included];
    });
    return { text, sourceWords: sourceWordsFromParts(includedParts, hooks.normalizeText(text)) };
  }

  function closestPreLineElement(node, root) {
    for (let element = node.parentElement; element && element !== root; element = element.parentElement) {
      if (!root.contains(element)) {
        return null;
      }
      if (element.matches("div, p, li, tr, [role='listitem']")) {
        return element;
      }
      if (element.tagName === "SPAN" && isPreLineLikeSpan(element, root)) {
        return element;
      }
    }
    return null;
  }

  function isPreLineLikeSpan(element, root) {
    const parent = element.parentElement;
    if (!parent || parent !== root || !root.contains(element)) {
      return false;
    }
    return /\s|^-\s*/u.test(element.textContent || "") || hasOnlyDirectSpanChildren(root);
  }

  function hasOnlyDirectSpanChildren(root) {
    const contentNodes = [...root.childNodes].filter(node => node.nodeType === 1 || (node.nodeType === 3 && node.nodeValue.trim()));
    return contentNodes.length > 1 && contentNodes.every(node => node.nodeType === 1 && node.tagName === "SPAN");
  }

  function stripLeadingCodeLanguageLabel(text) {
    const lines = String(text || "").split("\n");
    const firstTextLine = lines.findIndex(line => line.trim());
    if (firstTextLine < 0 || !isCodeLanguageLabel(lines[firstTextLine])) {
      return lines.join("\n");
    }
    if (!lines.slice(firstTextLine + 1).some(line => line.trim())) {
      return lines.join("\n");
    }
    lines.splice(firstTextLine, 1);
    return lines.join("\n").replace(/^\n+/, "");
  }

  function isCodeLanguageLabel(line) {
    return /^(?:Bash|Shell|SH|Zsh|Fish|PowerShell|Pwsh|Console|Terminal|JavaScript|JS|TypeScript|TS|Python|Py|HTML|CSS|JSON|YAML|YML|XML|SQL|Markdown|MD|Text|Plain text|PHP|Ruby|Go|Golang|Rust|Java|Kotlin|Swift|C|Cpp|C\+\+|C#|CSharp|Objective-C|ObjC|R|MATLAB|Scala|Dart|Diff|Dockerfile|Makefile|INI|TOML)$/.test(String(line || "").trim());
  }

  function isReadablePreTextNode(node, includeNode, hooks) {
    const parent = node.parentElement;
    return Boolean(parent && !parent.closest(hooks.skipSelector) && !isInsideSourceContent(node, hooks) && includeNode(node));
  }

  function codeBlockTextForSpeech(text) {
    const value = String(text || "");
    if (!shouldAddCodeLinePauses(value)) {
      return value;
    }
    return value
      .split("\n")
      .map(ensureCodeLinePauseTerminator)
      .join("\n");
  }

  function shouldAddCodeLinePauses(text) {
    const lines = String(text || "").split("\n").map(line => line.trim()).filter(Boolean);
    if (lines.length < 2) {
      return false;
    }
    return lines.every(line => (
      /\p{L}/u.test(line)
      && !/[{}=<>;]/.test(line)
      && !/^[$\p{L}_][\p{L}\p{N}_$]*\s*\(/u.test(line)
      && !/^(?:const|let|var|function|class|import|export|return|if|for|while|switch|try|catch|def|async|await)\b/u.test(line)
    ));
  }

  function ensureCodeLinePauseTerminator(line) {
    const value = String(line || "").trim();
    if (!value || /[.!?\u2026:;,]["')\]}\u2019\u201d]*$/u.test(value)) {
      return value;
    }
    return `${value}.`;
  }

  function isInsideSourceContent(node, hooks = defaultHooks) {
    if (hooks.skipSources === false) return false;
    const parent = node.parentElement;
    if (!parent) {
      return false;
    }
    if (parent.closest(hooks.sourceSkipSelector)) {
      return true;
    }
    const link = parent.closest("a[href]");
    return Boolean(link && isSourceLikeLink(link, hooks));
  }

  function isSourceLikeLink(link, hooks = defaultHooks) {
    const label = hooks.normalizeText([
      link.getAttribute("aria-label"),
      link.getAttribute("title")
    ].filter(Boolean).join(" "));
    if (/\b(?:citation|source|sources|reference|references)\b/i.test(label)) {
      return true;
    }
    const text = hooks.normalizeText(link.textContent);
    return Boolean(link.href && /^https?:/i.test(link.href) && (!text || /^\[?\d+\]?$/.test(text)));
  }

  function isSourceHeading(heading, hooks = defaultHooks) {
    return /^(?:sources?|references?|citations?)[:.]?$/i.test(hooks.normalizeText(heading.textContent));
  }

  function headingRank(heading) {
    const tagMatch = heading.tagName && heading.tagName.match(/^H([1-6])$/i);
    if (tagMatch) {
      return Number(tagMatch[1]);
    }
    const ariaLevel = Number(heading.getAttribute("aria-level"));
    return Number.isFinite(ariaLevel) ? Math.max(1, Math.min(6, ariaLevel)) : 6;
  }

  function isSourceBoundaryElement(element, hooks = defaultHooks) {
    if (element.matches(hooks.sourceSkipSelector)) {
      return true;
    }
    return element.matches("a[href]") && isSourceLikeLink(element, hooks);
  }

  return {
    defaultHooks,
    extractDomSegments,
    collectTextSegments,
    isReadableTextNode,
    createSectionTracker,
    collectElementText,
    collectElementSource,
    textPart,
    sourceFromParts,
    sourceWordsFromParts,
    preReadableText,
    preReadableSource,
    closestPreLineElement,
    isPreLineLikeSpan,
    hasOnlyDirectSpanChildren,
    stripLeadingCodeLanguageLabel,
    isCodeLanguageLabel,
    isReadablePreTextNode,
    codeBlockTextForSpeech,
    shouldAddCodeLinePauses,
    isInsideSourceContent,
    isSourceLikeLink,
    isSourceBoundaryElement,
    isSourceHeading,
    headingRank
  };
});
