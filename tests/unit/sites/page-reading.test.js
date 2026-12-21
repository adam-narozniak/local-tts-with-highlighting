const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { withDom } = require("../../helpers/env");
require("../../../extension/site-plugins");

let choosePageRegion, extractPageSegments, Queue;
test.before(async () => {
  ({ choosePageRegion } = await import("../../../extension/page-region.mjs"));
  ({ extractPageSegments } = await import("../../../extension/page-reading.mjs"));
  ({ default: Queue } = await import("../../../extension/reader-queue.mjs"));
});

function fixture(t, name) {
  const html = fs.readFileSync(path.join(__dirname, "../../fixtures/pages", name + ".html"), "utf8");
  return withDom(t, html).document;
}

function read(document, options = {}) {
  const pageRegion = choosePageRegion(document);
  const message = { id: "page", element: pageRegion.root, pageRegion };
  const queue = Queue.fromMessages([message], {
    codeBehavior: options.codeBehavior,
    extractSegments: () => extractPageSegments(pageRegion, options)
  });
  const words = queue.items[0].messageSourceWords;
  for (const [index, spans] of words.entries()) {
    assert.ok(spans.length);
    for (const { node, startOffset, endOffset, text } of spans) {
      assert.ok(pageRegion.includeNode(node));
      assert.equal(node.nodeValue.slice(startOffset, endOffset), text);
    }
    const target = queue.itemForMessageWord(message, index);
    assert.ok(target, "word " + index + " must be seekable");
    assert.equal(queue.messageWordIndexForLocalWord(target.item, target.localWordIndex), index);
  }
  return { items: queue.items, words, speech: queue.items.map(item => item.text ?? item.type) };
}

test("standalone prompts are silent while inline links retain their source offsets", t => {
  const { document } = withDom(t, `<html><body><main><article>
    <p>Opening.</p>
    <p class="newsletter-signup"><a href="/signup">Sign up for the newsletter</a></p>
    <p id="cookie-banner">We use cookies to improve your experience. <a href="/preferences">Manage</a></p>
    <p>Read the <em><a class="newsletter-signup" href="/signup">registration instructions</a></em> first.</p>
    <a class="newsletter-signup" href="/signup">Sign up for the newsletter</a>
    <p><a class="cookie-policy" href="/policy">Cookie settings</a> are optional.</p>
    <p>Closing.</p>
  </article></main></body></html>`);
  const { speech, words } = read(document);
  assert.deepEqual(speech, ["Opening.", "Read the registration instructions first.", "Cookie settings are optional.", "Closing."]);
  assert.equal(words[3][0].node, document.querySelector("p a.newsletter-signup").firstChild);
});

test("plain linked cards and multi-paragraph prompts cannot displace or extend a short story", t => {
  const card = `<div class="card"><a href="/news">Other news</a><p>Tomorrow's events begin at nine.</p></div>`;
  const cookie = `<div><p>We use cookies to improve your browsing experience.</p>
    <p>Learn more in our cookie policy.</p><button>Accept</button></div>`;
  const story = `<h1>Outage update</h1><div><p>We are back.</p></div>`;
  const image = '<img alt="" src="/image">';
  const illustratedCard = card.replace("<a ", image + "<a ");
  const signup = `<section>${image}<h2>Sign up for our newsletter</h2><p>Weekly news.</p><button>Subscribe</button></section>`;
  const { document } = withDom(t, "<html><body><main></main></body></html>");
  for (const body of [story + card, story + illustratedCard, story + signup,
    `<article>${story}${cookie}${card}</article>`, `<div>${cookie}${story}</div>`]) {
    document.querySelector("main").innerHTML = body;
    assert.deepEqual(read(document).speech, ["Outage update.", "We are back."]);
  }
});

