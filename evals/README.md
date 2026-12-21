# Extension evaluations

These developer tools exercise the Chrome extension. Python is optional for
independent speech-recognition comparisons and retraining the page classifier.
Installation, synthesis and WAV export run without Python. See
[voice quality](../docs/browser-kokoro.md#voice-quality) for the audio
corrections and their regression tests.

## Page classification

Run `npm run eval:pages` offline to score the generic decision on the saved
[numeric features](fixtures/page-classification.csv). **Accepted** counts
readable pages that proceed to extraction. **Declined** counts listings
where suggesting **Read selection** was the right outcome. Compare the
trees at zero with the manual policy, which uses a threshold of −1 and
structural checks. On 429 test pages this policy accepts 335 of 346 readable
pages and declines 63 of 83 listings. The other 11 readable pages are missed
and 20 listings pass the gate. Site rules, CSS visibility, passage boundaries,
code preferences and playback are outside this measurement.

The sample contains 3,281 public pages from 1,446 registrable domains.
The CSV stores anonymous domain groups, split, label source, target and
integer counts from `pageFeatures` on parsed HTML without running site
scripts. Shares are in thousandths. Each domain belongs to one split.

| Split | Domains | Readable | Listing or collection |
| --- | ---: | ---: | ---: |
| Train | 1,043 | 2,066 | 457 |
| Validation | 134 | 265 | 64 |
| Test | 269 | 346 | 83 |

- 1,059 records are derived from [WCXB](https://github.com/Murrough-Foley/web-content-extraction-benchmark/tree/c039d5ee9f5a3a984a0e167e63aacd04e76e78a9),
  © 2026 Murrough Foley, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  We mapped article and documentation to read, listing and collection to
  decline. We excluded incomplete or flagged records, conflicting labels
  and development records on WCXB test domains.
- 2,222 are weak labels from public feeds listed in
  [Engineering Blogs](https://github.com/kilimchoi/engineering-blogs) and
  [Plenary](https://github.com/plenaryapp/awesome-rss-feeds). Item pages
  required a matching path and normalized title or heading. Index pages
  had to link to at least three distinct feed item paths. These proxies can
  mislabel pages. Static HTML also differs from the DOM after scripts run.
- We removed duplicate captures and pages with fewer than 60 counted
  characters. Domain grouping includes private suffixes. WCXB test domains
  stayed in test. For other domains, the first ten hex digits of the
  domain's SHA-256 modulo 10 assign bucket 1 to validation and bucket 0
  of the added feed domains to test. No raw HTML, URLs, page text or user
  browsing data are needed to retrain.

To regenerate the bundled trees, run
`uv run --no-project --python 3.12 scripts/train-page-classifier.py` and
`npm run eval:pages`. The script fits 45 class-balanced trees of depth at
most three on the train rows. Its pinned Python dependencies are for
developers. The extension ships the tree data as JavaScript and performs no
training or additional download. If feature definitions change, regenerate
the counts before fitting. Reserve new domains for independent evaluation
after tuning on observed errors.

For passage changes, run `node --test tests/unit/sites/page-*.test.js` and
check complete pages in Chrome. Score missing and unwanted words against
the same original DOM, including text below the viewport. Count a declined
article as entirely missed. Check source spans, click targets and seeking
separately. A correct decision to read cannot establish extraction quality.

## Highlight timelines

**Save highlight timeline** exports the events from the actual reader session. Enable **Developer mode** in the extension settings before pressing Play. The button in Open Paste Reader saves the current, stopped or just-finished session as JSON. A click-to-seek during playback starts another traversal within the same recording. A new playback after Stop or Finished starts a fresh recording. Closing the tab releases it.

The default export contains the source digest, prepared-text character ranges, sentence and word indexes, settings, WAV digests, generated and mapped timings, and committed changes. Select **Include words in timeline** to include the exact displayed words from that session. Word indexes start at zero. Character offsets use UTF-16 in the prepared document. Each word event carries the previous, requested and actually active word, active-word count, sentence, cause, traversal, recording ID, sequence number and both clocks.

## What gets measured

| Question | Independent input | Measurement |
| --- | --- | --- |
| Did text preparation retain the right words? | The source transcription and rendered excerpts in the fixture. | Compare the actual word text, order, sentence and character ranges. The fixture contains 412 display words across 38 sentences. A compound or page range can have several spoken components under one highlight. |
| Did synthesis supply the right timings? | Source word order and the generated audio duration. | Check the model’s generated labels and intervals before mapping. Check the mapped word indexes, coverage and timing bounds. Report generation, alignment and mapping costs and estimated chunks. |
| Which word did the reader actually activate, when, and for how long? | Synchronous events at the DOM write, with the real audio element’s current time. The automated replay independently observes the complete class-write order. | Reconstruct every half-open interval from one commit until the next. Count backward steps, A–B–A returns, forward skips, multiple active words, wrong sentences and zero playing dwell. Compare exact overlap and onset error to the configured schedule. |
| Was that word active while it was spoken? | Blind transcriptions of the **played part** of each WAV. Whisper estimates word windows. The second recognizer, Wav2Vec2, supplies an independent window when it recognizes the same occurrence. | Score the intersection of the two windows against the recorded highlight intervals. Report correct-word and neighboring-word milliseconds, first with the clocks as heard and again with the configured delay. Keep unmatched, partial, extra and low-confidence words in the evidence. Independently reviewed listening labels can score the same export. |

The source transcription was authored from the paste and records the intended spoken forms of ranges and quantities. After each recognizer transcribes a WAV, its words are aligned to source occurrences within that WAV. Both recognizers must match the same occurrence at confidence 0.75 or higher and share a positive interval. The resulting window estimates part of the word. Human-reviewed labels can establish a stronger reference. Time is measured on the browser media clock. [Source reference](fixtures/lantern-trail.expected.json)

## Lantern Trail fixture

*Field Notes from the Lantern Trail* is an original Markdown field guide written
for this repository. It includes headings, a block quote, emphasis, list items,
a link, repeated words, and a numeric range that is spoken as several words.
The [escaped input](fixtures/lantern-trail-escaped.md) exercises the extra
backslashes that can appear in a Markdown paste. The [plain source](fixtures/lantern-trail.md)
lets the unit test verify the unescaping step directly.

The long-opening replay repeats the fixture to produce 20,600 display words.
Chrome runs with accessibility enabled and plays the first five sentences. The
probe samples the active word after browser rendering tasks on the playing WAV’s
clock. Each opening word needs a visible sample during its scheduled interval.
A visible sample requires the configured word background and a word reachable by
hit testing inside the viewport. This checks for long accessibility updates that
can make a DOM highlight change miss its window on screen.

## Run the benchmarks

Install the JavaScript dependencies, build the extension and install Playwright Chromium. The runner reloads the unpacked build over DevTools at the start of each run so the benchmark profile can reuse the downloaded model with fresh extension code. `CHROME_BIN` can select a compatible Chrome for Testing executable.

```sh
npm ci
npm run build:extension
npx playwright-core install chromium
npm run eval:highlights -- --setup
```

The browser runs headless and muted. The full-document replay uses the platform paste shortcut and system clipboard by default. The book-sized test inserts plain text through in-page paste and input events to keep the system clipboard available. Select either input path explicitly with `--paste native` or `--paste in-page`. The default input is the escaped Lantern Trail guide and its source reference. For a complete speech comparison, install the optional developer audio-analysis environment with `uv sync --frozen --group eval`. The first speech run can download the two independent recognition models. Later runs can use their local caches with `HF_HUB_OFFLINE=1`.

```sh
npm run eval:highlights -- --speech
npm run eval:highlights -- --lag-ms 100 --speech
npm run eval:highlights -- --device gpu --rate 1.5 --speech
```

The full-document replay opens the extension settings, clicks Open Paste Reader, inserts the fixture, plays to Finished and downloads the session timeline. The test uses the built extension's default highlight delay, a dedicated browser profile, the US Heart voice, pre-generation and auto-follow. Use `--lag-ms` to test a manual delay. The runtime benchmark requires the requested device. Set `--output PATH` for a named new results directory or `--save-audio` to retain the actual recordings for later analysis.

- `trace.json` is the reader’s unchanged export. `benchmark.json` is the independent source, DOM-write and WAV-identity check from the harness.
- `report.json` contains ordered transitions, elapsed wall time until the next commit, per-recording playback periods, per-word planned and actual intervals, anomalies and timing metrics. It reports document preparation and rendering time and the median and 95th percentile for recorded chunk generation, alignment, mapping and request times. `words.csv` contains the word text and the underlying times.
- With `--speech`, `speech-reference.json` contains both recognizers’ transcripts, confidence, per-word evidence and recording hashes. `acoustic.json` reports overlap in milliseconds, including the actual neighboring word for a miss. `word-audit.csv` joins the generated, scheduled, committed and acoustic intervals by word occurrence, with each recognizer’s status and confidence. Empty consensus cells mark words without a qualifying two-model reference.

The runtime gate exits 1 for a source or recording discrepancy, dropped/reordered events, an unlogged class mutation, a skip, reversal, wrong word or sentence, or an expected word with zero overlap with its scheduled window. It also flags a continuous scheduling disagreement longer than 100 ms of playback. Short dwell under 100 ms is reported as a diagnostic. The independent speech check exits 2 for review when a corroborated interval has zero correct-word overlap, part of the interval falls outside playback, or neither recognizer corroborates a usable window. Results are written before either exit.

The book-sized test repeats the fixture 50 times by default. For a different long document, supply `--input` and an opening reference with `--expected`. If omitted, the runner looks for `<input-basename>.expected.json` beside the input. Use `--extension` to select an unpacked build for a comparison. Each profile needs the cached model for that extension origin.

```sh
npm run eval:highlights -- --long-opening --device gpu --rate 2
npm run eval:highlights -- --long-opening --device cpu --input sample.md --expected sample.expected.json
```

## Clocks, pauses and seeks

Media times are milliseconds **within one WAV**. Monotonic page times order events across different WAVs and bound how long a highlight remained in place during loading or pause. Each visit to a recording has its own ID. Only advancing media inside a playing period counts toward word dwell. A paused export ends at the current media position. A mid-playback export includes a snapshot boundary and is marked partial.

The scheduler holds the first requested word from playback start. Subsequent words take over at the mapped onset plus `lagSettingMs × playbackRate` in media milliseconds. Overlap integrates the entire interval, including short words between timer ticks. Every transition remains in the journal, including two commits at the same media timestamp. A deliberate seek resets the ordering comparison. The report distinguishes a full-document traversal from partial or interrupted playback.

`opening.json` lists the first and last visible media times, frame counts, and the results for any acoustic windows defined in the reference. `benchmark.json` retains the sampled word, visibility, and page and audio clocks for each observation. The aggregate verdict in `report.json` includes the opening checks. Developer-mode session exports also record `frameGap` events when audio advances across at least 100 ms between reader updates. Each event includes both ends of the gap and the previously active word.

## Reanalyze a capture

```sh
node scripts/highlight-timeline.mjs downloaded-timeline.json --csv words.csv > report.json
node scripts/highlight-timeline.mjs RUN/trace.json RUN/benchmark.json > verified-report.json
node scripts/score-listening-labels.mjs RUN REFERENCE.json --csv word-audit.csv > acoustic.json
npm run test:eval
```

For a listening reference, mark intervals inside identifiable words in the exact WAV without consulting the player or its prediction. Supply `sourceSha256` and an `intervals` array. Each row has `audio`, `chunk`, `wavSha256`, the source `word` index and `text`, and `startMs` and `endMs` on that WAV. The scorer verifies the source and WAV identity before reporting agreement. A different WAV requires new labels. A paired run with byte-identical WAVs can reuse the same independent reference.

The deterministic tests use four authored word windows. They inject one-millisecond reversals, simultaneous changes, skipped words, wrong ranges or sentences, pauses, user seeks, lost events and an incorrect schedule that the player follows perfectly.

## Artifact storage

New runs belong in ignored `output/playwright/`. Reports, screenshots, recordings
and traces can be removed after the investigation is complete. Preserve
`output/playwright/highlights/profile/` when cleaning runs: it contains the
benchmark browser profile and downloaded model, which avoids another setup download.
Do not delete captures while a benchmark is running.

`fixtures/` contains the checked-in test inputs and source expectations. Keep full
recordings, personal text and browser profiles out of Git. The deterministic
Python tests use only the standard library; optional recognition dependencies
are installed with `uv sync --frozen --group eval`.
