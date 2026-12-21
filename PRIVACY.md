# Local TTS with Highlighting — Privacy Policy

Last updated: 20 December 2026

Developer: Adam Narożniak

## Reading text and generating audio

Local TTS with Highlighting processes text and generates speech locally in your
browser.
The extension does not send your reading text or generated audio to the developer,
Hugging Face or a speech service. It has no analytics or advertising trackers and
does not sell user data.

On supported sites, the extension checks the page hostname against your
**Automatic Play buttons** settings. On sites you exclude, it skips automatic
content discovery and speech preparation. On enabled sites it uses the page
address and visible content to add Play buttons, identify items and highlight
spoken words. It supports ChatGPT,
Claude, DeepSeek, Gemini, Google AI Studio, Grok on grok.com and X, NotebookLM
chat, OpenEvidence, Perplexity and GitHub discussions. It also supports
Facebook, LinkedIn, Reddit and X posts, individual Outlook web emails and
YouTube comments.

With **Pre-generate speech** enabled, the reader may prepare opening sentences
locally before you press Play in AI chats and GitHub discussions. You can turn
this off in settings. Posts, emails and YouTube comments generate speech only
on request.

When you choose **Read this page** from Chrome's right-click menu, the extension
examines the page's text and structure locally to find the main content,
including text below the visible area. **Read selection** uses the text you
select and its location to read and highlight just that passage.

Both commands work independently of your site lists. On websites without a
built-in reader, the extension uses temporary tab access to process page
content only when you choose one of these commands.

Paste Reader processes the text you paste or import and disables Chrome
spellcheck in its text field. Any text you read can include personal information
and private conversations. The extension handles playback controls, clicks and
shortcuts locally and does not send them as usage analytics.

## Downloads and settings

When you choose **Download model**, the extension connects over HTTPS to Hugging
Face and its download hosts to obtain model and voice files. These hosts receive
ordinary connection information, such as your IP address and the requested file.
Requests omit credentials and do not contain your reading text or audio. These
providers' handling of connection information is subject to their own policies;
see [Hugging Face's privacy policy](https://huggingface.co/privacy).

After setup, speech generation works offline. Executable JavaScript and WASM are
included in the installed extension, not downloaded as part of model setup.

Preferences, such as your voice, speed and highlight settings, use Chrome's sync
storage. Chrome may synchronize them through your browser account. Reading text
and generated audio are not saved in that storage. Chrome's handling of synced
preferences is governed by [Google's privacy policy](https://policies.google.com/privacy)
and your browser settings.

When settings are open, the extension can use the current tab's address to
show its hostname on the **Add** button. It saves your mode and the
exact hostnames you add to each list in this browser profile's local storage.
These rules do not sync through Chrome. They exclude URL paths and query
strings. The extension does not keep a browsing history.

## Storage, exports and diagnostics

Downloaded model and voice files remain in the extension's local browser storage.
Use **Remove model** in settings to delete them. Uninstalling the extension removes
its local storage. Reading text and playback audio are held in memory during use;
the extension does not save a persistent library of them.

Audio you explicitly download is saved as a WAV file in your chosen download
location. These files remain until you delete them, independently of uninstalling
the extension.

The extension's optional **Developer mode** enables local playback diagnostics.
**Save highlight timeline** downloads timing metadata and content hashes;
**Include words in timeline** also includes the displayed words. Diagnostics are
not automatically uploaded. Review exported files before sharing them, and delete
them yourself when no longer needed.

## Use and contact

The extension uses data only to provide its reading features and follows the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/privacy),
including its Limited Use requirements. It does not use or transfer user data for
advertising, data brokerage, creditworthiness or lending decisions.

Privacy and support contact:
[support-local-tts@usefulfirst.com](mailto:support-local-tts@usefulfirst.com).
If you send a support request, the developer receives the message and any files
you choose to include. Do not send private reading material unless needed for
your request.
