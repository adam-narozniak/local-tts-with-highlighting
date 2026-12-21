const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom, withGlobals } = require("../../helpers/env");
const { extractSelectionSegments } = require("../../../extension/site-plugins/selection");

function article(t, markup) {
  const { document } = withDom(t, `<html><body><article>${markup}</article></body></html>`);
  return document.querySelector("article");
}

// Linkedom's Range does not implement setStart/setEnd or expose boundary points.
function extract(startContainer, startOffset, endContainer, endOffset) {
  return extractSelectionSegments({ startContainer, startOffset, endContainer, endOffset });
}

test("clips a single text node at UTF-16 offsets, even inside repeated words", t => {
  const prefix = "📚 repeated re";
  const selection = "peated  \n  rep";
  const root = article(t, `<p>${prefix}${selection}eated repeated</p>`);
  const node = root.firstChild.firstChild;
  const start = prefix.length;
  const end = start + selection.length;
  const [segment] = extract(node, start, node, end);
  assert.equal(segment.text, "peated rep");
  assert.deepEqual(segment.sourceWords, [
    [{ node, text: "peated", startOffset: start, endOffset: start + 6 }],
    [{ node, text: "rep", startOffset: end - 3, endOffset: end }]
  ]);
  assert.equal(root.firstChild.firstChild, node);
});

test("a token introduced by speech normalization cannot displace an original word", t => {
  const node = article(t, "<p>home .→ home</p>").firstChild.firstChild;
  const [segment] = extract(node, 5, node, node.length);
  assert.equal(segment.text, ".\nhome");
  assert.deepEqual(segment.sourceWords, [[{ node, startOffset: 8, endOffset: 12, text: "home" }]]);
});

test("keeps block order and exact cross-inline spans through queue chunking and seeking", async t => {
  const root = article(t, [
    "<p>ignore auto<em>save</em> <a href='#'>the file</a></p>",
    "<h2>Sources</h2>",
    "<ul><li>Don<strong>’</strong>t stop<br>Second line</li><li>Next</li></ul>",
    "<p><strong>last words</strong> ignore</p>"
  ].join("\n"));
  const first = root.querySelector("p").firstChild;
  const last = root.querySelector("p:last-child strong").firstChild;
  const segments = extract(first, 7, last, 7);
  assert.deepEqual(segments.map(segment => segment.text), [
    "autosave the file", "Sources", "Don’t stop", "Second line", "Next", "last wo"
  ]);
  assert.deepEqual(segments[0].sourceWords[0], [
    { node: first, text: "auto", startOffset: 7, endOffset: 11 },
    { node: root.querySelector("em").firstChild, text: "save", startOffset: 0, endOffset: 4 }
  ]);
  const { default: PlaybackQueue } = await import("../../../extension/reader-queue.mjs");
  const message = { id: "selection", element: root };
  const queue = PlaybackQueue.fromMessages([message], { maxChunkWords: 2, extractSegments: () => segments });
  const spans = queue.items[0].messageSourceWords;
  assert.deepEqual(spans[4].map(span => span.text), ["Don", "’", "t"]);
  assert.deepEqual(spans.at(-1), [{ node: last, text: "wo", startOffset: 5, endOffset: 7 }]);
  assert.equal(queue.itemForMessageWord(message, spans.length - 1).item, queue.items.at(-1));
  assert.equal(queue.itemForMessageWord(message, spans.length), null);
});

test("element offsets delimit children and never expand a partially selected table or code block", t => {
  const root = article(t, "<p>before</p><pre>read\ncode</pre><table><tr><td>one</td><td>two</td></tr></table><p>after</p>");
  const row = root.querySelector("tr");
  const before = root.firstChild;
  assert.deepEqual(extract(root, 1, row, 1).map(s => s.text), ["read\ncode", "one"]);
  assert.deepEqual(extract(before, 1, root, 2).map(s => s.text), ["read\ncode"]);
  assert.deepEqual(extract(row, 1, root.lastChild.firstChild, 0).map(s => s.text), ["two"]);
});

test("skips non-content and extension controls without dropping selected links or citations", t => {
  const root = article(t, [
    "<p>Read <a href='https://example.test/' title='Source'>this</a><sup>1</sup></p>",
    "<script>secret</script><style>body{}</style><noscript>hidden</noscript>",
    "<div hidden>hidden</div><span aria-hidden='true'>icon</span>",
    "<button>play</button><input type='password' value='secret'><textarea>secret</textarea>",
    "<div contenteditable='true'>private draft</div>",
    "<div class='local-tts-panel'>status</div><div class='local-tts-message-toolbar'>toolbar</div>",
    "<p>Done.</p>"
  ].join(""));
  assert.deepEqual(extract(root, 0, root, root.childNodes.length).map(s => s.text), ["Read this1", "Done."]);
});

test("computed formatting separates CSS blocks, preserves display:contents, and skips invisible or unselectable runs", t => {
  const root = article(t, "<p>one<span>two</span><em>skip</em><b>skip</b><a>three</a></p>");
  const p = root.firstChild;
  withGlobals(t, { getComputedStyle: element => ({
    display: { P: "block", SPAN: "contents", A: "block" }[element.tagName] || "inline",
    visibility: "visible",
    userSelect: element.tagName === "EM" ? "none" : "auto"
  }) });
  for (const element of root.querySelectorAll("*")) {
    element.checkVisibility = () => !element.matches("b, span");
  }
  assert.deepEqual(extract(p, 0, p, p.childNodes.length).map(s => s.text), ["onetwo", "three"]);
});

test("empty, collapsed, and whitespace-only ranges do not create speech", t => {
  const root = article(t, "<p>   </p>");
  assert.deepEqual(extractSelectionSegments(null), []);
  assert.deepEqual(extractSelectionSegments({ collapsed: true }), []);
  assert.deepEqual(extract(root, 0, root, 1), []);
});
