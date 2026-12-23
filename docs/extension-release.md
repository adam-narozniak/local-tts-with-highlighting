# Chrome Web Store release

Use a [supported Node.js version](../package.json), npm, `zip` and `unzip`.
Run `npm ci`, then `npm run release:extension` from the repository root.
The extension manifest sets the store version. Keep `extension/manifest.json`,
`package.json`, `package-lock.json`, `pyproject.toml` and `uv.lock` aligned on
the same version before a store update.

The command rebuilds the development extension, creates a separate minified
runtime in `dist/release/local-tts-with-highlighting/`, audits it, checks ZIP integrity,
and produces `dist/local-tts-with-highlighting-<manifest-version>.zip`. Upload that ZIP
only. The neighboring `.audit.json` contains file hashes and check results for
local review; it is not included in the ZIP. Store screenshots and promotional
images are uploaded separately, never as part of the extension package.

`npm run build:extension:sync` remains the readable unpacked development build.
It does not install or validate the minified release in Chrome. Reloading that
development extension is not a release smoke test.

## Check the listing before every submission

1. Recheck the [program policies](https://developer.chrome.com/docs/webstore/program-policies/policies)
   and [common rejection reasons](https://developer.chrome.com/docs/webstore/troubleshooting).
   For a resubmission, check every field and locale for the underlying issue in the email.
2. Use the [store description](../assets/chrome-web-store/description.txt) and run
   `npm run test:tooling`. Google's [spam FAQ](https://developer.chrome.com/docs/webstore/program-policies/spam-faq#keyword-spam)
   limits the whole description to five supported sites or brands. Link to the
   full list in the tagged README. The test counts known integration names and
   checks the link version. Manually check aliases, other brands, unnatural
   repetition and unrelated keywords. Open the link signed out.
3. Compare the manifest, [listing](https://developer.chrome.com/docs/webstore/program-policies/listing-requirements),
   [images](https://developer.chrome.com/docs/webstore/images) and reviewer steps
   with the actual ZIP. Verify one clear purpose, accurate controls, setup size,
   offline behavior, limitations and support details. Avoid implying affiliation.
4. Match the [privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
   and public policy to observed data use, consent, storage and network traffic.
   Justify each permission and host. Check the bundle and the network for
   [remote executable code](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code),
   including library fallbacks during model setup.
5. Save and reopen the dashboard draft. Compare the saved text to the tested
   file and verify the item ID, package version, artwork, distribution and
   publication settings before submitting.

## What the ZIP contains

Only the manifest, four icon sizes, five extension HTML pages, three stylesheets,
seven JavaScript bundles, the two packaged ONNX runtime assets, the V2-A word
aligner (`models/word-aligner.onnx`), dependency notices, project
license/copyright and source-distribution status. Content-script helpers are
bundled into one classic script. Page helpers are bundled into their entry
scripts. For page and selection playback, ordinary websites can load only
the packaged audio frame (`audio-frame.html`). This does not grant the extension
access to those pages. Cross-origin isolation and the existing CSP are preserved.

The ZIP excludes README files, source maps, module source trees, tests, fixtures,
server code, Kokoro weights and voices, Git history, local environment files, screenshots, image
masters, generation prompts and artwork provenance. Runtime icon copies discard
EXIF, text and timestamp chunks without recompressing pixels. Source artwork is
unchanged. Legal notices remain readable.

Packaging rejects unexpected files, symlinks, unresolved entry-bundle imports,
missing manifest/HTML resources, common credential patterns, developer home paths
and source-map annotations. Failures report the rule and filename, not the matched
secret. The Emscripten virtual path `/home/web_user` is allowed; it is not a host
user path. Pattern scanning does not guarantee that all possible secrets are absent.

Minification shortens local names and removes unnecessary formatting and ordinary
comments. This is not encryption or a secrecy boundary: users receive executable
JavaScript and WASM and can inspect them. Chrome permits minification and prohibits
obfuscation that conceals functionality:
https://developer.chrome.com/docs/webstore/program-policies/code-readability

## Privacy review of this implementation

- Speech is prepared and generated inside the extension's offscreen worker.
- **Read this page** and **Read selection** use temporary tab access on
  websites without a built-in integration. The page command identifies the
  main content locally from the page's text and structure. The selection
  command queues only the selected range.
- Explicit voice setup downloads pinned model/voice files from Hugging Face,
  omits request credentials and verifies file sizes and SHA-256 hashes. Download
  hosts can see ordinary connection information such as the requesting IP.
- Model files are stored in extension-origin Cache Storage. Executable runtime
  code and WASM are packaged locally; model downloads are data only.
- Automatic Play mode and user-added hostnames use `chrome.storage.local`.
  The side panel can use the active tab's address to show its hostname on the Add button.
  Saving a rule grants no additional host permissions.
- Voice and playback preferences use `chrome.storage.sync`, so Chrome may sync them through the
  user's browser account. Reading text/audio are not written there by the normal
  reader flow. Do not describe *all* extension data as staying on one device.
- `clientDiagnostic` in the background returns `stored: false`; it does not
  upload diagnostic payloads. Developer mode can log timing/page metadata locally.
  The optional timeline export can include displayed words only when selected.
- Preferences from the retired server-backed reader discard its server URL when
  loaded or saved; the extension has no server endpoint configuration.

## Release candidate validation and remaining gates

Run `npm audit` for all dependencies and `npm audit --omit=dev` for the
production dependency tree. Use `npm explain <package>` to trace each finding.
Check the browser bundle's `THIRD-PARTY-NOTICES.txt` separately. The production
tree also includes Node.js dependencies that Chrome never loads.

Automated release tests (`npm run test:tooling`) cover release ZIP contents,
secret-pattern rejection, metadata removal with identical pixel payloads,
JavaScript syntax, content-script global initialization, and background
options/catalog/diagnostics responses. The unit tests for model-store, audio,
reader and extraction run with `npm test` (or `npm run test:all` for everything).

Before publishing each candidate, record the ZIP hash from the audit, Chrome
version, operating system, device mode and any skipped checks alongside the
test results. Keep these records in `output/` and use synthetic text for captures.

1. Load **the release directory** in a clean Chrome profile. Test fresh model
   setup, offline playback on ChatGPT/GitHub, Paste Reader, word seeking, WAV download, CPU/GPU
   selection and settings. On a site without an integration, right-click
   with no selection and choose **Read this page**. Check that the story
   starts at the beginning, skips navigation and continues below the fold.
   Navigate to a new article and confirm playback stops. Select text from
   the middle of one paragraph into the next and choose **Read selection**.
   Check the first and last spoken words, highlighting and seeking. Repeat on
   a supported chat and GitHub and check that normal message controls still work.
   Check Play on one post, an expanded Outlook email and a YouTube comment.
   Navigate between X and Grok and confirm controls switch with the route.
   Try both site modes on an open chat. Excluding it should remove the
   buttons and stop item playback. Repeat while reading a selection and
   confirm the selected passage continues.
   Automated DOM/VM tests do not exercise installed
   extension CSP, offscreen documents, WebGPU or actual audio playback.
2. Complete the [licensing requirements](licensing.md). The project uses
   GPL-3.0-or-later and the ZIP carries the license, copyright and dependency
   notices. The published phonemizer package supplies the engine. Its
   [source record](espeak-provenance.md) distinguishes the publisher's package from
   our inferred eSpeak source reference. At launch, add the source link for
   the released version to `SOURCE.txt` and check it while signed out.
3. Use the prepared [store privacy fields](store-privacy.md) and the configured
   support/privacy contact, `support-local-tts@usefulfirst.com`. Put the
   [public privacy policy URL](https://usefulfirst.com/products/local-tts/privacy)
   in the store form and complete the matching disclosures. Keep the public page
   aligned with [PRIVACY.md](../PRIVACY.md). Do not claim no network use before
   model setup or no browser preference synchronization.

This workflow prepares a local candidate; it does not submit or publish it.
