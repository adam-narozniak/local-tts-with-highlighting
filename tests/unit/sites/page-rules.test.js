const assert = require("node:assert/strict");
const test = require("node:test");
const { withDom } = require("../../helpers/env");
require("../../../extension/site-plugins");

let pageRule, choosePageRegion;
test.before(async () => {
  ({ pageRule } = await import("../../../extension/site-plugins/page-rules.mjs"));
  ({ choosePageRegion } = await import("../../../extension/page-region.mjs"));
});

function rule(t, url, html) {
  const { document } = withDom(t, `<html><body>${html}</body></html>`, { url });
  const before = document.body.innerHTML;
  const result = pageRule(document);
  if (result?.read === false) assert.equal(choosePageRegion(document), null);
  assert.equal(document.body.innerHTML, before);
  if (result?.read) assert.ok(document.body.contains(result.root));
  return result;
}

function words(result) {
  assert.equal(result?.read, true);
  const region = choosePageRegion(result.root.ownerDocument);
  assert.equal(region?.root, result.root);
  return region.textNodes.map(node => node.data.trim());
}

const wiki = `<main id="content">
  <header><h1 id="firstHeading">Blue whale</h1><div class="vector-dropdown">Languages</div></header>
  <div class="vector-body-before-content">From Wikipedia</div>
  <div id="mw-content-text"><div class="mw-parser-output">
    <div class="hatnote">Other uses</div><table class="infobox"><tr><td>Species</td></tr></table>
    <p>A <a>whale</a>.<sup class="reference">[1]</sup></p>
    <section aria-labelledby="Habitat"><h2>Habitat</h2><p>Open ocean.</p></section>
    <section aria-labelledby="References"><h2>References</h2><ol><li>A source.</li></ol></section>
    <section aria-labelledby="External_links"><h2>External links</h2></section>
  </div></div><div class="catlinks">Categories</div>
</main>`;

test("Wikipedia keeps the heading and article but skips tools, notes and references", t => {
  const url = "https://en.wikipedia.org/wiki/Blue_whale";
  assert.deepEqual(words(rule(t, url + "#Habitat", wiki)), ["Blue whale", "A", "whale", ".", "Habitat", "Open ocean."]);
  assert.equal(rule(t, url + "?action=edit", wiki), null);
  assert.equal(rule(t, "https://en.wikipedia.org/wiki/Talk:Blue_whale", wiki), null);
  const home = "https://en.wikipedia.org/wiki/Main_Page";
  assert.deepEqual(rule(t, home, '<main id="content"><div id="mp-topbanner">Welcome</div></main>'), { read: false });
  assert.equal(rule(t, home, wiki), null);
});

const story = `<main><article><h1>Spring</h1>
  <div data-component="byline-block">Share</div>
  <div data-component="text-block"><p>Birds return.</p></div>
  <div data-component="links-block">More stories</div>
  <div data-component="text-block"><p>Flowers open.</p></div>
  <div data-component="tag-list-block">Nature</div>
</article><aside>Latest</aside></main>`;
const index = `<main><article><div data-indexcard="true">First</div><div data-indexcard="true">Second</div></article></main>`;

test("BBC checks the current story or index markup as well as the route", t => {
  const news = "https://www.bbc.com/news";
  const url = news + "/articles/abc";
  assert.deepEqual(words(rule(t, url, story)), ["Spring", "Birds return.", "Flowers open."]);
  for (const home of [news, "https://www.bbc.co.uk/"]) assert.deepEqual(rule(t, home, index), { read: false });
  assert.equal(rule(t, news, story), null);
  assert.equal(rule(t, url, index), null);
});

const files = '<table aria-labelledby="folders-and-files"><tr><td>main.js</td></tr></table>';
const markdown = '<article class="markdown-body"><h1>Weather</h1><pre>weather --today</pre></article>';

test("GitHub reads rendered README files and declines a directory alone", t => {
  const repo = "https://github.com/example/weather";
  for (const url of [repo, repo + "/tree/main/tools"]) {
    assert.deepEqual(words(rule(t, url, `<main>${files}${markdown}</main>`)), ["Weather", "weather --today"]);
    assert.deepEqual(rule(t, url, `<main>${files}</main>`), { read: false });
  }
  assert.deepEqual(words(rule(t, repo + "/blob/main/README.md", `<main>${markdown}</main>`)), ["Weather", "weather --today"]);
  assert.equal(rule(t, repo + "/issues/4", `<main>${files}${markdown}</main>`), null);
  assert.equal(rule(t, repo, "<main>Loading</main>"), null);
});

const submission = '<tr class="athing"><td><span class="titleline">A story</span></td></tr>';
const feed = `<table id="hnmain">${submission}${submission}</table>`;

test("Hacker News declines a front page of submissions and leaves discussions alone", t => {
  const home = "https://news.ycombinator.com/";
  assert.deepEqual(rule(t, home, feed), { read: false });
  assert.deepEqual(rule(t, home + "news?p=2", feed), { read: false });
  assert.equal(rule(t, home + "item?id=3", feed), null);
});

const docs = `<main id="content"><h1>Requests</h1><details class="baseline-indicator">Available</details>
  <section class="content-section"><p>Get data.</p><pre>fetch(url)</pre></section>
  <section aria-labelledby="see_also">Other APIs</section>
  <section class="article-footer">Send feedback</section>
</main><aside>All docs</aside>`;

test("MDN retains code and the page heading while excluding compatibility prompts and feedback", t => {
  assert.deepEqual(words(rule(t, "https://developer.mozilla.org/en-US/docs/Web/API/Fetch", docs)), ["Requests", "Get data.", "fetch(url)"]);
  assert.equal(rule(t, "https://developer.mozilla.org/en-US/blog/article", docs), null);
});

test("a matching path and markup on an unrelated host never activate a site rule", t => {
  for (const [url, body] of [
    ["https://notwikipedia.org/wiki/Blue_whale", wiki],
    ["https://www.bbc.com.example.org/news/articles/abc", story],
    ["https://fake.github.com/example/weather", `<main>${files}${markdown}</main>`],
    ["https://news.ycombinator.com.example.org/", feed],
    ["https://developer.mozilla.org@example.org/en-US/docs/Web/API/Fetch", docs]
  ]) assert.equal(rule(t, url, body), null, url);
});
