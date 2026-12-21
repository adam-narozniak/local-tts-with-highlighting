# Reader Architecture

The product is a Chrome extension. The browser owns speech generation, playback,
model storage and website integration.

## Runtime boundaries

- `extension/background.js` owns Chrome messages, saved preferences and creation
  of the shared offscreen document.
- `extension/offscreen.mjs` owns model downloads, worker lifetime and serialized
  inference requests. `browser-model-store.mjs` verifies the pinned data files.
- `extension/kokoro-worker.mjs` runs Kokoro through packaged ONNX Runtime. Model
  graph adjustments, pronunciation alignment and WAV encoding live beside it.
- `extension/content.mjs` coordinates website reading; `reader.mjs` owns the
  extension-hosted Paste Reader. They use the same local voice engine.
- `extension/options.js` owns settings and model setup. Audio players and reader
  controls stay separate from website extraction and speech generation.

## Reader decisions

`extension/core/` owns the pure reading and speech-preparation modules used by
website playback, Paste Reader, the speech worker and Node tests. Tokenization,
segmentation, text interpretation, highlight mapping and timing stay separate
from DOM controllers and engine lifecycle. `core/reader-core.js` exposes the
browser compatibility aggregate as `LocalTtsReaderCore`.

`core/speech-preparation.js` owns spoken expansions of filenames and symbols and
is bundled into the speech worker. `extension/config.js` is the single owner of
user-option defaults and normalization; there is no second core options module.
Website-specific extraction lives under `extension/site-plugins/`.

