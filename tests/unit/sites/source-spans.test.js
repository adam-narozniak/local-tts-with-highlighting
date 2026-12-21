const assert = require('node:assert/strict');
const test = require('node:test');
const { withDom, withGlobals } = require('../../helpers/env');
const core = require('../../../extension/core/reader-core');
const extraction = require('../../../extension/site-plugins/dom-extraction');
const plugin = require('../../../extension/site-plugins/chatgpt');
globalThis.LocalTtsReaderCore = core;
globalThis.LocalTtsSitePlugins = { constants: require('../../../extension/site-plugins/constants'), domExtraction: extraction, unsupportedPlugin: { hooks: extraction.defaultHooks } };

function setup(t, html) {
  const { document } = withDom(t, '<html><body><article id="message">' + html + '</article></body></html>');
  return { id: 'm', element: document.querySelector('article'), pluginId: 'chatgpt' };
}
async function planned(message, maxChunkWords = 80) {
  const { default: Queue } = await import('../../../extension/reader-queue.mjs');
  return Queue.fromMessages([message], { codeBehavior: 'include', maxChunkWords, extractSegments: m => plugin.extractSegments(m.element, { codeBehavior: 'include' }) });
}
async function highlighter(message, queue) {
  const { default: Highlighter } = await import('../../../extension/message-highlighter.mjs');
  const state = { options: {}, queuePlan: queue, queue: queue.items, currentMessage: null, activeWordIndex: -1, activeSentenceIndex: -1 };
  return { state, highlighter: new Highlighter({ state, pluginForMessage: () => plugin, activePlugin: () => plugin, extractMessageSegments: m => plugin.extractSegments(m.element, {codeBehavior:'include'}) }) };
}

test('extraction retains exact repeated-word and cross-inline source ranges through chunks', async t => {
  const message = setup(t, '<p>repeat <strong>repeat</strong> auto<em>save</em>. Don<span>’</span>t stop.</p>');
  const original = message.element.innerHTML;
  const queue = await planned(message, 2);
  assert.equal(queue.items.map(item => item.text).join(' '), 'repeat repeat autosave. Don’t stop.');
  const spans = queue.items[0].messageSourceWords;
  assert.notEqual(spans[0][0].node, spans[1][0].node);
  assert.deepEqual(spans[2].map(span => span.text), ['auto', 'save']);
  assert.deepEqual(spans[3].map(span => span.text), ['Don', '’', 't']);
  const { state, highlighter: h } = await highlighter(message, queue);
  h.prepareMessageHighlight(queue.items[0]);
  state.currentMessage = message;
  h.setActiveWord(message, 2);
  assert.deepEqual(message.wordSpans[2].map(span => span.textContent), ['auto', 'save']);
  assert.equal(message.wordSpans[2].every(span => span.classList.contains('is-current')), true);
  h.clearActiveHighlight();
  assert.equal(message.element.innerHTML, original);
  assert.equal(spans[0][0].node.parentNode.tagName, 'P');
  h.prepareMessageHighlight(queue.items[1]);
  state.currentMessage = message;
  assert.deepEqual(message.wordSpans[3].map(span => span.textContent), ['Don', '’', 't']);
  h.clearActiveHighlight();
});

test('table generated labels stay unmapped and repeated cells retain distinct sources', async t => {
  const message = setup(t, '<table><tr><th>Name</th><th>Value</th></tr><tr><td>same</td><td>same</td></tr></table>');
  const queue = await planned(message);
  const spans = queue.items[0].messageSourceWords;
  assert.deepEqual(spans.map(word => word.map(s => s.text).join('')), ['Name', 'Value', 'same', 'same']);
  assert.notEqual(spans[2][0].node, spans[3][0].node);
  assert.equal(queue.items[0].messageWordIndexes[0], -1);
  const { state, highlighter: h } = await highlighter(message, queue);
  h.prepareMessageHighlight(queue.items[0]); state.currentMessage = message;
  h.setActiveWord(message, 3);
  assert.equal(message.wordSpans[2].classList.contains('is-current'), false);
  assert.equal(message.wordSpans[3].classList.contains('is-current'), true);
  h.clearActiveHighlight();
});

