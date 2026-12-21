# Chrome Web Store privacy fields

Draft disclosures for **Local TTS with Highlighting**, updated 20 December 2026.
Check them against the build being submitted and the [privacy policy](../PRIVACY.md).

## Single purpose

Read web pages, selected or pasted text, AI chats, GitHub discussions, posts,
Outlook web emails and YouTube comments aloud using an on-device speech model
with synchronized highlights and playback controls. Paste Reader also offers
WAV audio export.

## Permission justifications

| Permission or site access | Text for the store review |
| --- | --- |
| `contextMenus` | Adds **Read this page** to Chrome's right-click menu on a page and **Read selection** for selected text. |
| `activeTab` | Provides temporary tab access for **Read this page** and **Read selection**. When the user opens the side panel from the toolbar, the panel can use the current address to show the hostname on the Add button. |
| `scripting` | Loads the packaged reader and styles on demand to identify the main content or selected passage, highlight spoken words and show playback controls. |
| `storage` | Saves voice, speed, highlights and shortcuts through Chrome sync storage. The mode and exact hostnames the user adds to the whitelist or blacklist stay in local extension storage. Neither store contains reading text or generated audio. |
| `sidePanel` | Opens reader settings and model setup beside the current page. |
| `offscreen` | Runs the local speech model in a worker owned by a shared offscreen document, so supported website readers and Paste Reader can use the same engine. |
| `unlimitedStorage` | Stores approximately 354 MB of downloaded model and voice files locally for offline speech generation. Users can remove the model in settings. |
| `https://huggingface.co/*`, `https://*.huggingface.co/*`, `https://*.hf.co/*` | Downloads the pinned model and voice data, including redirects to Hugging Face download hosts, when the user requests model setup. Downloads use HTTPS without credentials and are verified against expected hashes and sizes. Reading text and audio are not uploaded. |
| ChatGPT, Claude, DeepSeek, Gemini, Google AI Studio, Grok on grok.com and X, NotebookLM chat, OpenEvidence, Perplexity and GitHub repository pages | Content scripts add reading controls and extract message/discussion text for local speech, word highlighting and click-to-seek. The page address identifies the supported page and reading context. With preemptive generation enabled, opening sentences can be prepared locally before Play. |
| Facebook, LinkedIn, Reddit, X, Outlook on the web and YouTube | Content scripts use the current URL and rendered items to add Play buttons to posts, individual email messages and comments. Speech starts on request. On X the route distinguishes Grok chat from ordinary posts. |

The website rows explain content-script access. The dashboard may combine it
with host permissions. The content script checks the current hostname before
automatic discovery or speech preparation. Excluded sites still support
**Read this page** and **Read selection**. Adding a hostname grants no new
site access. On other websites, the reader only runs on request.
Those pages can load the packaged audio frame for playback. This grants no
access to their content. Reading a local HTML file also
requires the user to enable file URL access in Chrome. The manifest does not
request permanent access to all websites or Chrome's browsing-history API.

## Remote code

Select **No, I am not using remote code.**

All executable JavaScript and WASM ship in the extension package. Remote downloads
are pinned model weights, voice data and model configuration/tokenizer data, not
executable scripts. Speech runs locally after setup.

## Data usage

Do not treat “the developer receives no reading text” as “the extension handles no
user data.” Google's [User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
requires disclosure of local processing too. Account for these behaviors when
selecting the dashboard's data categories:

| Category | Handling to disclose |
| --- | --- |
| Website content | **Read this page** examines page text and structure locally to identify the main content. **Read selection** uses the selected passage and its position. The extension also processes supported chats, discussions, posts, emails, comments and pasted or imported text locally for speech and highlighting. Paste Reader disables Chrome spellcheck in its text field. No text or audio is uploaded. |
| Personal communications | Web pages, selected passages, emails, chats, posts and discussions can contain private communications. Their text is processed locally for reading. |
| Web history | Uses the current address to recognize the reading context, apply site rules and show the hostname on the Add button. Only hostnames explicitly added to lists are saved locally. Does not read Chrome's history database or keep a browsing-history log. Developer diagnostic messages can contain the current URL and are discarded by the background handler. |
| User activity | Handles reader clicks, shortcuts and playback events locally. Optional developer diagnostics record playback/highlight timings locally; there is no analytics upload. |

These are a mapping of current behavior, not a claim that the developer remotely
collects these categories. Match the live dashboard definitions when submitting.
Personal or sensitive information in text is processed as part of that text, not
extracted into profiles. Also disclose the download hosts' receipt of connection
information such as IP addresses and Chrome's possible synchronization of reader
preferences, as described in the policy. Do not claim that every type of data stays
on one device or that the extension never connects to the internet.

The limited-use certifications should reflect that user data is not sold, is used
only for the reader's stated functionality, and is not used for creditworthiness
or lending decisions. The policy also excludes advertising and data brokerage.
See Google's [privacy-field instructions](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
for the form's current wording.

## Policy URL and contact

- **Privacy policy** · [https://usefulfirst.com/products/local-tts/privacy](https://usefulfirst.com/products/local-tts/privacy)
- **Support and privacy contact** · [support-local-tts@usefulfirst.com](mailto:support-local-tts@usefulfirst.com)

Before submission, check the public page while signed out. Its text should
match [PRIVACY.md](../PRIVACY.md) and the data handling in the packaged build.

## Implementation references

- [Manifest](../extension/manifest.json): permissions and supported domains.
- [Site rules](../extension/site-rules.mjs) and [site settings](../extension/site-settings.mjs) handle local lists and the current site.
- [Background handler](../extension/background.js): synced options and discarded diagnostics.
- The [page classifier](../extension/page-classifier.mjs) uses a bundled set of decision trees and structural counts computed in memory. [Passage selection](../extension/page-region.mjs) and [Readability](../extension/page-readability.mjs) run locally for **Read this page**. No page data or scores are saved or sent for training.
- [Model store](../extension/browser-model-store.mjs): explicit downloads and local removal.
- [Speech worker](../extension/kokoro-worker.mjs): local inference and cached model/voice access.
- [Audio cache](../extension/retained-audio-cache.mjs): in-memory playback retention.
- [Website reader](../extension/content.mjs), [Paste Reader](../extension/reader.mjs)
  and [highlight diagnostics](../extension/highlight-trace.mjs): preparation,
  playback, local logs and user-requested exports.
