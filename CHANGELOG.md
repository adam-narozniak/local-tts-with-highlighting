# Changelog

All notable changes to Local TTS with Highlighting are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- Aligned `package.json`, `package-lock.json`, `pyproject.toml` and `uv.lock`
  versions with `extension/manifest.json`.
- Directed public support requests to GitHub Issues and added repository
  community health files, CI workflows and release verification.

## [0.1.0] - 2026-12-21

### Added
- Initial public Chrome Web Store release of **Local TTS with Highlighting**.
- Offline on-device speech synthesis with Kokoro (28 US and UK English voices,
  WebGPU with automatic CPU/WASM fallback) after a one-time verified model
  download.
- Synchronized sentence and word highlighting with click-to-seek powered by the
  bundled V2-A word aligner.
- **Read this page** and **Read selection** right-click commands using
  on-demand `activeTab` and `scripting` access.
- **Paste Reader** for pasted text or imported text/Markdown files, with local
  `local-tts.wav` audio export.
- Automatic Play buttons on supported AI chats (ChatGPT, Claude, DeepSeek,
  Gemini, Google AI Studio, Grok on grok.com and X, NotebookLM, OpenEvidence,
  Perplexity), GitHub discussions, Facebook, LinkedIn, Reddit, X, Outlook web
  and YouTube comments, with per-site Blacklist/Whitelist controls.
- Configurable **Reading Choices** for code blocks (Skip, Stop before code,
  Include) and tables, highlight color previews, shortcuts and optional local
  Developer mode diagnostics.

[Unreleased]: https://github.com/adam-narozniak/local-tts-with-highlighting/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/adam-narozniak/local-tts-with-highlighting/releases/tag/v0.1.0