test('one word joins touching visual fragments and restores caps after reflow', async t => {
  const message = setup(t, '<p>Don<span>’</span><strong>t</strong> stop.</p>');
  const original = message.element.innerHTML;
  const queue = await planned(message);
  let resize;
  let disconnected = false;
  withGlobals(t, {
    ResizeObserver: class {
      constructor(callback) { resize = callback; }
      observe(element) { assert.equal(element, message.element); }
      disconnect() { disconnected = true; }
    }
  });
  const { state, highlighter: h } = await highlighter(message, queue);
  h.prepareMessageHighlight(queue.items[0]); state.currentMessage = message;
  const spans = message.wordSpans[0];
  const rect = (left, right, top = 0) => ({ left, right, top, bottom: top + 24, width: right - left });
  let positions = [rect(0, 30), rect(30, 35), rect(35, 45)];
  spans.forEach((span, index) => { span.getClientRects = () => [positions[index]]; });
  h.setActiveWord(message, 0);
  const joins = () => spans.map(span => [
    span.classList.contains('local-tts-join-left'), span.classList.contains('local-tts-join-right')
  ]);
  assert.deepEqual(joins(), [[false, true], [true, true], [true, false]]);
  // Resizing can move the last piece to another line.
  positions[2] = rect(0, 10, 30);
  resize();
  assert.deepEqual(joins(), [[false, true], [true, false], [false, false]]);
  // Visual order can be reversed without changing the logical word order.
  positions = [rect(15, 45), rect(10, 15), rect(0, 10)];
  resize();
  assert.deepEqual(joins(), [[true, false], [true, true], [false, true]]);
  positions[1] = rect(50, 55);
  resize();
  assert.deepEqual(joins(), [[false, false], [false, false], [false, false]]);
  h.clearActiveHighlight();
  assert.equal(disconnected, true);
  assert.equal(message.element.innerHTML, original);
});

test('code label removal keeps original offsets and repeated lines', async t => {
  const message = setup(t, '<pre><code>Python\nprint("hello")\nprint("hello")</code></pre>');
  const queue = await planned(message);
  const spans = queue.items[0].messageSourceWords;
  assert.equal(spans[0][0].startOffset, 7);
  assert.deepEqual(spans.map(word => word.map(s => s.text).join('')), ['print', 'hello', 'print', 'hello']);
});

test('DOM-only replacement refreshes source nodes without changing queued speech', async t => {
  const message = setup(t, '<p>repeat repeat</p>');
  const queue = await planned(message);
  const oldNode = queue.items[0].messageSourceWords[0][0].node;
  message.element.innerHTML = '<p>repeat <em>repeat</em></p>';
  const { state, highlighter: h } = await highlighter(message, queue);
  h.prepareMessageHighlight(queue.items[0]); state.currentMessage = message;
  assert.equal(message.wordSpans[1].parentElement.tagName, 'EM');
  assert.equal(message.element.contains(oldNode), false);
  assert.equal(queue.items[0].text, 'repeat repeat');
  h.clearActiveHighlight();
});

test('a cloned playing row keeps one current word and clean seek targets', async t => {
  const message = setup(t, '<p>repeat <em>repeat</em> again.</p>');
  const original = message.element.innerHTML;
  const queue = await planned(message);
  const { state, highlighter: h } = await highlighter(message, queue);
  const item = queue.items[0];
  h.prepareMessageHighlight(item);
  state.currentMessage = message;
  h.setActiveWord(message, 1);
  const clone = message.element.cloneNode(true);
  message.element.replaceWith(clone);
  message.element = clone;
  h.refreshDetachedHighlight(item);
  const active = clone.querySelector('.local-tts-word.is-current');
  assert.equal(active.parentElement.tagName, 'EM');
  assert.equal(clone.querySelectorAll('.local-tts-word').length, 3);
  assert.equal(clone.querySelectorAll('.local-tts-word.is-current').length, 1);
  assert.equal(queue.itemForMessageWord(message, Number(active.dataset.localTtsWordIndex)).localWordIndex, 1);
  h.refreshDetachedHighlight(item);
  assert.equal(message.wordSpans[1], active);
  h.clearActiveHighlight();
  assert.equal(clone.innerHTML, original);
  assert.equal(clone.style.length, 0);
});

