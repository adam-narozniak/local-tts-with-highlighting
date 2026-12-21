const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom } = require("../../helpers/env");
require("../../../extension/site-plugins");

let pageFeatures, classifyPage, pageScore, choosePageRegion;
test.before(async () => {
  ({ pageFeatures, classifyPage, pageScore } = await import("../../../extension/page-classifier.mjs"));
  ({ choosePageRegion } = await import("../../../extension/page-region.mjs"));
});

test("unknown hosts use a structural decision before parsing any article", t => {
  const { document } = withDom(t, `<html><body><main><h1>City news</h1>
    ${'<div><a href="/news">City updates from across the region</a><p>More details soon.</p></div>'.repeat(10)}
    </main></body></html>`, { url: "https://example.net/archive" });
  document.cloneNode = () => assert.fail("a declined feed should never be parsed");
  const input = pageFeatures(document);
  assert.equal(input.links, 10);
  assert.equal(input.articles, 0);
  assert.ok(pageScore(input) < -1);
  assert.equal(classifyPage(document).read, false);
  assert.equal(choosePageRegion(document), null);
  document.querySelector("main").innerHTML = "<h1>A new story</h1><p>It's raining.</p>";
  assert.equal(classifyPage(document).read, true);
});

test("features ignore controls and location, distinguish fragment links and count only numbers", t => {
  const { document } = withDom(t, `<html><body>
    <aside><a href="/a">Other</a></aside><form>Private draft.</form><button>Play</button>
    <article><h1><a href="#help">Help</a></h1><p>Try <a href="/guide">this</a>.</p></article>
    <div contenteditable>Draft.</div><div hidden>Hidden.</div></body></html>`);
  const features = pageFeatures(document);
  assert.equal(features.links, 1);
  assert.equal(features.linkedHeadings, 0);
  assert.equal(features.chars, 12);
  assert.ok(Object.values(features).every(n => Number.isSafeInteger(n) && n >= 0));
  assert.deepEqual(features, pageFeatures(document.cloneNode(true)));
});

test("a manual with an index and code retains its entire passage inside a sidebar layout", t => {
  const { document } = withDom(t, `<html><body><div class="grid-cols-sidebar-content">
    <aside>On this page</aside><main><article><h1>Installation</h1>
    ${"<p>Carefully check your settings and restart the computer.</p>".repeat(12)}
    <pre>tool start</pre><p>Done.</p></article></main></div></body></html>`);
  const text = choosePageRegion(document).textNodes.map(node => node.data);
  assert.equal(text[0], "Installation");
  assert.deepEqual(text.slice(-2), ["tool start", "Done."]);
});

test("a book can have many links while most chapters are uninterrupted prose", t => {
  const chapters = Array.from({ length: 150 }, (_, i) => `
    <h2>${i % 15 ? "Part " + i : '<a href="/web">Introduction</a>'}</h2>
    <p>${"Turn towards the market and follow the signs to the station. ".repeat(3)}
    <a href="/long">See the map for local routes.</a></p>`);
  const { document } = withDom(t, `<html><body><main>${chapters.join("")}</main></body></html>`);
  assert.ok(pageScore(pageFeatures(document)) < -1);
  assert.equal(classifyPage(document).read, true);
  assert.ok(choosePageRegion(document).includeNode(document.querySelector("p:last-child").firstChild));
});
