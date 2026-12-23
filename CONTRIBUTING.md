# Contributing to Local TTS with Highlighting

Thank you for your interest in contributing. Bug reports, broken-site reports,
test improvements, documentation fixes and pull requests are all welcome.

Please note that this project follows a [Code of Conduct](CODE_OF_CONDUCT.md).
If you find a security vulnerability, do not open a public issue—follow the
[Security Policy](SECURITY.md) instead.

## Ways to contribute

- **Report bugs or broken sites** using the
  [GitHub issue forms](https://github.com/adam-narozniak/local-tts-with-highlighting/issues/new/choose).
  Issues are public: use short invented examples instead of private text, and
  review screenshots or diagnostic exports before attaching them.
- **Request or improve site integrations** in `extension/site-plugins/`.
- **Improve reading, highlighting, or tests** in `extension/core/` and `tests/`.
- **Improve documentation** in `docs/`.

## Local development setup

### Prerequisites

- **Node.js**: Use a version matching `engines.node` in [package.json](package.json)
  (for example Node 22; see [.nvmrc](.nvmrc)).
- **Tooling for full tests & release builds**: Git, Bash, `rsync`, `zip`, `unzip`
  and `python3`.
- **Optional Python evaluation tooling**: [uv](https://docs.astral.sh/uv/) for
  audio alignment benchmarks (`uv sync --frozen --group eval`). The Chrome
  extension itself does not use Python at runtime.

### Install, build and load in Chrome

```bash
npm ci
npm run build:extension
```

This builds the unpacked development extension in
`dist/local-tts-with-highlighting/`.

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `dist/local-tts-with-highlighting/`.
4. After making changes, re-run `npm run build:extension` (or
   `npm run build:extension:sync` when working in a Git worktree), reload the
   extension in `chrome://extensions`, and refresh the target tab.

## Running tests and evaluations

```bash
# Fast unit tests (core, Kokoro helpers, playback, site plugins)
npm test

# Packaging, licensing, release audit and store-listing checks
npm run test:tooling

# Evaluation harness self-tests (JS + Python unittest)
npm run test:eval

# Run all suites
npm run test:all
```

Additional developer evaluations are documented in [evals/README.md](evals/README.md):

- `npm run eval:pages` — score the offline page-classification model.
- `npm run eval:highlights -- --setup` — run the highlight timing benchmark.

## Repository overview

| Path | Purpose |
| --- | --- |
| `extension/core/` | Pure text preparation, segmentation, timing and highlight-mapping logic |
| `extension/site-plugins/` | Per-site message discovery, exclusions and Play button placement |
| `extension/config.js` | Default reader and playback options |
| `extension/kokoro-assets.mjs` | Pinned Hugging Face model/voice IDs, sizes and SHA-256 hashes |
| `extension/models/` | Bundled V2-A word aligner weights (`word-aligner.onnx`) |
| `tests/unit/` | Unit tests organized by module/capability (`core`, `kokoro`, `playback`, `sites`) |
| `tests/tooling/` | Build sync, third-party license integrity, release ZIP audit and store checks |
| `tests/eval/` | Highlight timeline and page classifier harness self-tests |
| `docs/` | Architecture, Kokoro runtime, word aligner, licensing and release documentation |

Read [docs/reader-architecture.md](docs/reader-architecture.md) and
[docs/browser-kokoro.md](docs/browser-kokoro.md) before making larger changes.

## Guidelines for specific changes

### Site integrations

- Add or update site logic in `extension/site-plugins/` and check host patterns
  against `extension/manifest.json`.
- Add a sanitized HTML fixture in `tests/fixtures/sites/` with matching
  expectations in `tests/helpers/site-fixtures.js`.
- Keep posts, Outlook messages and YouTube comments on demand (do not pre-generate
  speech there).
- Keep **Read this page** and **Read selection** on demand via `contextMenus`,
  `activeTab` and `scripting` without adding persistent host permissions.

### Privacy, permissions and documentation

- Keep [README.md](README.md) focused on Chrome Web Store users—do not add
  terminal commands or unpacked installation instructions there.
- If a change affects data access, network requests, storage, diagnostics or
  Chrome permissions, keep [PRIVACY.md](PRIVACY.md) and
  [docs/store-privacy.md](docs/store-privacy.md) aligned.

### Dependencies, licensing and versioning

- Keep versions aligned across `extension/manifest.json`, `package.json`,
  `package-lock.json`, `pyproject.toml` and `uv.lock` (checked by
  `npm run test:tooling`).
- `scripts/release-licenses/manifest.json` tracks reviewed versions and SHA-256
  hashes of retained third-party notices for bundled runtime dependencies. If
  you upgrade a bundled dependency, review its embedded notices and follow
  [docs/licensing.md](docs/licensing.md).

## Pull request process

1. Create a topic branch from `main` (do not commit directly to `main`).
2. Keep each pull request focused on one cohesive change and organize tests by
   module/capability rather than by PR or bugfix name.
3. Run `npm run test:all` and ensure all checks pass.
4. Fill out the pull request template (`Context`, `Motivation`, `Before`,
   `After`, `Verification`). If your PR changes UI or interactions, describe
   the visible before/after state.

## Licensing

By contributing to this repository, you agree that your original contributions
will be licensed under [GPL-3.0-or-later](LICENSE) (see [COPYRIGHT.txt](COPYRIGHT.txt)).
