# Licensing and distribution

## Project license

**Adam Narożniak** licenses the original project code, documentation and
[V2-A word aligner weights](word-aligner.md) under **GPL-3.0-or-later**.
[COPYRIGHT.txt](../COPYRIGHT.txt) contains the grant and warranty disclaimer.
[LICENSE](../LICENSE) contains the unmodified GPL v3 text. `package.json` and
its lockfile carry the same SPDX identifier. Third-party dependencies, models,
voices, quoted fixtures and artwork keep their original terms.

The extension can be distributed free of charge under this license, but recipients
must receive its license rights and the required corresponding source. They may
inspect, modify and redistribute the covered program under the GPL. Minification
is a packaging optimization, not a way to withhold the preferred source form.
See [GPL sections 1, 4–6](https://www.gnu.org/licenses/gpl-3.0.en.html) and the
[GNU licensing guidance](https://www.gnu.org/licenses/gpl-howto.en.html).
Apache-2.0 dependencies can be incorporated into a GPLv3 distribution while their
notices and attribution are preserved; see the
[Apache compatibility explanation](https://apache.org/licenses/GPL-compatibility.html).

## What the build includes

Both the unpacked and minified builds contain `LICENSE.txt`, `COPYRIGHT.txt`,
`THIRD-PARTY-NOTICES.txt`, `SOURCE.txt` and a **License and credits** page reachable
from settings. The collector uses the content script, site plugins and worker
bundle inputs to identify npm packages and includes their license/NOTICE files.
The [supplemental inventory](../scripts/release-licenses/README.md) adds ONNX Runtime's
complete upstream third-party notices, eSpeak/supporting-code attribution, Unicode
data terms and Emscripten/C/C++ runtime notices. Both builds check the reviewed
dependency versions and retained notice hashes. It identifies the downloaded model revision
and the in-memory model modifications. The worker itself carries a prominent
CSP modification notice; existing inline dependency legal comments are retained.

Current bundled package declarations:

| Components | Declared terms |
| --- | --- |
| [`@mozilla/readability` 0.6.0](https://github.com/mozilla/readability/tree/4d5dd0bbe0bfbc44e219dc86865131e79639e30b) | Apache-2.0 with the original Arc90 Inc notice |
| `kokoro-js` 1.2.1, `@huggingface/transformers` 4.3.1, `long` 5.3.2 | Apache-2.0 |
| `phonemizer` 1.2.1 wrapper | Apache-2.0; does not replace embedded eSpeak terms |
| eSpeak NG engine/data embedded in `phonemizer` | GPL-3.0-or-later, [native revision inferred](espeak-provenance.md) |
| `onnxruntime-web` 1.31.0-dev.20260914-8d85527a0 and `onnxruntime-common` 1.30.0 | MIT; upstream third-party notices and supporting runtime license texts are also included |
| `protobufjs` 7.6.6 and its `@protobufjs` helpers | BSD-3-Clause |
| Separately downloaded Kokoro model/voices | Apache-2.0 per the pinned model repository |

The downloaded model identity is owned by `extension/kokoro-assets.mjs`; the
notice generator reads it directly. The
[pinned model card](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/blob/1939ad2a8e416c0acfeecc08a694d14ef25f2231/README.md)
declares Apache-2.0. Neither downloaded weights nor voice binaries are inside the
upload ZIP. Runtime graph edits preserve the cached original bytes and must remain
described when distributing a changed model or a build that applies those edits.

## Bundled word aligner

Both builds copy [the original V2-A weights](../extension/models/word-aligner.onnx)
to `models/word-aligner.onnx`, the path named in the license grant. The
[model card](word-aligner.md) identifies the file and records training sources,
attribution, evaluation and known limitations. The
[inference code](../extension/kokoro-word-aligner.mjs) includes the matching
feature normalization and timing projection.

Training and evaluation are maintained separately. Before publication, identify
the preferred form for modifying V2-A and include it and any required export
scripts in the [corresponding source](#source-access-for-publication).

## Dependency origin and source information

The content script bundles Mozilla Readability locally. The installed
`index.js`, `Readability.js`, `Readability-readerable.js` and `LICENSE.md` match
the Git blobs at the revision recorded by npm for version 0.6.0. Both builds
verify the package's `LICENSE.md` against its reviewed SHA-256 hash and include
the source link in `THIRD-PARTY-NOTICES.txt`.

The extension uses the published `phonemizer@1.2.1` package, supplied by
[xenova/phonemizer.js](https://github.com/xenova/phonemizer.js/tree/6835144b7ee9043129222549c1ed2f6a27216278).
That package supplies the embedded eSpeak engine and data. Local TTS bundles it
with the existing CSP adjustment; it does not maintain a separate native-engine
build or fork.

The [source investigation](espeak-provenance.md#what-remains-uncertain) is
closed for this package version. The release audit records the evidence limit
under `licensing.engineSource`. Keep the inferred revision labelled in
`SOURCE.txt` and the credits.

## Source access for publication

The [public repository](https://github.com/adam-narozniak/local-tts-with-highlighting)
contains the extension source, build scripts, lockfiles and
[build instructions](../README.md#build-from-source). For each published
version, link the matching tag or commit in `SOURCE.txt` and provide any
required dependency source and build materials. Preserve applicable copyright,
license and modification notices.

[GPLv3 sections 1 and 6(d)](https://opensource.org/license/gpl-3.0) require matching
corresponding source and permit it to be hosted by a third party, with clear
directions and continued availability. They do not require a separate fork or
vendored source archives. Attribution and a best-match source link alone do not
establish source completeness or transfer our distribution obligations to the
package publisher. An exact binary hash match is not required; see the
[FSF explanation](https://www.gnu.org/licenses/gpl-faq.html#MustSourceBuildToMatchExactHashOfBinary).
