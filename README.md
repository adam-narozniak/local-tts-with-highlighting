# Local TTS with Highlighting

Listen to English text in Chrome and follow each word as it’s spoken. Click a
word to jump to it, or export a passage as a WAV file from Paste Reader.

Speech runs in Chrome using Kokoro. A one-time **354 MB download** gives you
offline speech with **28 US and UK English voices**. Your reading text and
audio stay in the browser unless you choose to export them.

[Build from source](#build-from-source) · [Supported sites](#supported-sites) · [Privacy](PRIVACY.md) · [Support](#support) · [License](#license)

## Build from source

Use desktop Chrome and npm with Node.js 22.12 or later. For Node.js 20.x,
the minimum is 20.19. From the root of a clone or extracted source archive, run

```sh
npm ci
npm run build:extension
```

1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select `dist/local-tts-with-highlighting/`.
3. Open **Local TTS with Highlighting** from Chrome’s Extensions menu.
   Choose **Download model**. If you skip this step, the reader offers setup
   the first time you press Play.
4. Choose **Open Paste Reader**, paste a sentence and press Play. Click a
   word to hear it again.

The download includes the speech model and all 55 published voice files.
The reader offers the English voices. **Try GPU acceleration** is on by default.
If WebGPU is unavailable, the reader uses the CPU with the same downloaded files.
Turn it off in **Settings → Performance** to always use the CPU.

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

Email [support-local-tts@usefulfirst.com](mailto:support-local-tts@usefulfirst.com)
with your Chrome version, operating system, CPU or GPU setting and steps to
reproduce the issue. Use a short invented example in place of private text.
Review screenshots and diagnostic exports before sharing them. A highlight
timeline can include the words you read if you enable **Include words in timeline**.

## Development

Edit the files under `extension/`. Rebuild with `npm run build:extension`,
reload the extension in Chrome and refresh the page you’re testing.

| Command | What it checks |
| --- | --- |
| `npm test` | Reader, speech, playback and website behavior |
| `npm run test:tooling` | Packaging, licensing and worktree sync |
| `npm run test:eval` | JavaScript and Python evaluation tools |
| `npm run test:all` | All three suites |

The full suite also uses Git, Bash, `rsync`, `zip`, `unzip` and `python3`.
The Python tests use the standard library. See [evaluations](evals/README.md)
for optional browser benchmarks, speech comparisons and page classification.

For linked Git worktrees, `npm run build:extension:sync` builds locally and
copies only the unpacked extension into the primary checkout. Use this when
Chrome already loads that directory. The last synced build wins.

- [Reader architecture and fixtures](docs/reader-architecture.md) covers page
  extraction, site plugins and how to add a sanitized test case.
- [Browser speech engine](docs/browser-kokoro.md) covers model storage,
  inference, playback and [word timing](docs/word-aligner.md).
- [Release checklist](docs/extension-release.md) covers the minified package,
  manual checks, [store artwork](assets/chrome-web-store/README.md) and
  [privacy disclosures](docs/store-privacy.md). Run `npm run release:extension`
  to create a local candidate. Packaging does not publish it.

## License

The original code, documentation and V2-A word aligner weights use
[GPL-3.0-or-later](LICENSE). See [COPYRIGHT.txt](COPYRIGHT.txt) for the scope
of the grant. Third-party components retain their own terms.

The [licensing notes](docs/licensing.md) describe the source materials still
needed for public distribution. The [eSpeak source record](docs/espeak-provenance.md)
explains which parts of the embedded engine’s origin have been verified.
