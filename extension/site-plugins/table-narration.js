(function initTableNarration(root, factory) {
  const readerCore = root.LocalTtsReaderCore || (typeof require === "function" ? require("../core/reader-core") : null);
  const api = factory(readerCore);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LocalTtsTableNarration = api;
})(typeof globalThis !== "undefined" ? globalThis : this, readerCore => {
  if (!readerCore) {
    throw new Error("LocalTtsReaderCore must be loaded before LocalTtsTableNarration.");
  }

  function formatHtmlTableForSpeechSegment(table, includeNode, options = {}, hooks = {}) {
    const collectElementText = hooks.collectElementText;
    if (typeof collectElementText !== "function") {
      throw new Error("Table narration requires collectElementText hook.");
    }

    const rowElements = [...table.querySelectorAll("tr")].filter(row => row.closest("table") === table);
    const headerRow = rowElements.find(row => row.closest("thead") && isColumnHeaderRow(row)) || (isColumnHeaderRow(rowElements[0]) ? rowElements[0] : null);
    const offset = { value: 0 };
    const headerCells = headerRow ? tableCells(headerRow).map(cell => tableCellSpeechInfo(cell, includeNode, offset, collectElementText, hooks.collectElementSource)) : [];
    const headers = headerCells.map((cell, index) => cell.text || `Column ${index + 1}`);
    const dataRows = rowElements
      .filter(row => row !== headerRow && !(row.closest("thead") && isColumnHeaderRow(row)))
      .map(row => tableCells(row).map(cell => tableCellSpeechInfo(cell, includeNode, offset, collectElementText, hooks.collectElementSource)))
      .filter(row => row.some(cell => cell.text));
    const columnCount = Math.max(headers.length, ...dataRows.map(row => row.length), 0);
    if (!columnCount) {
      return { text: "", highlightText: "", speechWordOffsets: [] };
    }

    const columnNames = Array.from({ length: columnCount }, (_, index) => headers[index] || `Column ${index + 1}`);
    const rowCount = dataRows.length;
    const speech = tableSpeechBuilder(hooks.normalizeText || readerCore.normalizeText);
    if (options.announceTableSize) {
      speech.add(`Table with ${columnCount} ${columnCount === 1 ? "column" : "columns"} and ${rowCount} ${rowCount === 1 ? "row" : "rows"}.\n`);
    }
    speech.add("Columns: ");
    columnNames.forEach((columnName, index) => {
      if (index) {
        speech.add(", ");
      }
      const headerCell = headerCells[index];
      speech.add(headerCell && headerCell.text ? headerCell.text : columnName, headerCell && headerCell.wordOffsets);
    });
    speech.add(".\n");

    for (let rowIndex = 0; rowIndex < dataRows.length; rowIndex += 1) {
      const row = dataRows[rowIndex];
      const rowSpeechStart = speech.length;
      speech.add(readerCore.tableRowPrefix(rowIndex, options));
      let cellSpeechCount = 0;
      columnNames.forEach((columnName, cellIndex) => {
        const cell = row[cellIndex];
        if (cell && !cell.text && (cell.hasReadableText || !cell.included)) {
          return;
        }
        if (cellSpeechCount) {
          speech.add(". ");
        }
        if (options.repeatTableColumnNames === true) {
          speech.add(`${columnName}: `);
        }
        if (cell && cell.text) {
          speech.add(cell.text, cell.wordOffsets);
        } else {
          speech.add("blank");
        }
        cellSpeechCount += 1;
      });
      if (cellSpeechCount) {
        speech.add(".\n");
      } else {
        speech.truncate(rowSpeechStart);
      }
    }

    const result = speech.result();
    const cells = [...headerCells, ...dataRows.flat()];
    result.sourceWords = cells.every(cell => Array.isArray(cell.sourceWords))
      ? cells.flatMap(cell => cell.sourceWords)
      : null;
    return result;
  }

  function tableSpeechBuilder(normalizeText) {
    const parts = [];
    const partWordCounts = [];
    const speechWordOffsets = [];
    return {
      get length() {
        return parts.length;
      },
      add(text, wordOffsets = null) {
        const value = String(text || "");
        if (!value) {
          return;
        }
        parts.push(value);
        const wordCount = !wordOffsets && !/[\p{L}\p{N}]/u.test(value) ? 0 : readerCore.wordRangesFromText(value).length;
        partWordCounts.push(wordCount);
        for (let index = 0; index < wordCount; index += 1) {
          speechWordOffsets.push(wordOffsets && wordOffsets[index] >= 0 ? wordOffsets[index] : -1);
        }
      },
      truncate(length) {
        parts.splice(length);
        const removedWordCount = partWordCounts.splice(length).reduce((sum, count) => sum + count, 0);
        speechWordOffsets.splice(speechWordOffsets.length - removedWordCount);
      },
      result() {
        const text = normalizeText(parts.join(""));
        const highlightText = textFromTableWordOffsets(parts, speechWordOffsets);
        return { text, highlightText, speechWordOffsets };
      }
    };
  }

  function textFromTableWordOffsets(parts, speechWordOffsets) {
    const mappedWords = [];
    const text = parts.join("");
    const words = readerCore.wordRangesFromText(text);
    for (let index = 0; index < words.length; index += 1) {
      if (speechWordOffsets[index] >= 0) {
        mappedWords[speechWordOffsets[index]] = words[index].text;
      }
    }
    return mappedWords.filter(Boolean).join(" ");
  }

  function isColumnHeaderRow(row) {
    const cells = row ? tableCells(row) : [];
    if (!cells.length || cells.some(cell => /^(?:row|rowgroup)$/i.test(cell.getAttribute("scope") || ""))) {
      return false;
    }
    return cells.every(cell => cell.tagName === "TH") || cells.some(cell => String(cell.getAttribute("scope") || "").toLowerCase() === "col");
  }

  function tableCellSpeechInfo(cell, includeNode, offset = null, collectElementText, collectElementSource) {
    const readableText = collectElementText(cell, () => true);
    const source = collectElementSource ? collectElementSource(cell, includeNode) : null;
    const text = source ? source.text : collectElementText(cell, includeNode);
    const wordCount = readerCore.wordRangesFromText(text).length;
    const wordOffsets = offset && text
      ? Array.from({ length: wordCount }, (_, index) => offset.value + index)
      : [];
    if (offset && text) {
      offset.value += wordCount;
    }
    return {
      hasReadableText: Boolean(readableText),
      included: includeNode(cell),
      text,
      wordOffsets,
      sourceWords: source ? source.sourceWords : null
    };
  }

  function tableCells(row) {
    return [...row.children].filter(cell => cell.tagName === "TH" || cell.tagName === "TD");
  }

  return {
    formatHtmlTableForSpeechSegment,
    tableSpeechBuilder,
    textFromTableWordOffsets,
    isColumnHeaderRow,
    tableCellSpeechInfo,
    tableCells
  };
});