test('clearing highlights restores prior colors and keeps page style edits', async t => {
  const message = setup(t, '<p>Read this.</p>');
  const queue = await planned(message);
  const { state, highlighter: h } = await highlighter(message, queue);
  const { style } = message.element;
  style.setProperty('--local-tts-word-bg', 'blue');
  h.prepareMessageHighlight(queue.items[0]);
  state.currentMessage = message;
  assert.notEqual(style.getPropertyValue('--local-tts-word-bg'), 'blue');
  style.setProperty('--local-tts-word-ink', 'green');
  style.setProperty('padding', '6px');
  h.clearActiveHighlight();
  assert.equal(style.getPropertyValue('--local-tts-word-bg'), 'blue');
  assert.equal(style.getPropertyValue('--local-tts-word-ink'), 'green');
  assert.equal(style.getPropertyValue('padding'), '6px');
  assert.equal(style.length, 3);
  assert.equal(document.documentElement.style.length, 0);
});

test('follow jumps to a distant opening word and scrolls smoothly for nearby words', async t => {
  const message = setup(t, '<p>Start here.</p>');
  const queue = await planned(message);
  const { state, highlighter: h } = await highlighter(message, queue);
  h.prepareMessageHighlight(queue.items[0]);
  state.currentMessage = message;
  state.autoFollow = true;
  const calls = [];
  message.wordSpans.forEach((span, index) => {
    const top = index ? 100 : -2200;
    span.getBoundingClientRect = () => ({ top, bottom: top + 18 });
    span.scrollIntoView = ({ block, behavior }) => calls.push([block, behavior]);
  });
  h.setActiveWord(message, 0);
  h.setActiveWord(message, 1);
  state.autoFollow = false;
  h.setActiveWord(message, 0);
  assert.deepEqual(calls, [['center', 'instant'], ['nearest', 'smooth']]);
  h.clearActiveHighlight();
});

test('a selection keeps its exact seek targets across chunks and never falls back to another occurrence', async t => {
  const { extractSelectionSegments } = require('../../../extension/site-plugins/selection');
  const { default: Queue } = await import('../../../extension/reader-queue.mjs');
  const message = setup(t, '<p>repeat repeat repeat repeat</p>');
  const text = message.element.firstChild.firstChild;
  message.selectionSegments = extractSelectionSegments({
    startContainer: text, startOffset: 7, endContainer: text, endOffset: 20
  });
  const queue = Queue.fromMessages([message], { maxChunkWords: 1, extractSegments: m => m.selectionSegments });
  assert.equal(queue.items.length, 2);
  assert.ok(queue.items.every(item => item.message === message));
  const { state, highlighter: h } = await highlighter(message, queue);
  h.prepareMessageHighlight(queue.items[0]);
  state.currentMessage = message;
  const [first, second] = message.wordSpans;
  assert.equal(first.previousSibling.textContent, 'repeat ');
  assert.equal(second.nextSibling.textContent, ' repeat');
  h.prepareMessageHighlight(queue.items[1]);
  assert.equal(message.wordSpans[1], second);
  h.setActiveWord(message, 1);
  assert.equal(second.classList.contains('is-current'), true);
  h.clearActiveHighlight();
  assert.equal(message.element.firstChild.firstChild, text);

  text.replaceWith(text.cloneNode());
  h.prepareMessageHighlight(queue.items[0]);
  assert.equal(message.element.querySelectorAll('.local-tts-word').length, 0);
});

