const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { withDom } = require("../../helpers/env");
const sites = require("../../helpers/site-fixtures");
const { pluginForLocation } = require("../../../extension/site-plugins");

function discover(plugin, document) {
  const messages = [];
  for (const element of plugin.messageElements(document)) {
    const message = plugin.messageFromElement(element, messages.length);
    if (message) messages.push(message);
  }
  return messages;
}

for (const fixture of sites) {
  test(fixture.label + " isolates item text, controls and source spans across rescans and replacements", t => {
    const { id, url, chat } = fixture;
    const plugin = pluginForLocation(url);
    assert.equal(plugin.id, id);
    assert.equal(plugin.label, fixture.label);
    assert.equal(plugin.liveUpdates, chat);

    const html = readFileSync(path.join(__dirname, "../../fixtures/sites", id + ".html"), "utf8");
    const { document } = withDom(t, html, { url });
    const pristineBody = document.body.cloneNode(true);
    const messages = discover(plugin, document);
    const ids = messages.map(message => message.id);
    assert.equal(messages.length, fixture.messages.length);
    assert.equal(new Set(ids).size, messages.length);
    assert.deepEqual(discover(plugin, document).map(message => message.id), ids);

    for (const [index, message] of messages.entries()) {
      const role = chat ? ["user", "assistant"][index] : "item";
      const label = chat ? role + " message" : fixture.label + " " + fixture.item;
      assert.equal(message.role, role);
      assert.equal(message.label, label + " " + (index + 1));
      assert.equal(plugin.includeRole(role, { includeUser: false, includeAssistant: true }), role !== "user");
      assert.equal(plugin.includeRole(role, { includeUser: true, includeAssistant: false }), role !== "assistant");
      assert.equal(plugin.includeRole(role, { includeUser: false, includeAssistant: false }), !chat);

      const segments = plugin.extractSegments(message.element);
      assert.equal(segments.map(segment => segment.text).join("\n"), fixture.messages[index]);
      const inBody = plugin.highlightFilter(message.element);
      for (const segment of segments) {
        assert.ok(segment.sourceWords?.length);
        for (const { node, startOffset, endOffset, text } of segment.sourceWords.flat()) {
          assert.ok(message.element.contains(node) && inBody(node));
          assert.equal(node.nodeValue.slice(startOffset, endOffset), text);
        }
      }
    }

    // A framework may remount the whole thread without the extension's IDs.
    document.body.replaceWith(pristineBody);
    const replacements = discover(plugin, document);
    assert.equal(replacements.length, messages.length);
    for (const [index, message] of replacements.entries()) {
      assert.notEqual(message.element, messages[index].element);
      assert.equal(message.id === ids[index], !fixture.anonymous);
      const spans = plugin.extractSegments(message.element).flatMap(segment => segment.sourceWords.flat());
      assert.ok(spans.length && spans.every(span => message.element.contains(span.node)));
    }
  });
}

test("Claude turn keys survive remounts but change when a virtualized row is reused", t => {
  const { document } = withDom(t, '<main><div data-turn-key="first"><div data-testid="user-message">First</div></div></main>');
  const plugin = pluginForLocation("https://claude.ai/chat/example");
  const [first] = discover(plugin, document);
  first.element.replaceWith(first.element.cloneNode(true));
  const [replacement] = discover(plugin, document);
  assert.notEqual(replacement.element, first.element);
  assert.equal(first.id, replacement.id);
  replacement.element.parentElement.dataset.turnKey = "second";
  assert.notEqual(discover(plugin, document)[0].id, first.id);
});

test("DeepSeek waits for an answer after reasoning and reads later markdown updates", t => {
  const { document } = withDom(t, '<div class="ds-message"><div class="ds-think-content"><div class="ds-markdown">Thinking</div></div></div>');
  const plugin = pluginForLocation("https://chat.deepseek.com/");
  assert.deepEqual(discover(plugin, document), []);
  const answer = document.createElement("div");
  answer.className = "ds-markdown";
  answer.textContent = "First.";
  document.querySelector(".ds-message").append(answer);
  const [turn] = discover(plugin, document);
  assert.equal(plugin.extractSegments(turn.element)[0].text, "First.");
  answer.textContent += " Second.";
  const [updated] = discover(plugin, document);
  assert.equal(updated.id, turn.id);
  assert.deepEqual(plugin.extractSegments(updated.element).map(s => s.text), ["First. Second."]);
});

