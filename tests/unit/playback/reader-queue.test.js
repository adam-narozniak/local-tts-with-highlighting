const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom } = require("../../helpers/env");

require("../../../extension/core/reader-core");

let PlaybackQueue;
test.before(async () => {
  ({ default: PlaybackQueue } = await import("../../../extension/reader-queue.mjs"));
});

const defaultMessage = { id: "m1", role: "assistant", index: 0 };

function plan(text, options = {}) {
  return PlaybackQueue.fromMessages([options.message || defaultMessage], {
    ...(options.maxWords ? { maxChunkWords: options.maxWords } : {}),
    ...(options.maxChars ? { maxChunkChars: options.maxChars } : {}),
    extractSegments: () => options.segments || [{ type: "text", text }]
  });
}

test("opening sentences stay intact with their source word positions and paragraph pause", () => {
  const message = { id: "long", role: "assistant", index: 0 };
  const text = "It's called GitHub Pages — a free service for hosting personal websites directly from a GitHub repository.";
  const paragraph = text + " The next sentence starts here.";
  const sourceWords = globalThis.LocalTtsReaderCore.wordRangesFromText(paragraph).map(word => ({ text: word.text }));
  const queue = plan("", { message, segments: [{ type: "text", text: paragraph, sourceWords, pauseAfterMs: 180 }] });

  assert.deepEqual(queue.items.map(item => item.text), [text, "The next sentence starts here."]);
  assert.deepEqual(queue.items.flatMap(item => item.messageWordIndexes), sourceWords.map((_, index) => index));
  assert.deepEqual(queue.items.map(item => item.pauseAfterMs), [0, 180]);
  for (const item of queue.items) {
    assert.equal(queue.highlightTextFor(item), paragraph);
    assert.deepEqual(item.messageSourceWords, sourceWords);
  }
  const target = queue.itemForMessageWord(message, 10);
  assert.equal(target.queueIndex, 0);
  assert.equal(target.localWordIndex, 10);
});

test("the queue leaves long sentences to the model's actual token limit", () => {
  const text = "If " + "we go on and ".repeat(24) + "we get there.";
  const queue = plan(text, { message: { id: "long" } });
  assert.deepEqual(queue.items.map(item => item.text), [text]);
});

test("short chunks preserve narration mapping and code stops", () => {
  const queue = plan("", {
    message: { id: "mapped", role: "assistant", index: 0 },
    maxChars: 18,
    segments: [
      {
        type: "text",
        text: "Status: The entire deployment completed successfully.",
        highlightText: "The entire deployment completed successfully",
        speechWordOffsets: [-1, 0, 1, 2, 3, 4],
        pauseAfterMs: 100
      },
      { type: "code-stop", sourceText: "run();" },
      { type: "text", text: "After code." }
    ]
  });
  const stop = queue.items.findIndex(item => item.type === "code-stop");
  assert.deepEqual(queue.items.slice(0, stop).flatMap(item => item.messageWordIndexes), [-1, 0, 1, 2, 3, 4]);
  assert.equal(queue.items[stop].messageWordIndex, 5);
  assert.equal(queue.items[stop - 1].pauseAfterMs, 100);
  assert.equal(queue.items[stop + 1].text, "After code.");
});

test("builds chunked playback items without mutating messages", () => {
  const message = { id: "m1", role: "assistant", index: 0 };
  const queue = PlaybackQueue.fromMessages([message], {
    codeBehavior: "stop",
    locale: "en-US",
    maxChunkWords: 2,
    extractSegments: () => [{ type: "text", text: "One two three four.", pauseAfterMs: 50 }]
  });

  assert.deepEqual(queue.items.map(item => item.text), ["One two", "three four."]);
  assert.deepEqual(queue.items.map(item => [item.messageWordStartIndex, item.messageWordEndIndex]), [[0, 2], [2, 4]]);
  assert.equal(queue.items[0].pauseAfterMs, 0);
  assert.equal(queue.items[1].pauseAfterMs, 50);
  assert.equal(queue.highlightTextFor(queue.items[0]), "One two three four.");
  assert.equal(message.speechText, undefined);
  assert.equal(message.speechWordCount, undefined);
});

