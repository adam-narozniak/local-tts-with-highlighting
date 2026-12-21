# Browser Kokoro

The Chrome extension tries WebGPU by default for Kokoro 82M FP32. If WebGPU
is unavailable, fails or returns a non-finite audio sample, the engine retries
on the CPU through WASM with the same saved model. Turning off **Try GPU
acceleration** selects CPU playback. The reader respects a saved CPU preference.

## Download and storage

- Settings offers **Download model**. First playback offers **Download model** if setup was skipped. Installing the extension or visiting a supported
  website does not start a model download. Once setup is complete, supported
  websites can prepare the opening of a visible message before Play.
- The fixed download is 354,261,134 bytes for the model, tokenizer/config, and all 55
  published voice binaries. The current Kokoro.js phonemizer exposes 28 English
  voices. Other languages' files are stored but are not offered as supported
  speech until their phonemization is implemented.
- Both devices use the same 325,532,232-byte FP32 weights. Switching devices
  works offline and preserves any download in progress. Existing FP32
  installations are ready in either mode. On older q8 or FP16 installations,
  **Download model** fetches the missing weights (326 MB with all voices saved).
  Setup removes the old weights once the complete FP32 installation is verified.
- Each file is pinned to a model revision and verified by size and SHA-256
  before it enters the cache. Completed files survive a failed download and
  are reused on retry. A partially downloaded file restarts from the beginning.
- Cache Storage is opened from the extension's offscreen document, under the
  extension origin. HTTPS request keys do not change cache ownership.
  Downloads bypass the ordinary HTTP cache; no model is written to a website's
  storage or the user's Downloads folder. Chrome clears extension-origin
  storage when the extension is uninstalled. Removing a browser profile also
  removes its copy. Storage is local to a profile and is never Chrome Sync data.
- `unlimitedStorage` protects the model from ordinary quota eviction. Settings
  also has an explicit **Remove model** control.
- A normal extension update reuses the pinned files. Changing the pinned
  revision requires a new explicit download; old model caches are removed
  only after all replacement files have passed verification.

## Voice quality

Both backends prepare the same verified FP32 graph in memory. The worker restores
Kokoro's voiced and unvoiced excitation noise before the learned harmonic mix,
which reduces the extra 9.6 kHz tone in Onyx. It sets the two real-valued STFT
bins to zero or positive π according to the real component's sign so roundoff
cannot flip their phase by 2π. During waveform reconstruction it divides each
sample by the sum of its overlapping squared Hann windows. This restores native
output level, including the first and last samples.

The [graph corrections](../extension/kokoro-model.mjs) leave the saved model
and voice packs unchanged. Run `node --test tests/unit/kokoro/kokoro-model.test.js`
to check the graph changes and duration output without downloading the model.

## Inference lifetime

The service worker routes requests to one offscreen document. That document
owns the download and serial inference worker, independent of any popup or
website tab. Closing settings does not stop a download. Cancelling a reading
request prevents its eventual playback without cancelling another tab's shared
download. **Cancel** is the explicit global cancellation control.

Downloaded files and live model memory have different lifetimes. Opening a
supported website, reader, or settings prepares an already saved model without
waiting to display reading controls. The download prompt closes as soon as the
files are saved. If the worker still needs to load them, the player shows its
spinner and the page stays interactive. Voice previews and exports show progress
in their own controls. Warming itself never downloads files or synthesizes page
text. The inference worker is
released after three minutes without outstanding inference requests. Files
remain cached for the next session; browser restarts do not require a download.

All executable dependencies, including ONNX Runtime WASM and the phonemizer,
are bundled in the extension. Runtime network access is only for the fixed
model/voice data download.

The eSpeak engine/data come from the published `phonemizer` dependency pinned in
the npm lockfile. The [source record](espeak-provenance.md) identifies its publisher
and labels the best matching original sources. Building the extension requires
no separate eSpeak compiler toolchain.

## Playback startup