test("a blog keeps headings, split words and repeated sentences at their own offsets", t => {
  const document = fixture(t, "blog");
  const { items, words, speech } = read(document);
  assert.deepEqual(speech, [
    "A night on the river.", "At dusk the fireflies came out along the west bank.",
    "After sunset.", "We waited.", "We waited.", "The last boat passed under the bridge."
  ]);
  assert.equal(items[0].pauseAfterMs, 350);
  assert.equal(items[2].pauseAfterMs, 350);
  assert.deepEqual(words[8].map(span => [span.text, span.startOffset, span.endOffset]), [["fire", 12, 16], ["flies", 0, 5]]);
  assert.equal(words[8][1].node, document.querySelector("em").firstChild);
  assert.equal(words[13][0].node, document.querySelector("article a").firstChild);
  assert.equal(words[17][0].node, document.querySelector("section p").firstChild);
  assert.equal(words[19][0].node, document.querySelector("section p").lastChild);
});

test("a token added by normalization leaves surrounding paragraphs mapped to their own words", t => {
  const { document } = withDom(t, `<html><body><article>
    <p>First line.</p><p>Use home .→ home</p><p>Last paragraph.</p>
  </article></body></html>`);
  const { words, items } = read(document);
  assert.deepEqual(words.map(([span]) => span.text), ["First", "line", "Use", "home", "home", "Last", "paragraph"]);
  assert.equal(words[4][0].startOffset, 12);
  assert.equal(words[5][0].node, document.querySelector("p:last-child").firstChild);
  assert.ok(items.some(item => item.messageWordIndexes.includes(-1)));
});

test("documentation follows code and table settings without mapping generated labels to the page", t => {
  const document = fixture(t, "docs");
  const before = ["Check the sensor.", "Try the diagnostic tool before replacing the battery.", "Connect the cable.", "Run this command."];
  const after = ["Expected result.", "Columns: Sensor, Status.", "Wind.", "Ready.", "Disconnect the cable."];
  assert.deepEqual(read(document).speech, [...before, ...after]);
  const stopped = read(document, { codeBehavior: "stop" });
  assert.deepEqual(stopped.speech, [...before, "code-stop", ...after]);
  assert.equal(stopped.items[4].element, document.querySelector("pre"));
  assert.equal(stopped.items[4].sourceText, "sensor check");
  assert.deepEqual(read(document, { codeBehavior: "skip" }).speech, [...before, ...after]);
  const included = read(document, { codeBehavior: "include", repeatTableColumnNames: true });
  assert.equal(included.speech[4], "sensor check");
  assert.equal(included.words[17][0].node, document.querySelector("code").firstChild);
  const wind = included.items.find(item => item.text === "Sensor: Wind.");
  assert.equal(wind.messageWordIndexes[0], -1);
  assert.equal(included.words[wind.messageWordIndexes[1]][0].node, document.querySelector("td").firstChild);
});

test("page prose keeps a source link and drops hidden table data and recommendation links", t => {
  const { document } = withDom(t, `<html><body><main>
    <h1>Reading data</h1><p>Visit <a href="/docs" aria-label="Source code">the repository</a> today.</p>
    <table><tr><th>Name<span style="display:none">Old name</span></th></tr><tr><td>June</td></tr></table>
    <section><h2>See also</h2><ul><li>Next: <a href="/other">Unrelated story</a></li></ul></section>
    <section><h2>Read next</h2><ul><li><a href="/next">Another story</a></li></ul></section>
  </main></body></html>`);
  assert.deepEqual(read(document).speech, ["Reading data.", "Visit the repository today.", "Columns: Name.", "June."]);
});

test("a recommendation heading bounds sibling previews without a section wrapper", t => {
  const recommendations = `<h2>Related articles</h2>
    <article><h3><a href="/a">Walking trails</a></h3>
      <p>Discover the best walks of the season and explore these beautiful landscapes this weekend.</p>
    </article>`;
  const { document } = withDom(t, `<html><body><main>
    <article><h1>Park news</h1><p>Open today.</p></article>${recommendations}
  </main></body></html>`);
  assert.deepEqual(read(document).speech, ["Park news.", "Open today."]);
  const heading = document.querySelector("h2");
  heading.outerHTML = "<div><header><h2>Related articles</h2></header></div>";
  assert.deepEqual(read(document).speech, ["Park news.", "Open today."]);
  document.querySelector("article").insertAdjacentHTML("beforeend", `${recommendations}
    <h3>Other trails</h3><p>Another preview.</p><div><h2>Travel</h2></div><p>Take the train.</p>`);
  assert.deepEqual(read(document).speech, ["Park news.", "Open today.", "Travel.", "Take the train."]);
});