test("maps narrated table words back to visible highlight words without highlighting labels", () => {
  const message = { id: "m2", role: "assistant", index: 0 };
  const queue = plan("", {
    message,
    segments: [{
      type: "text",
      text: "Row 1. Area: Build minutes. Limit: 50 GB/month.",
      highlightText: "Build minutes 50 GB/month",
      speechWordOffsets: [-1, -1, -1, 0, 1, -1, 2, 3, 4]
    }]
  });
  const [rowItem, areaItem, limitItem] = queue.items;

  assert.deepEqual(rowItem.messageWordIndexes, [-1, -1]);
  assert.equal(queue.messageWordIndexForLocalWord(rowItem, 0), -1);
  assert.deepEqual(areaItem.messageWordIndexes, [-1, 0, 1]);
  assert.deepEqual([areaItem.messageWordStartIndex, areaItem.messageWordEndIndex], [0, 2]);
  assert.equal(queue.messageWordIndexForLocalWord(areaItem, 0), -1);
  assert.equal(queue.messageWordIndexForLocalWord(areaItem, 1), 0);
  assert.deepEqual(limitItem.messageWordIndexes, [-1, 2, 3, 4]);
  assert.equal(queue.messageWordIndexForLocalWord(limitItem, 0), -1);
  assert.equal(queue.messageWordIndexForLocalWord(limitItem, 1), 2);
  assert.deepEqual(queue.itemForMessageWord(message, 0), { item: areaItem, queueIndex: 1, localWordIndex: 1 });
  assert.equal(queue.highlightTextFor(areaItem), "Build minutes 50 GB/month");
});

test("computes unread live queue items from consumed words and stops when the prefix diverges", () => {
  const codeElement = {};
  const message = { id: "m3", role: "assistant", index: 0 };
  const segments = [
    { type: "text", text: "Alpha beta gamma delta." },
    { type: "code-stop", element: codeElement },
    { type: "text", text: "After code." }
  ];
  const queue = plan("", { message, segments });
  assert.equal(queue.items[1].messageWordIndex, 4);
  assert.equal(queue.consumedPrefixMatches("m3", 4, queue), true);

  const rebuilt = plan("", { message: { id: "m3", role: "assistant", index: 0 }, segments });
  const extension = queue.extendFromRebuiltMessage("m3", 2, rebuilt);
  assert.equal(extension.consumedWordCount, 2);
  assert.deepEqual(extension.items.map(item => item.type), ["speech", "code-stop", "speech"]);
  assert.equal(extension.items[0].text, "gamma delta.");
  assert.deepEqual([extension.items[0].messageWordStartIndex, extension.items[0].messageWordEndIndex], [2, 4]);
  assert.equal(extension.addedItemCount, 3);
  assert.deepEqual(queue.itemForMessageWord(message, 2), { item: extension.items[0], queueIndex: 3, localWordIndex: 0 });

  const diverged = plan("Alpha beta changed delta epsilon.", { message: { id: "m4", role: "assistant", index: 0 } });
  const base = plan("Alpha beta gamma delta.", { message: { id: "m4", role: "assistant", index: 0 } });
  const blocked = base.extendFromRebuiltMessage("m4", 4, diverged);
  assert.equal(blocked.addedItemCount, 0);
  assert.deepEqual(blocked.items, []);
  assert.equal(base.items.length, 1);
});

test("replaces an edited future sentence while retaining the completed snapshot and later messages", () => {
  const queue = plan("First sentence. Use port 5173.");
  const completed = queue.items[0];
  const nextMessage = plan("Next message.", { message: { id: "m2" } }).items[0];
  queue.items.push(nextMessage);
  assert.equal(queue.reconcilePendingMessage(1, plan("First sentence. Use port 8000.")).status, "changed");
  assert.equal(queue.items[0], completed);
  assert.equal(queue.items[1].text, "Use port 8000.");
  assert.equal(queue.items[2], nextMessage);
});

test("an edit during synthesis replaces the pending item and makes its old identity stale", () => {
  const queue = plan("Use port 5173.");
  const synthesizing = queue.items[0];
  assert.equal(queue.reconcilePendingMessage(0, plan("Use port 8000.")).status, "changed");
  assert.notEqual(queue.items[0], synthesizing);
  assert.equal(queue.items[0].text, "Use port 8000.");
  assert.equal(queue.reconcilePendingMessage(0, plan("Use port 8000.")).status, "unchanged");
});

test("DOM-only replacement refreshes sources without changing audio item identity", () => {
  const queue = plan("Same text.");
  const item = queue.items[0];
  const replacement = { id: "m1", element: { replacement: true } };
  const rebuilt = plan("Same text.", { message: replacement });
  rebuilt.items[0].messageSourceWords = [[{ node: "replacement-source" }]];
  assert.equal(queue.reconcilePendingMessage(0, rebuilt).status, "unchanged");
  assert.equal(queue.items[0], item);
  assert.equal(item.message, replacement);
  assert.equal(item.messageSourceWords[0][0].node, "replacement-source");
});