Extension pages opt into cross-origin isolation so the offscreen inference
worker can use shared WASM memory. Inference uses half the reported logical
CPU count, capped at four threads, and falls back to one without isolation.
The bundled ONNX Runtime creates its threads from the bundled runtime module;
no blob scripts, remote scripts, or additional permissions are needed.
See the [Chrome isolation documentation](https://developer.chrome.com/docs/extensions/develop/concepts/cross-origin-isolation)
and [ONNX Runtime thread configuration](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html).

Website and paste readers synthesize a whole sentence in one request so Kokoro
can carry its intonation through to the punctuation. During playback, both
readers buffer up to four upcoming sentences. The website reader generates them
in reading order and stops buffering at a code stop. Paragraph pauses, word
seeking and highlights still follow the source text.

**Pre-generate speech** defaults to on. After 350 ms of quiet in a visible,
idle tab, the reader can generate the first two sentences before Play. They
share a budget of 480 characters. If the next whole sentence exceeds the
remaining budget, it waits for Play. Turning the option off still allows
buffering once the user starts playback.

In supported AI chats and GitHub discussions, preparation targets the latest visible
assistant message, or an included user message if no assistant is visible.
Discovery, text changes and scrolling restart the timer. Playback, navigation,
hiding the tab or changing reading options cancels the pending work. Preparation
stops at code stops.

Posts, emails and YouTube comments generate speech on demand. On websites
without an integration, reading starts only when you choose **Read this page**
or **Read selection**. Loading the page or selecting text alone never starts
synthesis there.

The shared engine declines preparation while another request is active. One
passage already being generated can still precede a click on different text.
Prepared audio stays in the existing bounded cache, keyed by exact text and
voice. Play joins matching work in progress, reuses completed audio, or retries
normally if preparation was declined. An idle page retries a busy engine after
900 ms. Source changes cancel pending preparation before discovery's own
debounced update. If the user clicks before synthesis finishes, playback waits
for that sentence.

## Generated audio lifetime

Generated speech stays in tab memory, never Cache Storage, IndexedDB, or disk.
Website and paste readers share `RetainedAudioCache`: up to 12 recordings and
16 MiB of retained audio data, with least-recently-used eviction. Active playback
and pending results are protected and may temporarily exceed these bounds.
Recordings expire after five minutes without foreground use, with cleanup every
30 seconds (background-tab timer throttling can delay cleanup). Playing or paused
recordings remain until playback releases them. Played and never-played recordings
follow the same policy; replay within the window can reuse them.

Closing/reloading a reader tab drops its cache. Changing voice/GPU mode clears
its old recordings and invalidates pending results. Turning off preparation drops
idle speculative recordings; an already-running synthesis may finish but its
result is discarded. Preview audio is released on finish/stop. Explicitly exported
WAV files are user downloads and remain until the user deletes them.

Evicting a recording leaves the downloaded model files and the inference
worker’s three-minute idle timer alone.

## Highlight timing

The pinned ONNX graph normally returns only the waveform. At load time
`kokoro-model.mjs` also exposes its token frame counts, continuous durations
(`contDur`), pitch (`F0`) and energy (`N`). The worker aligns source-word
pronunciations to the full utterance's phonemes and reads their native frames.
Spaces are alignment hints, not a requirement for one spoken group per page word:
"GitHub" includes both "git" and "hub", and URL components can share a group.
Speech preparation preserves source ownership for filenames such as
"server.js" ("server dot J S"). The actual synthesized utterance is unchanged;
individual-word pronunciations are references only. Context-dependent sound
differences are aligned locally, so these boundaries are not guaranteed to be
identical to Python/Misaki alignment. Invalid duration data falls back only for
that synthesis chunk, preserving measured timing in other chunks.

For speech synthesized at 1×, the same worker extracts audio features every
5 ms and combines them with those tracks and the surrounding tokens. V2-A,
a 319 KiB convolutional and bidirectional recurrent model, runs locally in
WASM even when Kokoro uses WebGPU. Both builds include `models/word-aligner.onnx`;
it needs no setup download. Reader playback speed is applied after synthesis.
If the model, prosody inputs or predictions are unavailable, the worker keeps
the native timings.

Click-to-seek uses the acoustic onset (`start`). Visual playback switches at
`highlightStart` or, for native and estimated timings, `start`. The two can
differ: a consonant should be audible when clicking a word even when the
highlight feels better slightly later. A pool-adjacent-violators projection
keeps visual onsets in order and preserves a minimum display time based on
the native gaps. `end` records the predicted word end. See the
[V2-A model card](word-aligner.md) for training details, timing measurements
and limitations.

Reference text uses the pinned Kokoro.js normalization rules, retaining source
ownership through each expansion (for example "$1.11" becomes "one dollar and
eleven cents"). The library does not export its normalizer; the adapted rules in
`kokoro-normalization.mjs` have frontend compatibility tests that must pass when
upgrading Kokoro.js.

The extension highlights each word at its mapped onset by default. Settings
can apply a signed highlight offset in milliseconds (negative values highlight
earlier to compensate for display latency; positive values add a delay) without
changing click-to-seek word boundaries. On upgrade, the former 100 ms default
maps to 0 ms. Other saved offsets carry over. Selecting 100 ms again saves it
as an explicit preference.

In connected speech, Kokoro can pronounce a final /t/ or /d/ as a tap /ɾ/.
For example, it pronounces “at a” as one group, /æɾə/. The aligner assigns
the tap's duration to “at” and switches to “a” at the following vowel.

In Paste Reader, highlight time advances with the furthest media position
observed on the current clip. A small backward clock correction at a word
boundary holds the current word. Clicking a word starts a new clock at the
chosen position.

The audio iframe polls actual media positions every 4 ms while playing and posts
updates whenever the playback time or control revision changes. The content script
does not extrapolate a competing wall clock during startup or buffering.
Positions advance monotonically until an explicit seek. Playback commands carry
a revision so in-flight events from before a seek or pause cannot undo it.
Command replies also reconcile completion, so changing speed while an ended
event is in transit cannot strand the reading queue.

When a sentence exceeds Kokoro's 512-token input limit, the worker divides it
at clause punctuation near the middle and checks each part again. With no clause
break it uses whitespace. Only an oversized unbroken token requires a cut inside
the token. Browser audio export produces WAV files.
