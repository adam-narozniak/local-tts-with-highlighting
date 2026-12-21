const assert = require("node:assert/strict");
const test = require("node:test");

const core = require("../../../extension/core/reader-core");

test("character budgets shorten speech without splitting filenames, URLs, or source words", () => {
  const text = "Read autosave and server.js then https://username.github.io followed by repeat repeat.";
  const chunks = core.chunkText(text, { maxChars: 24 });
  assert.deepEqual(chunks, ["Read autosave and", "server.js then", "https://username.github.io", "followed by repeat", "repeat."]);
  assert.deepEqual(chunks.flatMap(chunk => core.wordsFromText(chunk)), core.wordsFromText(text));
  assert.deepEqual(core.chunkText(text), [text]);
});

test("character splitting keeps standalone punctuation with a spoken chunk", () => {
  const text = "Hello — world, a café with naïve readers; keep going.";
  const chunks = core.chunkText(text, { maxChars: 7 });
  assert.deepEqual(chunks.flatMap(chunk => core.wordsFromText(chunk)), core.wordsFromText(text));
  assert.equal(chunks.join(" "), text);
  assert.ok(chunks.every(chunk => core.wordsFromText(chunk).length));
});

test("segments words and maps speech words back to highlight words", () => {
  assert.deepEqual(core.wordsFromText("Version 1.2 works with Adam's test. I'll verify OpenCode's output."), ["Version", "1.2", "works", "with", "Adam's", "test", "I'll", "verify", "OpenCode's", "output"]);
  assert.deepEqual(core.wordsFromText('So this: ls -d .'), ["So", "this", "ls", "d", "."]);
  assert.deepEqual(core.wordsFromText('the operand is "."\n"." is a directory'), ["the", "operand", "is", ".", ".", "is", "a", "directory"]);
  assert.deepEqual(core.wordsFromText("Bash's variables/functions."), ["Bash's", "variables", "functions"]);
  assert.deepEqual(core.wordsFromText("Created the interactive A+B hybrid."), ["Created", "the", "interactive", "A+B", "hybrid"]);
  assert.deepEqual(core.wordsFromText("He said—was it fixed―now? Stations 12–16, one-legged."), ["He", "said", "was", "it", "fixed", "now", "Stations", "12–16", "one-legged"]);
  assert.deepEqual(core.speechWordToMessageWordIndexes("Mac Mac is ready", "Mac's Mac is ready", 0), [0, 1, 2, 3]);
  assert.deepEqual(core.speechWordToMessageWordIndexes("A plus B hybrid", "A+B hybrid", 0), [0, 0, 0, 1]);
  assert.deepEqual(
    core.speechWordToMessageWordIndexes(
      "the operand is dot dot is a directory therefore list its contents",
      'the operand is "."\n"." is a directory\ntherefore list its contents',
      0
    ),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  );
  assert.deepEqual(core.speechWordToMessageWordIndexes("note book ready", "notebook ready", 0), [-1, -1, -1]);
  assert.deepEqual(core.speechWordToMessageWordIndexes("Row 1. Status: Passing.", "Passing", 4), [-1, -1, -1, 4]);
});

test("builds aligned timelines with configurable word index offset", () => {
  const item = {
    text: "Hello world",
    timingWords: core.wordRangesFromText("Hello world")
  };
  assert.deepEqual(core.timelineFromAlignedWords(item, [
    { word: "hello", start: 0.1, end: 0.3 },
    { word: "world", start: 0.3, end: 0.7 }
  ], 0, { wordIndexOffset: 10 }), [
    { wordIndex: 10, start: 0.1, end: 0.3 },
    { wordIndex: 11, start: 0.3, end: 0.7 }
  ]);
});

