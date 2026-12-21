const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { withDom, withGlobals } = require("../../helpers/env");
require("../../../extension/site-plugins");

let choosePageRegion;
test.before(async () => {
  ({ choosePageRegion } = await import("../../../extension/page-region.mjs"));
});

function page(t, body) {
  return withDom(t, `<html><body>${body}</body></html>`).document;
}

const expected = {
  blog: [
    "A night on the river", "At dusk the fire", "flies", "came out along the", "west bank", ".",
    "After sunset", "We waited.", "We waited.", "The last boat passed under the bridge."
  ],
  docs: [
    "Check the sensor", "Try the", "diagnostic tool", "before replacing the battery.",
    "Connect the cable", "Run this command", "sensor check", "Expected result",
    "Sensor", "Status", "Wind", "Ready", "Disconnect the cable."
  ],
  short: ["First frost", "Cover the basil."],
  divs: [
    "Taking the ridge trail", "Leave the village on the east side and cross the little stone bridge.",
    "Follow the", "red markers", "uphill to the first bend.", "Turn left.", "Keep the river on your right."
  ],
  feed: null
};

for (const [fixture, texts] of Object.entries(expected)) {
  test(`page region preserves original nodes in reading order on ${fixture}`, t => {
    const html = fs.readFileSync(path.join(__dirname, "../../fixtures/pages", fixture + ".html"), "utf8");
    const { document } = withDom(t, html);
    const before = document.body.innerHTML;
    const region = choosePageRegion(document);
    assert.equal(document.body.innerHTML, before);
    if (!texts) return assert.ok(!region);
    const { root, includeNode, textNodes } = region;
    assert.deepEqual(textNodes.map(node => node.nodeValue.trim()), texts);
    assert.equal(new Set(textNodes).size, textNodes.length);
    assert.ok(textNodes.every(node => root.contains(node) && includeNode(node)));
    for (const element of root.querySelectorAll("br, pre, th, td")) assert.ok(includeNode(element));
    const later = document.createTextNode("A different page.");
    root.appendChild(later);
    assert.equal(includeNode(later), false);
  });
}

test("a leading title and introduction belong to the story, unrelated cards do not", t => {
  const document = page(t, `<main>
    <header><h1>Autumn migration</h1></header>
    <p>A report from the coast.</p>
    <article><p>We saw cranes fly over the dunes.</p><p>Two more flocks followed at dawn.</p></article>
    <article><h2><a href="/visit">Visit us</a></h2><p>Plan a trip.</p></article>
  </main>`);
  assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.nodeValue), [
    "Autumn migration", "A report from the coast.", "We saw cranes fly over the dunes.", "Two more flocks followed at dawn."
  ]);
});

test("invisible copies, editable controls and prompts are excluded even inside an article", t => {
  const document = page(t, `<article>
    <div class="mobile"><h1>Small screen</h1><p>Duplicate.</p></div>
    <p style="opacity:0">Hidden.</p><p aria-hidden="true">Hidden.</p>
    <section style="max-height:0;overflow:hidden"><p>Hidden copy.</p></section>
    <div style="width:0px;overflow-x:clip"><p>Hidden copy.</p></div>
    <div inert><p>Hidden.</p></div><details><p>Collapsed.</p></details>
    <p style="content-visibility:auto">A very short post.</p>
    <div contenteditable="plaintext-only">Draft.</div><div role="textbox">Notes.</div>
    <div id="cookieNotice">Accept cookies.<button>Yes</button></div>
    <div role="dialog">Register for free.</div><div role="toolbar">Share.</div>
  </article>`);
  withGlobals(t, { getComputedStyle: e => e.classList.contains("mobile") ? { display: "none" } : e.style });
  assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.nodeValue), ["A very short post."]);
});