test("a byline before the story keeps the title, while embedded previews stay out of speech", t => {
  const { document } = withDom(t, `<html><body><main>
    <h1>River journal</h1><div class="byline">By Alex</div><time>July 14</time>
    <article><p>First entry.</p>
      <div class="card"><h2><a href="/weather">Weather tomorrow</a></h2>
        <p>Showers in the north.</p><a href="/weather">Read more</a></div>
      <article><h2>Evening</h2><p>The wind died down.</p></article>
      <p>Last entry.</p></article>
  </main></body></html>`);
  assert.deepEqual(read(document).speech, [
    "River journal.", "By Alex", "July 14", "First entry.", "Evening.", "The wind died down.", "Last entry."
  ]);
});

test("a plain div layout preserves line breaks, text after inline markup and the final words", t => {
  const document = fixture(t, "divs");
  const { speech, words } = read(document);
  assert.deepEqual(speech, [
    "Taking the ridge trail", "Leave the village on the east side and cross the little stone bridge.",
    "Follow the red markers uphill to the first bend.", "Turn left.", "Keep the river on your right."
  ]);
  assert.equal(words.at(-1)[0].node, document.querySelector("br").nextSibling);
});

test("a list of linked titles in prose stays readable while menus and section indexes are excluded", t => {
  const { document } = withDom(t, `<html><body><article>
    <nav><ul><li><a href="/">Home</a></li></ul></nav>
    <ul><li><a href="#books">Books</a></li><li><a href="#articles">Articles</a></li></ul>
    <p id="books">Try these books.</p>
    <div><ul><li><a href="/one">The first book</a></li><li><a href="/two">The second book</a></li></ul></div>
    <p>Enjoy reading.</p>
  </article></body></html>`);
  assert.deepEqual(read(document).speech, ["Try these books.", "The first book.", "The second book.", "Enjoy reading."]);
});

test("a long inner group of divs keeps its adjacent title and closing line", t => {
  const first = "The road along the river is closed while crews replace two narrow bridges near the village.";
  const second = "Take the marked diversion through the hills and allow another hour for the return journey.";
  const { document } = withDom(t, `<html><body><div>
    <div>Road closures</div><div><div>${first}</div><div>${second}</div></div><div>Return before dark.</div>
  </div></body></html>`);
  assert.deepEqual(read(document).speech, ["Road closures", first, second, "Return before dark."]);
});

test("documentation section IDs can name widgets without being those widgets", t => {
  const { document } = withDom(t, `<html><body><article>
    <section id="enable-cookies"><h2>Enable cookies</h2><p>Open your browser settings.</p></section>
    <section id="cookie-settings"><h2>Cookie settings</h2><p>Review your choices.</p></section>
    <section id="add-a-sidebar"><h2>Add a sidebar</h2><p>Select the layout.</p></section>
    <section id="configure-the-footer"><h2>Configure the footer</h2><p>Save your changes.</p></section>
    <div id="right-sidebar">Popular products.</div><div id="cookieNotice">Consent required.</div>
  </article></body></html>`);
  assert.deepEqual(read(document).speech, [
    "Enable cookies.", "Open your browser settings.", "Cookie settings.", "Review your choices.",
    "Add a sidebar.", "Select the layout.",
    "Configure the footer.", "Save your changes."
  ]);
});

test("many examples generate ordered stops in a single prose walk", t => {
  const { document } = withDom(t, `<html><body><article>
    ${"<p>Try this.</p><pre>sample</pre>".repeat(100)}<p>Last step.</p>
  </article></body></html>`);
  const region = choosePageRegion(document);
  const original = document.createTreeWalker.bind(document);
  let walks = 0;
  document.createTreeWalker = (root, ...args) => {
    if (root === region.root) walks++;
    return original(root, ...args);
  };
  const segments = extractPageSegments(region, { codeBehavior: "stop" });
  assert.equal(walks, 1);
  assert.equal(segments.length, 201);
  assert.equal(segments.at(-2).type, "code-stop");
  assert.equal(segments.at(-1).text, "Last step.");
});