test("edits before the consumed cursor or shortened prefixes stop reconciliation without mutating the queue", () => {
  const queue = plan("First sentence. Next sentence.");
  const before = queue.items.slice();
  assert.equal(queue.reconcilePendingMessage(1, plan("Inserted sentence. First sentence. Next sentence.")).status, "conflict");
  assert.deepEqual(queue.items, before);

  const short = plan("One two three four", { maxWords: 2 });
  assert.equal(short.reconcilePendingMessage(1, plan("One")).status, "conflict");
});

test("append-only streaming keeps consumed words out of rebuilt chunks", () => {
  const queue = plan("One two");
  assert.equal(queue.reconcilePendingMessage(1, plan("One two three four")).status, "changed");
  assert.deepEqual(queue.items.map(item => item.text), ["One two", "three four"]);
  assert.equal(queue.reconcilePendingMessage(1, plan("One two three four")).status, "unchanged");
  assert.equal(queue.reconcilePendingMessage(2, plan("One two three four five")).status, "changed");
  assert.equal(queue.items[2].text, "five");
});

test("resuming within a chunk preserves its consumed prefix across repeated checks", () => {
  const queue = plan("One two three four");
  assert.equal(queue.reconcilePendingMessage(0, plan("One two three changed"), 2).status, "changed");
  assert.equal(queue.items[0].text, "One two three changed");
  assert.equal(queue.reconcilePendingMessage(0, plan("One two three changed"), 2).status, "unchanged");
  assert.equal(queue.reconcilePendingMessage(1, plan("One two three changed more")).status, "changed");
  assert.equal(queue.items[1].text, "more");
});

test("generated narration participates in the consumed prefix independently of highlight indexes", () => {
  const segments = value => [{ type: "text", text: `Row 1. Port: ${value}.`, highlightText: value, speechWordOffsets: [-1, -1, -1, 0] }];
  const queue = plan("", { segments: segments("5173") });
  assert.equal(queue.reconcilePendingMessage(1, plan("", { segments: segments("8000") })).status, "changed");
  assert.equal(queue.items[1].text, "Port: 8000.");
  assert.deepEqual(queue.items[1].messageWordIndexes, [-1, 0]);
});

test("reconciliation respects passed code stops and ignores UI labels inside code blocks", t => {
  const element = { textContent: "code" };
  const segments = [{ type: "text", text: "Before." }, { type: "code-stop", element }, { type: "text", text: "After." }];
  const queue = plan("", { segments });
  assert.equal(queue.reconcilePendingMessage(2, plan("", { segments })).status, "unchanged");
  assert.equal(queue.items.filter(item => item.type === "code-stop").length, 1);
  assert.equal(queue.items[2].text, "After.");

  const extraction = require("../../../extension/site-plugins/dom-extraction");
  const { document } = withDom(t, '<article><p>Before.</p><pre><button>Copy</button><code>print("hello")</code><span hidden>hidden</span></pre><p>After.</p></article>');
  const message = { id: "code", element: document.querySelector("article") };
  const build = () => PlaybackQueue.fromMessages([message], {
    extractSegments: () => extraction.extractDomSegments(message.element, { codeBehavior: "stop" })
  });
  const domQueue = build();
  document.querySelector("button").textContent = "Copied!";
  assert.equal(domQueue.reconcilePendingMessage(2, build()).status, "unchanged");
  document.querySelector("code").textContent = 'print("changed")';
  assert.equal(domQueue.reconcilePendingMessage(2, build()).status, "conflict");
});

test("deleting pending text advances to the next queued message", () => {
  const queue = plan("First sentence. Delete this.");
  const next = plan("Next message.", { message: { id: "m2" } }).items[0];
  queue.items.push(next);
  assert.equal(queue.reconcilePendingMessage(1, plan("First sentence.")).status, "changed");
  assert.equal(queue.items[1], next);
});

test("seeking in unchanged text retains earlier word targets and the playback offset", () => {
  const queue = plan("One two three four");
  const item = queue.items[0];
  const result = queue.reconcilePendingMessage(0, plan("One two three four"), 2);
  assert.equal(result.status, "unchanged");
  assert.equal(result.startWordIndex, 2);
  assert.equal(queue.items[0], item);
  assert.equal(queue.itemForMessageWord(defaultMessage, 0).localWordIndex, 0);
  assert.equal(queue.itemForMessageWord(defaultMessage, 1).localWordIndex, 1);
});