test("Grok on X is limited to Grok routes and tracks the selected conversation", () => {
  const plugin = pluginForLocation("https://x.com/i/grok/share/example");
  assert.equal(plugin.id, "grok-x");
  assert.equal(pluginForLocation("https://www.x.com/i/grok").id, "grok-x");
  for (const path of ["/home", "/i/grok-news", "/grok/status/123"]) {
    assert.equal(plugin.matches("https://x.com" + path), false);
  }
  assert.notEqual(plugin.pageKey("https://x.com/i/grok?conversation=1"), plugin.pageKey("https://x.com/i/grok?conversation=2"));
});

test("Gemini follows a streaming app answer without reading the hidden draft or controls", t => {
  const plugin = pluginForLocation("https://gemini.google.com/app/demo");
  const { document } = withDom(t, `
    <div class="conversation-container" id="turn-1">
      <user-query><div class="query-text">Tell me more.</div></user-query>
      <model-response><response-container>
        <div class="presented-response-container" hidden><message-content>Old draft.</message-content></div>
        <div class="presented-response-container"><message-content><generated-image>Image</generated-image></message-content></div>
        <button>Stop</button>
      </response-container></model-response>
    </div>`);
  assert.equal(discover(plugin, document).length, 1);
  const body = document.querySelector(".presented-response-container:not([hidden]) message-content");
  body.innerHTML = "<p>First line.</p>";
  const [, answer] = discover(plugin, document);
  body.querySelector("p").append(" Next line.");
  assert.equal(discover(plugin, document)[1].id, answer.id);
  assert.equal(plugin.extractSegments(answer.element)[0].text, "First line. Next line.");
});

test("Gemini anchors short prompts to their visible lines and skips concealed copies", t => {
  const plugin = pluginForLocation("https://gemini.google.com/app/demo");
  const { document } = withDom(t, `
    <user-query><div class="query-text">
      <h5 class="cdk-visually-hidden">You said First question?</h5>
      <p class="query-text-line" aria-hidden="true"><span>First question?</span></p>
      <p class="query-text-line" aria-hidden="true" style="display:none">Old draft?</p>
      <p aria-hidden="true">Duplicate.</p>
    </div></user-query>`);
  const [user] = discover(plugin, document);
  const [prompt] = plugin.extractSegments(user.element);
  assert.equal(prompt.text, "First question?");
  assert.equal(prompt.sourceWords[0][0].node, document.querySelector("span").firstChild);
});

test("AI Studio excludes expanded thoughts and drafts while preserving code boundaries", t => {
  const plugin = pluginForLocation("https://aistudio.google.com/prompts/demo");
  const { document } = withDom(t, `
    <ms-prompt-box><ms-chat-turn class="user-turn"><ms-text-chunk>Draft.</ms-text-chunk></ms-chat-turn></ms-prompt-box>
    <ms-chat-turn data-turn-role="Model">
      <ms-thought-chunk><ms-text-chunk>Thinking.</ms-text-chunk></ms-thought-chunk>
      <ms-text-chunk>Example.</ms-text-chunk>
      <ms-code-chunk><pre><code>count = 1</code></pre></ms-code-chunk>
      <ms-prompt-chunk><ms-cmark-node>Done.</ms-cmark-node></ms-prompt-chunk>
    </ms-chat-turn>`);
  const found = discover(plugin, document);
  assert.equal(found.length, 1);
  const answer = found[0].element;
  assert.deepEqual(plugin.extractSegments(answer).map(s => s.text || s.type), ["Example.", "Done."]);
  assert.deepEqual(plugin.extractSegments(answer, { codeBehavior: "stop" }).map(s => s.text || s.type), ["Example.", "code-stop", "Done."]);
});

test("NotebookLM ignores notes and suggestions outside the live chat text", t => {
  const plugin = pluginForLocation("https://notebooklm.google.com/notebook/demo");
  const { document } = withDom(t, `
    <note-editor><chat-message><div class="to-user-message-card-content">Saved.</div></chat-message></note-editor>
    <chat-message><div class="to-user-message-card-content">
      <div class="to-user-message-inner-content">Current answer.</div>
      <div class="suggested-questions">Related question?</div>
    </div></chat-message>`);
  const found = discover(plugin, document);
  assert.equal(found.length, 1);
  assert.equal(plugin.extractSegments(found[0].element)[0].text, "Current answer.");
});

test("OpenEvidence excludes unrelated articles and nested reference cards", t => {
  const plugin = pluginForLocation("https://openevidence.com/ask/demo");
  const { document } = withDom(t, `
    <article>News</article>
    <div class="brandable--wrapper">
      <article>Summary.<div class="ArticleReferences_references__abc"><article>Reference.</article></div></article>
      <article>Next answer.</article>
    </div>`);
  assert.deepEqual(discover(plugin, document).map(m => plugin.extractSegments(m.element)[0].text), ["Summary.", "Next answer."]);
});