test("maps slash-separated words when TTS says slash or emits a composite token", () => {
  const item = {
    text: "Bash's variables/functions.",
    timingWords: core.wordRangesFromText("Bash's variables/functions.")
  };
  const expandedSlashTimeline = core.timelineFromAlignedWords(item, [
    { word: "Bash", start: 0, end: 0.1 },
    { word: "is", start: 0.1, end: 0.2 },
    { word: "variables", start: 0.2, end: 0.35 },
    { word: "slash", start: 0.35, end: 0.45 },
    { word: "functions", start: 0.45, end: 0.6 }
  ]);
  assert.deepEqual(expandedSlashTimeline, [
    { wordIndex: 0, start: 0, end: 0.2 },
    { wordIndex: 1, start: 0.2, end: 0.35 },
    { wordIndex: 2, start: 0.45, end: 0.6 }
  ]);
  assert.equal(core.firstTimedWordIndex(expandedSlashTimeline, 0), 0);

  const skippedFirstWordTimeline = core.timelineFromAlignedWords(item, [
    { word: "variables", start: 0.2, end: 0.35 },
    { word: "slash", start: 0.35, end: 0.45 },
    { word: "functions", start: 0.45, end: 0.6 }
  ]);
  assert.deepEqual(skippedFirstWordTimeline, [
    { wordIndex: 1, start: 0.2, end: 0.35 },
    { wordIndex: 2, start: 0.45, end: 0.6 }
  ]);
  assert.equal(core.firstTimedWordIndex(skippedFirstWordTimeline, 0), 0);

  const compositeSlashTimeline = core.timelineFromAlignedWords(item, [
    { word: "variables/functions", start: 0.2, end: 0.6 }
  ]);
  assert.equal(compositeSlashTimeline.length, 2);
  assert.deepEqual(compositeSlashTimeline.map(entry => entry.wordIndex), [1, 2]);
  assert.equal(compositeSlashTimeline[0].start, 0.2);
  assert.equal(compositeSlashTimeline[1].end, 0.6);
  assert.equal(compositeSlashTimeline[0].end, compositeSlashTimeline[1].start);
  assert.ok(compositeSlashTimeline[0].end > 0.2 && compositeSlashTimeline[0].end < 0.6);
  assert.equal(core.firstTimedWordIndex(compositeSlashTimeline, 0), 0);
});

test("maps plus-separated words when TTS says plus", () => {
  const item = {
    text: "Created the interactive A+B hybrid.",
    timingWords: core.wordRangesFromText("Created the interactive A+B hybrid.")
  };
  assert.deepEqual(core.timelineFromAlignedWords(item, [
    { word: "Created", start: 0, end: 0.1 },
    { word: "the", start: 0.1, end: 0.2 },
    { word: "interactive", start: 0.2, end: 0.4 },
    { word: "A", start: 0.4, end: 0.48 },
    { word: "plus", start: 0.48, end: 0.56 },
    { word: "B", start: 0.56, end: 0.64 },
    { word: "hybrid", start: 0.64, end: 0.9 }
  ]), [
    { wordIndex: 0, start: 0, end: 0.1 },
    { wordIndex: 1, start: 0.1, end: 0.2 },
    { wordIndex: 2, start: 0.2, end: 0.4 },
    { wordIndex: 3, start: 0.4, end: 0.64 },
    { wordIndex: 4, start: 0.64, end: 0.9 }
  ]);
});

test("maps DOM words to target words across code block mismatches and greedy fallback", () => {
  assert.deepEqual(
    core.mapWordSequenceIndexes(
      ["Intro", "1", "const", "value", "1", "return", "value", "Done"],
      ["Intro", "const", "value", "1", "return", "value", "Done"]
    ),
    [0, -1, 1, 2, 3, 4, 5, 6]
  );
  assert.deepEqual(core.mapWordSequenceIndexes(["Intro", "Done"], ["Intro", "Problem", "Expected", "Done"]), [0, 3]);
  assert.deepEqual(core.mapWordSequenceIndexes(["Intro", "Done"], ["Intro", "Problem", "Done"], { maxCells: 0 }), [0, 2]);
  assert.deepEqual(core.mapWordSequenceIndexes(["Intro", "Done"], ["Intro", "Problem", "Done", "Extra"], { maxCells: 0 }), [0, 2]);
});

test("maps apostrophe possessives and contractions across expanded alignment words", () => {
  const cases = [
    { text: "I'll check Mac's output", timings: ["I", "will", "check", "Mac", "is", "output"], spans: [[0, 2], [2, 3], [3, 5], [5, 6]] },
    { text: "OpenCode's output", timings: ["Open", "Code", "s", "output"], spans: [[0, 3], [3, 4]] },
    { text: "Design rules I’d follow.", timings: ["Design", "rules", "I", "follow"], spans: [[0, 1], [1, 2], [2, 3], [3, 4]] },
    { text: "Can't stop", timings: ["Can", "not", "stop"], spans: [[0, 2], [2, 3]] },
    { text: "Don’t stop", timings: ["Do", "not", "stop"], spans: [[0, 2], [2, 3]] },
    { text: "Won't stop", timings: ["Will", "not", "stop"], spans: [[0, 2], [2, 3]] },
    { text: "Shouldn't stop", timings: ["Should", "not", "stop"], spans: [[0, 2], [2, 3]] },
    { text: "Isn't ready", timings: ["Is", "not", "ready"], spans: [[0, 2], [2, 3]] },
    { text: "Ain't done", timings: ["Is", "not", "done"], spans: [[0, 2], [2, 3]] }
  ];

  for (const item of cases) {
    const expectedWords = core.wordRangesFromText(item.text);
    const timeline = core.timelineFromAlignedWords(
      { text: item.text, timingWords: expectedWords },
      item.timings.map((word, index) => ({ word, start: index, end: index + 1 }))
    );
    assert.deepEqual(timeline, item.spans.map(([start, end], wordIndex) => ({ wordIndex, start, end })), item.text);
  }
});