test("a feed of cards, navigation or a headline alone is ambiguous", t => {
  for (const body of [
    '<main><h1>Updates</h1><a href="/a">Archive</a> | <a href="/b">News</a></main>',
    '<div class="card-grid"><div class="card">Travel details</div><div class="card">Concert tomorrow</div></div>',
    '<main><h1>Latest</h1><div><h2><a href="/a">City</a></h2>Parade on Friday.</div><div><h2><a href="/b">Weather</a></h2>Dry weekend.</div></main>',
    '<main><div><a href="/a"><h2>City</h2></a><p>Parade on Friday.</p></div><div><a href="/b"><h2>Weather</h2></a><p>Dry weekend.</p></div></main>',
    '<main><h1>Today</h1><div><h2>City</h2><p>Parade on Friday.</p><a href="/a">Read more</a></div><div><h2>Weather</h2><p>Dry weekend.</p><p><a href="/b">Continue reading →</a></p></div></main>',
    '<h1>Coming soon</h1><button>Notify me</button>',
    '<nav>Menu</nav><div role="textbox">Private.</div>'
  ]) {
    assert.ok(!choosePageRegion(page(t, body)), body);
  }
});

test("linked previews under a recommendation heading cannot replace or extend the story", t => {
  const previews = `<section><h2>Related articles</h2>
    <div><h3><a href="/a">Walking trails</a></h3><p>Discover the best walks of the season.</p></div>
    <div><h3><a href="/b">River levels</a></h3><p>Check for flooding before you go.</p></div>
  </section>`;
  for (const nested of [true, false]) {
    const document = page(t, `<main><article><h1>Park news</h1><p>Open today.</p>${nested ? previews : ""}</article>
      ${nested ? "" : previews}</main>`);
    assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.data), ["Park news", "Open today."]);
  }
});

test("continuation links identify a feed even inside nested link-only wrappers", t => {
  const document = page(t, `<main><h1>Today</h1>
    <div><h2>City</h2><p>Parade on Friday.</p><div><a href="/city">Read more</a></div></div>
    <div><h2>Weather</h2><p>Dry weekend.</p><div><span><a href="/weather">Read more</a></span></div><img alt="" src="/weather.jpg"></div>
  </main>`);
  assert.equal(choosePageRegion(document), null);
});

test("a feed introduction does not turn fully linked cards into a story", t => {
  const cards = `<article><a href="/parks"><h2>Parks open</h2><p>Morning walk.</p></a></article>
    <article><a href="/gym"><h2>Gym prices</h2><p>New costs.</p></a></article>`;
  const plain = `<a class="card" href="/parks"><div>Parks open</div><div>Morning walk.</div></a>
    <a class="card" href="/gym"><div>Gym prices</div><div>New costs.</div></a>`;
  for (const group of [cards, plain, plain.replaceAll('class="card"', '')]) {
    const document = page(t, `<main><h1>Latest news</h1><p>Our latest reporting.</p>${group}</main>`);
    assert.equal(choosePageRegion(document), null);
    document.querySelector("main").innerHTML = `<article><h1>Park news</h1><p>Open today.</p>${group}</article>`;
    assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.data), ["Park news", "Open today."]);
  }
});

test("a longer summary cannot turn one of several teasers into the main story", t => {
  const document = page(t, `<main><h1>Latest news</h1>
    <article><h2><a href="/city">City Hall</a></h2><p>The city council will vote on a proposal to build a bridge across the river and expand the bicycle path this summer.</p></article>
    <article><h2><a href="/food">Dining</a></h2><p>New dishes.</p></article>
  </main>`);
  assert.equal(choosePageRegion(document), null);
});

test("a feed with linked titles and separate summaries needs no semantic landmarks", t => {
  const fixture = fs.readFileSync(path.join(__dirname, "../../fixtures/pages/feed.html"), "utf8");
  for (const tag of ["span", "div"]) {
    const html = fixture.replaceAll("article>", "div>").replaceAll("h2>", tag + ">");
    const { document } = withDom(t, html);
    assert.equal(choosePageRegion(document), null);
  }
});