test("a recycled X card changes identity and skips hidden and quoted renderings", t => {
  const { document } = withDom(t, `
    <div role="link">
      <article data-testid="tweet">
        <a role="link" href="/news/status/123"><time>1h</time></a>
        <div style="display: none"><div data-testid="tweetText">Hidden</div></div>
        <div role="link"><div data-testid="tweetText">Quoted</div></div>
      </article>
    </div>
  `);
  const plugin = pluginForLocation("https://x.com/home");
  const card = document.querySelector("article");
  assert.deepEqual(discover(plugin, document), []);
  const body = document.createElement("div");
  body.setAttribute("data-testid", "tweetText");
  body.textContent = "Late arrival";
  card.append(body);
  const [before] = discover(plugin, document);
  assert.equal(before.id, "local-tts-x-item-id-123");
  assert.equal(plugin.extractSegments(before.element)[0].text, "Late arrival");
  card.querySelector("a").setAttribute("href", "/news/status/456");
  body.textContent = "Replacement";
  const [after] = discover(plugin, document);
  assert.notEqual(after.id, before.id);
  assert.equal(plugin.extractSegments(after.element)[0].text, "Replacement");
});

test("X uses the focal post's timestamp even after status links in its text and media", t => {
  const { document } = withDom(t, `
    <article>
      <div class="text-lead whitespace-pre-wrap" dir="auto">
        See <a href="/other/status/777">yesterday's sky</a>.
      </div>
      <a href="/park/status/888/photo/1">Image</a>
      <a aria-current="page" href="/park/status/888">10:00 AM</a>
      <div role="group"><button>Translate</button></div>
      <div role="group" id="actions"><div data-engagement-action="reply"><button>Reply</button></div></div>
    </article>`);
  const plugin = pluginForLocation("https://x.com/park/status/888");
  const [message] = discover(plugin, document);
  assert.equal(message.id, "local-tts-x-item-id-888");
  assert.equal(plugin.extractSegments(message.element)[0].text, "See yesterday's sky.");
});

test("old Reddit reads post titles and expanded bodies without neighboring comments", t => {
  const { document } = withDom(t, `
    <div class="thing link" data-fullname="t3_1">
      <div class="entry"><a class="title">Trail maps</a><p class="tagline">by Someone</p></div>
      <div class="usertext-body"><div class="md">New paths are marked.</div></div>
    </div>
    <div class="thing comment"><div class="usertext-body"><div class="md">A reply</div></div></div>
  `);
  const plugin = pluginForLocation("https://old.reddit.com/r/maps/");
  const messages = discover(plugin, document);
  assert.equal(messages.length, 1);
  assert.deepEqual(plugin.extractSegments(messages[0].element).map(s => s.text), ["Trail maps", "New paths are marked."]);
});

test("Outlook separates anonymous message bodies and excludes calendar pages", t => {
  const { document } = withDom(t, `
    <div id="ReadingPaneContainerId">
      <div role="document">First</div>
      <div role="document">Second</div>
    </div>
  `);
  const plugin = pluginForLocation("https://outlook.office.com/mail/inbox");
  const [first, second] = discover(plugin, document);
  assert.notEqual(first.id, second.id);
  assert.equal(discover(plugin, document)[0].id, first.id);
  assert.equal(pluginForLocation("https://outlook.office.com/calendar/").id, "unsupported");
});

test("YouTube navigation tracks a video change while ignoring timestamp and comment links", () => {
  const plugin = pluginForLocation("https://www.youtube.com/watch");
  const key = query => plugin.pageKey("https://www.youtube.com/watch?" + query);
  assert.equal(key("v=first"), key("v=first&t=22s&lc=other"));
  assert.notEqual(key("v=first"), key("v=second"));
});

test("Perplexity waits for visible final text and skips citation badges", t => {
  const plugin = pluginForLocation("https://www.perplexity.ai/search/example");
  const { document } = withDom(t, `
    <div data-workflow-final-text>
      <span>Finished</span><div class="prose" hidden>Old answer</div>
      <div data-workflow-text-footer>3 sources</div>
    </div>`);
  assert.deepEqual(discover(plugin, document), []);
  const answer = document.createElement("div");
  answer.dataset.renderer = "lm";
  answer.innerHTML = 'First result<span data-pplx-citation>Published research +2</span>.';
  document.querySelector("[data-workflow-final-text]").append(answer);
  const [turn] = discover(plugin, document);
  assert.equal(plugin.extractSegments(turn.element)[0].text, "First result.");
});
