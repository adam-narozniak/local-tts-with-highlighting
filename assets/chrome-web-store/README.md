# Chrome Web Store assets

The gallery for Local TTS with Highlighting uses staged text and rendered
extension controls. For live playback checks, follow the
[release checklist](../../docs/extension-release.md). The build scripts do
not upload artwork.

Use [description.txt](description.txt) for the detailed listing. Follow the
[submission checks](../../docs/extension-release.md#check-the-listing-before-every-submission)
before saving changes in the dashboard.

## Upload images

| File in `images/` | Role |
| --- | --- |
| `store-icon-128.png` | Store icon, 128×128 |
| `small-promo-440x280.png` | Approved small promotion, 440×280 |
| `01-follow-every-word.jpg` | Primary gallery: reading highlights |
| `02-click-to-jump.jpg` | Primary gallery: click-to-seek |
| `03-chatgpt-github-pasted-text.jpg` | Primary gallery: supported sources |
| `04-find-your-voice.jpg` | Primary gallery: voice selection |
| `05-free-and-local.jpg` | Primary gallery: free/local processing |
| `06-paste-text-download-audio.jpg` | Alternative showing WAV export |

All gallery JPEGs are 1280×800. Use the [gallery checklist](source/screenshot-methodology.json)
to compare the images with the release before choosing the final set.

## Editable sources

Serve this directory over local HTTP with a static preview tool. The compositions
use local module imports and fetch HTML/CSS fragments, so opening them directly as
`file:` URLs is not supported. Use a 1280×800 viewport, wait for
`document.body.dataset.ready === 'true'`, and capture the page without browser
chrome. These pages stage UI; they do not run the extension speech engine.

| Image | Page relative to this directory |
| --- | --- |
| 01 | `source/reading-and-voices/gallery.html?slide=1` |
| 02 | `source/benefits/gallery.html?slide=2` |
| 03 | `source/benefits/gallery.html?slide=3` |
| 04 | `source/reading-and-voices/gallery.html?slide=4` |
| 05 | `source/benefits/gallery.html?slide=5` |
| 06 | `source/audio-download/index.html` |

`source/product/` holds the markup, styles and components used in the
compositions. The gallery reads the voice section and export button from the
HTML without running the extension pages. Keeping these fragments here lets
you reproduce a composition even after the extension changes. When refreshing
them, update the source hashes in the relevant `provenance.json` files and
recheck the rendered images.

`source/branding/` contains the final icon master, the approved neutral promotion
master, its selected book/headphones shape reference, and their generation notes.
Runtime icon sizes remain in `extension/icons/`; the icon master is not packaged.
The shape reference predates the neutral palette and is not an upload image.

Put fresh renders, comparison images, previews and ZIPs in ignored
`output/chrome-web-store/`. Replace selected exports here only after reviewing
text, crop, readability, product fidelity and metadata. None of this directory is
included in the extension upload ZIP.