test("page-wide forms can contain a story while controls and ordinary forms stay excluded", t => {
  const document = page(t, `<form id="form1"><input type="hidden" name="__VIEWSTATE">
    <main><article><h1>Tax instructions</h1><p>This is the main story.</p>
      <label>Name <input></label><textarea>Draft</textarea><button>Send</button>
    </article></main>
  </form>`);
  assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.data), ["Tax instructions", "This is the main story."]);
  document.body.innerHTML = "<form><h1>Subscribe</h1><p>Enter your name.</p><input></form>";
  assert.equal(choosePageRegion(document), null);
});

test("an article's title, slug and topic classes do not label it as navigation or a prompt", t => {
  for (const metadata of ['aria-label="How to customize the sidebar"', 'id="cookie-policy"', 'class="post tag-cookies category-newsletter"']) {
    const document = page(t, `<article ${metadata}><h1>Notes</h1><p>Opening.</p>
      <div aria-label="Sidebar">News.</div><p>Closing.</p></article>`);
    assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.data), ["Notes", "Opening.", "Closing."]);
  }
});

test("sections with heading anchors in a manual are prose, not separate stories", t => {
  const document = page(t, `<main><h1>Help</h1>
    <section><h2><a href="#start">Start</a></h2><p>Open the lid.</p></section>
    <section><h2><a href="#end">End</a></h2><p>Close the lid.</p></section>
  </main>`);
  assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.nodeValue), [
    "Help", "Start", "Open the lid.", "End", "Close the lid."
  ]);
});

test("a long article includes its last paragraph without viewport checks or repeated style walks", t => {
  const count = 2000;
  const document = page(t, `<article><h1>Notes</h1>${"<p>Another entry.</p>".repeat(count)}<p>The end.</p></article>`);
  let reads = 0;
  withGlobals(t, { getComputedStyle: e => { reads++; return e.style; } });
  const { textNodes } = choosePageRegion(document);
  assert.equal(textNodes.length, count + 2);
  assert.ok(textNodes.at(-1) === document.querySelector("article").lastChild.firstChild);
  assert.ok(reads <= document.querySelectorAll("*").length);
});

test("layout classes and substantial inline links do not disqualify prose", t => {
  const document = page(t, `<div class="layout-with-sidebar">
    <article class="has-sidebar comments-open">
      <h1>Accommodations</h1>
      <p>Try <a href="/inn">the old mountain inn</a> or <a href="/camp">the public campground</a>.</p>
      <div class="sidebar"><p>Popular destinations</p></div>
      <div class="comments"><p>Your thoughts?</p></div>
    </article>
  </div>`);
  document.body.className = "has-sidebar comments-open";
  const expected = [
    "Accommodations", "Try ", "the old mountain inn", " or ", "the public campground", "."
  ];
  assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.nodeValue), expected);
  const paragraph = document.querySelector("article > p");
  paragraph.outerHTML = `<div>${paragraph.innerHTML}</div>`;
  assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.nodeValue), expected);
});

test("a single plain sentence can be the whole page", t => {
  const post = "Doors open at eight.";
  for (const body of [post, `<div>${post}</div>`, `<div><span>${post}</span></div>`, `<section>${post}</section>`, "<div>Doors open at <b>eight</b>.</div>"]) {
    const document = page(t, body);
    assert.equal(choosePageRegion(document).textNodes.map(node => node.nodeValue).join(""), post);
  }
});

test("a titled story wins over a nearby teaser and unlabelled prompts with controls", t => {
  const document = page(t, `<main>
    <article>
      <h1>Bakery notes</h1><p>We use cookies as decorations.</p>
      <div><p>We use cookies to improve your experience.</p><button>Accept</button></div>
      <div><p>We use cookies on our site.</p><div><button>Accept</button><button>Decline</button></div></div>
      <div>Sign up for our newsletter.<input type="email"></div>
      <section><h2>Sign up for our newsletter</h2><p>Get our weekly digest.</p><div><button>Subscribe</button></div></section>
    </article>
    <article><h2><a href="/news">Other news</a></h2><p>Read the town council report and find out which streets are due for repairs before the next festival.</p></article>
  </main>`);
  assert.deepEqual(choosePageRegion(document).textNodes.map(node => node.nodeValue), [
    "Bakery notes", "We use cookies as decorations."
  ]);
});
