const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { withDom } = require("../../helpers/env");

require("../../../extension/core/reader-core");
const sitePlugins = require("../../../extension/site-plugins");

const FIXTURE_DIR = path.join(__dirname, "..", "..", "fixtures", "extension");

test("extension site plugins match saved extraction fixtures", async t => {
  const entries = await fs.readdir(FIXTURE_DIR);
  const expectedFiles = entries.filter(name => name.endsWith(".expected.json")).sort();
  assert.ok(expectedFiles.length, "expected at least one fixture");

  for (const expectedFile of expectedFiles) {
    await t.test(expectedFile.replace(/\.expected\.json$/, ""), async subtest => {
      const baseName = expectedFile.replace(/\.expected\.json$/, "");
      const [html, expected] = await Promise.all([
        fs.readFile(path.join(FIXTURE_DIR, `${baseName}.html`), "utf8"),
        readJson(path.join(FIXTURE_DIR, expectedFile))
      ]);
      const { document } = withDom(subtest, html);

      const plugin = sitePlugins.pluginForLocation(expected.url);
      assert.equal(plugin.id, expected.pluginId);

      const messages = plugin.messageElements(document)
        .map((element, index) => plugin.messageFromElement(element, index))
        .filter(Boolean);

      assert.deepEqual(messages.map(message => ({
        role: message.role,
        label: message.label,
        segments: simplifySegments(plugin.extractSegments(message.element, {
          codeBehavior: expected.codeBehavior,
          options: expected.options || {}
        }))
      })), expected.messages);
    });
  }
});

test("row numbers and repeated column names are independent and preserve cell highlights", t => {
  const { document } = withDom(t, `
    <div class="markdown-body">
      <table>
        <thead><tr><th>Status</th><th>Owner</th></tr></thead>
        <tbody>
          <tr><td>In <em>progress</em></td><td>Ada</td></tr>
          <tr><td>Done</td><td></td></tr>
        </tbody>
      </table>
    </div>
  `);
  const plugin = sitePlugins.pluginForLocation("https://github.com/example/project/issues/1");
  const root = document.querySelector(".markdown-body");
  const narrate = options => plugin.extractSegments(root, { options: { announceTableSize: true, ...options } })[0];
  const plain = narrate({});
  const numbered = narrate({ announceTableRowNumbers: true });
  const repeated = narrate({ repeatTableColumnNames: true });
  const both = narrate({ announceTableRowNumbers: true, repeatTableColumnNames: true });

  const intro = "Table with 2 columns and 2 rows.\nColumns: Status, Owner.";
  assert.equal(plain.text, intro + "\nIn progress. Ada.\nDone. blank.");
  assert.equal(numbered.text, intro + "\nRow 1. In progress. Ada.\nRow 2. Done. blank.");
  assert.equal(repeated.text, intro + "\nStatus: In progress. Owner: Ada.\nStatus: Done. Owner: blank.");
  assert.equal(both.text, intro + "\nRow 1. Status: In progress. Owner: Ada.\nRow 2. Status: Done. Owner: blank.");
  for (const segment of [plain, numbered, repeated, both]) {
    assert.equal(segment.highlightText, "Status Owner In progress Ada Done");
    assert.deepEqual(segment.sourceWords, plain.sourceWords);
  }
  assert.deepEqual(plain.speechWordOffsets, [-1, -1, -1, -1, -1, -1, -1, -1, 0, 1, 2, 3, 4, 5, -1]);
  assert.deepEqual(numbered.speechWordOffsets, [-1, -1, -1, -1, -1, -1, -1, -1, 0, 1, -1, -1, 2, 3, 4, -1, -1, 5, -1]);
});

test("GitHub comment body replacements retain permalink or surviving-container identity", t => {
  const github = require("../../../extension/site-plugins/github");
  for (const id of ["issuecomment-123", ""]) {
    const { document } = withDom(t, `<div class="js-comment-container" id="${id}"><div class="markdown-body">Same text.</div></div>`);
    const original = document.querySelector(".markdown-body");
    const before = github.messageFromElement(original, 0);
    const replacement = document.createElement("div");
    replacement.className = "markdown-body";
    replacement.textContent = "Same text.";
    original.replaceWith(replacement);
    const after = github.messageFromElement(replacement, 0);
    assert.equal(after.id, before.id);
    assert.notEqual(after.element, before.element);
  }
});

test("ChatGPT selection message IDs provide stable identity and render-failure banners are excluded", t => {
  const chatgpt = require("../../../extension/site-plugins/chatgpt");
  const { document } = withDom(t, `<html><body>
    <div data-chatgpt-search-unit-key="fallback-turn-0:2:assistant">
      <h4 data-conversation-role="assistant">ChatGPT said:</h4>
      <div data-chatgpt-selection-message-id="a1"><div data-dil-render-failed role="status">This response couldn’t load</div></div>
    </div>
  </body></html>`);
  const [element] = chatgpt.messageElements(document);
  const message = chatgpt.messageFromElement(element, 0);
  assert.equal(message.id, "local-tts-chatgpt-assistant-a1");
  assert.deepEqual(chatgpt.extractSegments(message.element, { codeBehavior: "include" }), []);
});

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

function simplifySegments(segments) {
  return segments.map(segment => {
    if (segment.type === "code-stop") {
      return { type: "code-stop" };
    }
    const simplified = {
      type: segment.type,
      text: segment.text
    };
    if (segment.highlightText) {
      simplified.highlightText = segment.highlightText;
    }
    if (Array.isArray(segment.speechWordOffsets)) {
      simplified.speechWordOffsets = segment.speechWordOffsets;
    }
    if (segment.pauseAfterMs) {
      simplified.pauseAfterMs = segment.pauseAfterMs;
    }
    if (segment.chunkPauseAfterMs) {
      simplified.chunkPauseAfterMs = segment.chunkPauseAfterMs;
    }
    if (segment.skipHighlight) {
      simplified.skipHighlight = true;
    }
    return simplified;
  });
}