test('removing highlights preserves edits and insertions made by the host page', async t => {
  const message = setup(t, '<p>use port 5173</p>');
  const queue = await planned(message);
  const { state, highlighter: h } = await highlighter(message, queue);
  h.prepareMessageHighlight(queue.items[0]); state.currentMessage = message;
  message.wordSpans[2].textContent = '8000';
  const extra = document.createElement('em'); extra.textContent = 'new ';
  message.wordSpans[1].before(extra);
  h.clearActiveHighlight();
  assert.equal(message.element.textContent, 'use new port 8000');
  assert.equal(message.element.querySelectorAll('.local-tts-word').length, 0);
});

test('fallback text-walker wrapping groups split apostrophe suffixes as one logical word', async t => {
  const cases = [
    ['<span>Mac</span><span>’s</span> ready.', ['Mac', '’s']],
    ['<span>Mac</span><span>’</span><span>s</span> ready.', ['Mac', '’', 's']]
  ];
  for (const [html, expectedParts] of cases) {
    const message = setup(t, html);
    Object.assign(message, { wordSpans: [], sentenceWordRanges: [], unwrap: [] });
    const { state, highlighter: h } = await highlighter(message, { items: [] });
    state.currentMessage = message;
    const stats = h.wrapMessageWords(message, 'Mac’s ready.');
    assert.equal(stats.missingTargetWordCount, 0);
    assert.equal(Array.isArray(message.wordSpans[0]), true);
    assert.deepEqual(message.wordSpans[0].map(span => span.textContent), expectedParts);
    h.setActiveWord(message, 0);
    assert.equal(message.wordSpans[0].every(span => span.classList.contains('is-current')), true);
    assert.equal(message.wordSpans[1].classList.contains('is-current'), false);
  }
});

test('every wrapped word across em-dashes, inline splits, repeated words, and tables round-trips cleanly to its seek target', async t => {
  const html = [
    '<p>He said—was it <strong>auto</strong><em>save</em>? It was <b>WAV</b> audio.</p>',
    '<table><thead><tr><th>Name</th><th>Status</th></tr></thead><tbody><tr><td>was</td><td>was</td></tr></tbody></table>',
    '<p>Don<span>’</span>t miss it.</p>'
  ].join('');
  const message = setup(t, html);
  const queue = await planned(message, 4);
  const { state, highlighter: h } = await highlighter(message, queue);
  h.prepareMessageHighlight(queue.items[0]);
  state.currentMessage = message;

  const grouped = new Map();
  for (const span of message.element.querySelectorAll('.local-tts-word[data-local-tts-word-index]')) {
    const idx = Number(span.dataset.localTtsWordIndex);
    grouped.set(idx, (grouped.get(idx) || '') + span.textContent);
  }
  const words = [...grouped.entries()].sort((a, b) => a[0] - b[0]).map(([, text]) => text);
  assert.deepEqual(words, ['He', 'said', 'was', 'it', 'autosave', 'It', 'was', 'WAV', 'audio', 'Name', 'Status', 'was', 'was', 'Don’t', 'miss', 'it']);

  // Every wrapped word index maps to a unique (chunk, localWord) and highlights only its own span(s).
  const seenTargets = new Set();
  for (let wordIndex = 0; wordIndex < words.length; wordIndex++) {
    const target = queue.itemForMessageWord(message, wordIndex);
    assert.ok(target, `word ${wordIndex} (${words[wordIndex]}) must be seekable`);
    assert.equal(queue.messageWordIndexForLocalWord(target.item, target.localWordIndex), wordIndex);
    const key = `${target.queueIndex}:${target.localWordIndex}`;
    assert.equal(seenTargets.has(key), false, `duplicate seek target ${key} for word ${wordIndex}`);
    seenTargets.add(key);

    h.setActiveWord(message, wordIndex);
    const activeSpans = [...message.element.querySelectorAll('.local-tts-word.is-current')];
    assert.ok(activeSpans.length >= 1, `word ${wordIndex} must activate a DOM span`);
    assert.equal(activeSpans.map(s => s.textContent).join(''), words[wordIndex]);
    assert.ok(activeSpans.every(s => Number(s.dataset.localTtsWordIndex) === wordIndex));
  }
  h.clearActiveHighlight();
});
