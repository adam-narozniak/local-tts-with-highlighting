# Local TTS with Highlighting

[![CI](https://github.com/adam-narozniak/local-tts-with-highlighting/actions/workflows/ci.yml/badge.svg)](https://github.com/adam-narozniak/local-tts-with-highlighting/actions/workflows/ci.yml)
[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/cfiacpnhmaojcemhfelcialggkacmgno?label=Chrome%20Web%20Store&logo=googlechrome&logoColor=white)][store]
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)

Read web pages, selected passages and chat replies aloud in Chrome. Follow
each word as it’s highlighted, or click a word to start listening from there.

**[Add to Chrome][store]** · [Try the interactive demo](https://usefulfirst.com/products/local-tts#demo)

[store]: https://chromewebstore.google.com/detail/local-tts-with-highlighti/cfiacpnhmaojcemhfelcialggkacmgno

Switch between four voices, change the speed, or click a word to jump to it.
The demo works without installing anything.

[Features](#features) · [Supported sites](#supported-sites) · [Privacy](#privacy-and-storage) · [Support](#support) · [Contributing](#contributing) · [License](#license)

![The reader highlights the current sentence in yellow and the spoken word in orange above the playback controls.](assets/chrome-web-store/images/01-follow-every-word.jpg)

The extension is free and open source. Speech runs on your device with
[Kokoro](docs/browser-kokoro.md). After a one-time **354 MB download**, you
can listen offline with **28 US and UK English voices**. No account is
required. The extension never uploads your reading text or audio.

Looking for desktop AI agent apps? See the companion
[Local TTS with Highlighting for AI Agents](https://github.com/adam-narozniak/local-tts-with-highlighting-for-ai-agents)
repository (currently ChatGPT/Codex and Antigravity on macOS).

## First listen

In desktop Chrome, open the [Chrome Web Store listing][store] and choose
**Add to Chrome**.

1. Open the extension and choose **Download model**. This saves the model
   and voices on your device.
2. When you see **Ready to read**, choose **Open Paste Reader**, paste a
   sentence and press **Play**.
3. Click any word to hear it again, or switch to an article and try the
   right-click commands below.

**Try GPU acceleration** is on by default. If WebGPU is unavailable, the
reader uses the CPU with the same downloaded files. To always use the CPU,
turn this option off in **Settings → Performance**.

## Features

| To listen to | What to do |
| --- | --- |
| An article | With nothing selected, right-click the page and choose **Read this page**. Reading starts at the beginning of the main text, even if you’ve scrolled down. |
| Part of a page | Select a passage, right-click it and choose **Read selection**. You can start and stop mid-paragraph or select across headings and lists. |
| A chat reply, post, email or comment | Press **Play** beside the item on a [supported site](#supported-sites). Expand hidden text first. |
| Your own text or Markdown | Open **Paste Reader**. Paste text, drop a file or click **Choose file**. **Export audio** saves `local-tts.wav`. |

Use the player to pause, change speed or toggle **Follow**. Settings let you
preview highlight colors and configure shortcuts. **Reading Choices** controls
how the reader handles code blocks and tables. For tables, you can have it
announce the size, read row numbers or repeat column names for each row.

For messages and **Read this page**, **Skip code** is the default. The reader
skips code blocks and continues with the next text. Inline code stays in the
sentence. Choose **Stop before code** to pause at each block until you press
**Continue reading**, or **Include code text** to hear the code aloud.

The two right-click commands work on HTML pages where Chrome allows access.
On a feed or a page with several articles, use **Read selection** to pick the
exact passage. Links still open normally during page reading. Start a new
reading after navigating to a different article.

Chrome restricts access to some pages and embedded frames. The reader skips
editable drafts and cannot read PDF viewers or text in images. For local HTML
files, enable **Allow access to file URLs** in the extension’s details.

## Supported sites

Automatic Play buttons appear on supported pages. Both right-click commands
remain available independently of these integrations.

- **AI chats** include ChatGPT, Claude, DeepSeek, Gemini, Google AI Studio,
  Grok on grok.com and X, NotebookLM chat, OpenEvidence and Perplexity.
  Press **L** by default to read the latest assistant reply. Reading can
  continue as new sentences arrive. Direct Play works for either role.
- **GitHub** supports issue and pull request discussions.
- **Posts** include Facebook, LinkedIn, Reddit and X. In the X feed, look
  below the author’s photo. Reposts read the original post and skip quoted cards.
- **Outlook on the web** supports expanded messages.
- **YouTube** supports comments and replies.

### Choose where Play buttons appear

In **Automatic Play buttons**, **Blacklist** enables all supported sites except
those you add. This is the default. **Whitelist** enables only the supported
sites you add. An empty whitelist disables all automatic buttons.

Click the button for the current site or enter a domain or URL and choose
**Add**. Each entry covers one exact hostname. For example, adding
`https://www.reddit.com/r/books/` covers `www.reddit.com` and leaves
`old.reddit.com` unchanged. Use **Remove** to undo an entry.

Excluding a site removes its buttons and stops automatic discovery, speech
preparation and item playback there. In-progress manual reads continue. Adding
a site to a list grants no new Chrome permissions.

## Privacy and storage

- Setup downloads model data from Hugging Face. The extension includes the
  executable code and WebAssembly. **Remove model** clears the downloaded
  files. Uninstalling the extension also removes its local storage.
- On supported AI chats and GitHub discussions, **Pre-generate speech** can
  prepare opening sentences locally before you press Play. Turn it off in
  settings if you prefer. Posts, emails and YouTube comments play on demand.
- On other sites, a right-click command grants temporary access to the page.
  **Read this page** examines page structure and text locally. **Read selection**
  reads only the selected passage.
- Chrome can sync voice and playback preferences. Model files and the two
  site lists stay in the current browser profile.

See the [privacy policy](https://usefulfirst.com/products/local-tts/privacy)
or read the [copy in this repository](PRIVACY.md).

## Support

Open a [GitHub issue](https://github.com/adam-narozniak/local-tts-with-highlighting/issues/new/choose)
with your Chrome version, operating system, CPU or GPU setting and steps to
reproduce the problem. Use a short invented example in place of private text,
and review screenshots and diagnostic exports before posting them publicly. A
highlight timeline can include the words you read if you enable **Include
words in timeline**.

For security vulnerabilities, report privately using the
[security policy](SECURITY.md).

## Contributing

Bug reports, site-integration fixes and pull requests are welcome. See the
[contributing guide](CONTRIBUTING.md) for local development setup, testing
and pull request guidelines, [reader architecture](docs/reader-architecture.md)
for how the extension is structured, and the [changelog](CHANGELOG.md) for
release history.

## License

The original code, documentation and V2-A word aligner weights use
[GPL-3.0-or-later](LICENSE). See [COPYRIGHT.txt](COPYRIGHT.txt) for the scope
of the grant. Third-party components retain their own terms.

See the [licensing notes](docs/licensing.md) for dependency licenses and
source access, the [word aligner model card](docs/word-aligner.md) for the
trained weights and the [eSpeak source record](docs/espeak-provenance.md)
for verified and inferred details of the embedded engine.