test("layout tables preserve line breaks and narrate a nested data table once", t => {
  const { document } = withDom(t, `<html><body>
    <table><tr><td><nav>Archive</nav></td><td>
      <table class="infobox"><tr><td>Sidebar.</td></tr></table>
      <table role="presentation"><tr><td>Welcome.<br>Our results.<sup class="reference">[1]</sup>
        <table><tr><th>Place</th></tr><tr><td>Vienna</td></tr></table>
        Next year.
      </td></tr></table>
    </td></tr></table>
  </body></html>`);
  assert.deepEqual(read(document).speech, ["Welcome.", "Our results.", "Columns: Place.", "Vienna.", "Next year."]);
});

test("mapped Readability keeps original repeated and split words without mutating the page", t => {
  const { document } = withDom(t, `<html><body>
    <div class="promo">Continue to the catalog</div>
    <article><h1>The crossing</h1><p>We waited.</p>
    ${"<p>Two small boats made their way across the river while the clouds drifted overhead.</p>".repeat(10)}
    <p>We waited.</p><p>At dusk the fire<em>flies</em> rose.</p>
    <div role="textbox">My draft.</div><aside>See other destinations.</aside></article>
    <div class="promo">Subscribe to updates</div>
  </body></html>`);
  const before = document.body.innerHTML;
  const paragraphs = document.querySelectorAll("article p");
  const clone = document.cloneNode.bind(document);
  let parses = 0;
  document.cloneNode = deep => { parses++; return clone(deep); };
  const { words, speech } = read(document);
  assert.equal(parses, 1);
  assert.equal(speech[0], "The crossing.");
  assert.equal(speech.at(-1), "At dusk the fireflies rose.");
  assert.equal(speech.length, 14);
  assert.deepEqual(words.filter(spans => spans[0].text === "waited").map(spans => spans[0].node),
    [paragraphs[0].firstChild, paragraphs[11].firstChild]);
  assert.deepEqual(words.at(-2).map(s => s.node), [paragraphs[12].firstChild, document.querySelector("em").firstChild]);
  assert.equal(document.body.innerHTML, before);
});

test("a parser failure falls back to the admitted story without reintroducing hidden text", t => {
  const { document } = withDom(t, `<html><body><article><h1>Report</h1>
    ${"<p>Morning brought news from the coast.</p>".repeat(18)}<p hidden>Old story.</p>
    <p>Closing line.</p></article></body></html>`);
  let attempted = false;
  document.cloneNode = () => { attempted = true; throw new Error("unavailable"); };
  const { speech } = read(document);
  assert.ok(attempted);
  assert.equal(speech.length, 20);
  assert.equal(speech.at(-1), "Closing line.");
});

test("a code table maps every separate line and excludes the line number gutter", t => {
  const { document } = withDom(t, `<html><body><main><h1>Console</h1><p>Enter these commands.</p>
    <table><tr><td class="gutter">1 2</td><td class="code"><pre><div><code>tool start</code></div><div><code><span class="comment">tool stop</span></code></div></pre></td></tr></table>
    <p>Finished.</p></main></body></html>`);
  const { words } = read(document, { codeBehavior: "include" });
  assert.deepEqual(words.slice(-5).map(spans => spans[0].text), ["tool", "start", "tool", "stop", "Finished"]);
  assert.equal(words.at(-2)[0].node, document.querySelector(".comment").firstChild);
  const stopped = read(document, { codeBehavior: "stop" });
  assert.equal(stopped.items.find(item => item.type === "code-stop").sourceText, "tool start\ntool stop");
  assert.deepEqual(read(document).speech, ["Console.", "Enter these commands.", "Finished."]);
});

test("an essay laid out in a table keeps each section in order", t => {
  const sections = Array.from({ length: 10 }, (_, i) => `
    <tr><td><h2>Section ${i + 1}</h2><p>The old road crosses the river and follows the ridge into the mountains.</p></td></tr>`);
  const { document } = withDom(t, `<html><body><h1>The crossing</h1>
    <table role="presentation">${sections.join("")}</table></body></html>`);
  const { words } = read(document);
  assert.deepEqual(words.filter(spans => spans[0].text === "mountains").map(spans => spans[0].node),
    [...document.querySelectorAll("td p")].map(p => p.firstChild));
});