For example, change how a filename is pronounced in
[`speech-preparation.js`](../extension/core/speech-preparation.js) and add a
[speech test](../tests/unit/core/speech-preparation.test.js). To skip a site’s
navigation links, adjust its [plugin](#website-plugins) and [fixture](#fixtures).

## Manual website reading

**Read this page** and **Read selection** share one on-demand entry point.
The background worker targets the clicked frame, checks the URL and captures
a request in Chrome's isolated world. A selection includes its cloned Range.
Only a load flag comes back to the worker. Chrome's document ID pins CSS and
script injection to that document. Concurrent cold starts share one injection
and the newest request wins. The content script checks the URL again.

Both commands start one fixed queue. They never enter plugin discovery or
follow a live message tail. A new read cancels the previous queue, setup and
highlights. If a tab also contains a reader in another frame, the worker
relays a session ID and start time to existing readers in that tab so they
can stop. A page change cancels manual playback, including while options
or speech are loading. Page reading keeps going when a documentation site
updates the fragment to a heading within the captured passage.

### Choosing and reading a page

`choosePageRegion` in `extension/page-region.mjs` combines two decisions made
only on request. A decline or an empty result suggests **Read selection**.

1. **Is there a single passage?** `classifyPage` first asks
   `site-plugins/page-rules.mjs` for a decision based on both the route and
   the current markup. A known layout can also supply a root and exclusions.
   For example, GitHub can present a README below a directory listing. A
   directory without a README warrants a decline. Unrecognized layouts go
   through `page-classifier.mjs`. Its bundled trees use structural counts
   such as the fraction of linked headings. The manual threshold favors
   reading a borderline page. Short posts, repeated previews and long
   manuals have explicit checks. This step neither requests layout nor
   saves text or scores. See [the evaluation](../evals/README.md#page-classification).
2. **Which text belongs to it?** `extractPageRegion` measures visible HTML
   in document order, including below the fold. It skips controls, drafts,
   hidden copies, navigation and promotions. A site root limits that pass.
   For general articles, `page-readability.mjs` builds an inert copy of
   admitted nodes and pairs them with their originals. Mozilla Readability
   returns a subtree. Membership determines which original nodes to keep,
   even when two paragraphs contain the same words. The copy omits live
   URLs and event handlers. Rebuilding the page from serialized HTML would
   lose identity, so an unsuccessful parse falls back to structural selection.

Structural selection compares disjoint main regions and stories by prose,
paragraph groups, headings and links. It handles short posts directly,
keeps examples in manuals and paragraphs in layout tables together, and
avoids copying book-sized DOMs. The thresholds for using a copy limit the
work of parsing. They never truncate the selected text.

The result is an original root and a set of included nodes. For example, an
article and the heading just before it can share a parent with a sidebar.
Only the chosen nodes enter `site-plugins/dom-extraction.js`. It keeps the
original offsets and applies the same code and table preferences as website
messages. Code stops are emitted in one pass through the prose.

`extension/page-reading.mjs` watches the captured source paths only for
the lifetime of a manual read. Replacing, editing or hiding the source stops
playback, including when a class on a visible parent hides the article.
The manual reader shares stylesheet change detection with automatic
discovery. It checks the start of the affected passage immediately and
groups deeper checks to limit work during scrolling.
Unrelated mutations and later additions do not extend the queue.
`extension/page-highlights.mjs` paints CSS Highlights for the current
sentence and word without wrapping a book in spans. Clicks use the caret
and original word bounds. Progress uses cached sentence start estimates.
Use [page fixtures](../tests/fixtures/pages/) to test which nodes the reader
selects before testing how it highlights them.

### Reading a selection

`extension/site-plugins/selection.js` clips text to the exact endpoints of
a single DOM range. It groups text by block and retains the original text
nodes and character offsets, even for a word split across inline elements.
Once selection highlights are installed, the watcher follows the temporary
word spans until playback stops and the original nodes are restored.
The result uses the same `sourceWords` and speech segments as a website
message. A selection inside an article or a ChatGPT reply never expands
to the surrounding content.

## Website Plugins

Adding a supported website should mostly mean adding one plugin and fixtures, not editing the shared playback flow.

The manifest runs `automatic-play.js` after the shared `content.js` reader.
Both context menu commands load only the shared reader, so an early read
can continue when Chrome starts automatic discovery at document idle. Before
looking for content, `site-rules.mjs` checks the mode and the current hostname's
two list entries in local storage. A failed lookup leaves automatic reading
off. Each exact hostname has its own entry per list so two settings views can
edit different sites independently. The current mode controls eligibility
for the entire host, including both X posts and Grok conversations on X.

Adding a built-in integration leaves saved lists unchanged. The empty
blacklist allows new integrations. A whitelist allows only listed hosts.
The side panel and the content script use the same decision. Generic reading
is available only on demand. Any future automatic detection on the wider web requires explicit opt-in for existing
installations and a whitelist of built-in integrations for new installations.

An allowed host still needs a matching plugin and route. Disabling a host
disconnects discovery and cancels site playback and scheduled preparation.
Manual reads can run independently. Plugins receive eligible pages after
the shared site check.

Plugin files live here:

- `extension/site-plugins/chatgpt.js`
- `extension/site-plugins/github.js`
- `extension/site-plugins/chats.js`, `google-chats.js` and `items.js` for the
  remaining site definitions. `per-item.js` turns these into reader plugins.
- `extension/site-plugins/dom-extraction.js` for shared readable-DOM extraction.
- `extension/site-plugins/table-narration.js` for shared HTML table narration.
- `extension/site-plugins.js` for the registry only.

For a new per-item site, declare exact HTTPS hosts and any route constraint.
Match the manifest to these hosts, including entry pages that navigate to a
supported route without reloading. The release test checks both builds.
The Grok route on X takes priority over the general X post adapter.

`messageSelector` identifies candidates. `role` distinguishes chat turns.
`content` chooses one or more original DOM elements in reading order.
`identity` should use a durable site ID or permalink, never a feed position.
List identity and content attributes that the mutation observer must watch.

An adapter can use `prepareIdentities` when several rows share a status.
X first requires the same status ID and keeps surviving rows unless the
account changed. For replacement rows, it matches accounts before using
timeline position to resolve duplicates or missing profile links. Each
prior identity can be used once.

`MessageToolbarController` mounts Play on the item and measures the first
readable line in the same bodies used for speech. It batches measurements
per animation frame and reserves space on the first text block only when
the margin is too narrow. An adapter can return a viewport rectangle from
`toolbarBelow` to center Play under an element without changing text padding.
X uses the author's photo when it has its own column in the feed. On an
opened post it skips the loading preview, then aligns Play with the first
line. A data attribute keeps the control relative to a static item even
when the page rewrites that item's classes.
Adapters can also identify obstacles with `toolbarObstacles`, bound Play to
a padded card with `toolbarWithinCard`, or project it into a shadow slot
with `toolbarSlot`.

Shared extraction supports several overrides.

- `normalizeText` for site-specific cleanup.
- `narrateTable` for table semantics.
- `skipSelector` for controls, reactions, hidden widgets, or other non-readable content.
- `sourceSkipSelector` and `highlightBoundarySelector` for citations, sources, links, code, or other highlight boundaries.
- `includeRole` when the site has roles or message categories.

Plugins should return separate speech and highlight data when speech narration diverges from visible text. Tables are the common example: speech can say `Row 1. Status: Passing.`, while highlight text maps only to visible words such as `Passing`.

## Fixtures

Per-item fixtures live under `tests/fixtures/sites/`. Add the URL and expected
messages to `tests/helpers/site-fixtures.js`. The lifecycle tests compare the
Play anchor with each item's first spoken word. Use sanitized markup and
keep fixtures independent of accounts and network access.

ChatGPT and GitHub fixtures live under `tests/fixtures/extension/` as paired files.

- `<name>.html` is saved representative website markup.
- `<name>.expected.json` records expected plugin id, message labels, roles, and extracted segments.

Run fixture tests with:

```bash
npm test
```

Fixtures should cover normal text, headings, code behavior, tables, source/citation skipping, and any site-specific override hook added by a plugin.

## Extension source snapshots and edits

DOM extraction returns `sourceWords`, one list of `{node, startOffset, endOffset, text}` spans per highlight word. A word can span inline elements. Generated table narration has no source word (`speechWordOffsets: -1`). The queue keeps these spans with the message; highlighting validates them before use and refreshes them after DOM replacement. Custom extractors without spans retain the word-matching fallback.

Playback checks pending message content before synthesis, after synthesis, and after preparing the audio player. For example, changing a pending sentence from `Use port 5173.` to `Use port 8000.` replaces its queue item and uses the cache entry for the new text. Identical speech in replacement DOM keeps the audio item and refreshes source spans.

A chunk already playing finishes its snapshot. At the next boundary, reconciliation verifies the consumed speech (including generated table labels and passed code stops) before replacing the remaining message. Edits or insertions inside that consumed prefix stop playback with a restart message. Pending deletions advance to the next message. AI chats also wait briefly for the latest assistant to append text. A new page or a replaced item stops the old queue. A temporary chat ID can reconnect to a remounted turn when its role, position and spoken prefix still match.

Extraction tracks which nodes supplied each word. The queue checks whether
the text already read still matches the beginning of the updated message.

Message discovery retains stable message objects and increments `sourceRevision` when host content changes. Mutation records invalidate the affected message's cached segments; additions/removals of message roots still trigger discovery. Before returning cached extraction, discovery drains queued mutation records and checks that source nodes remain valid. Extraction options are part of the cache key, and each message retains only one options snapshot. Observation includes the document element; stylesheet DOM changes, stylesheet loads, and viewport changes invalidate style-dependent extraction. Roots excluded by discovery lose their snapshots so they can be rediscovered when content returns.

Highlight insertion/removal and toolbar creation/movement run in a synchronous extension-owned mutation scope. Host removals of toolbars trigger targeted repair. It processes earlier host records before editing and discards only records produced inside that scope. Toolbar updates and highlight-class changes are also ignored. Host edits inside highlighted text still invalidate the message. Live-tail polling flushes pending changes instead of rediscovering every message.

See the [discovery tests](../tests/unit/sites/message-discovery.test.js) for
examples of mutations that invalidate cached text.
