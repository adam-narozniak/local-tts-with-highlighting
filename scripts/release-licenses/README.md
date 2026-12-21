# Runtime legal materials

`scripts/extension-licenses.js` generates legal files for both development and
release builds from actual bundled dependency inputs. See the [project
grant](../../COPYRIGHT.txt) for the scope of the [license](../../LICENSE),
including the V2-A word aligner weights. Settings links to the generated
license and credits page.

## Retained notice inventory

`manifest.json` owns the reviewed npm versions, section descriptions, upstream
source URLs and SHA-256 hashes. The collector includes notices for packages used
by the content script, site plugins and worker. A package's `licenseHashes` pins
files supplied by npm directly, so the repository needs no duplicate copy.
An unreviewed version or a missing or altered pinned notice stops packaging.
Shared notice texts appear once in the generated file, with references from other
components. Builds do not fetch legal files from the network.

| Files | Scope and evidence |
| --- | --- |
| `@mozilla/readability/LICENSE.md` | Arc90 Inc copyright and Apache-2.0 notice from the installed package, verified against the [Mozilla source revision](https://github.com/mozilla/readability/blob/4d5dd0bbe0bfbc44e219dc86865131e79639e30b/LICENSE.md) recorded by npm. |
| `onnxruntime-LICENSE.txt`, `onnxruntime-ThirdPartyNotices.txt` | Original Microsoft license and complete upstream notice collection at commit `8d85527a010e294a26b274749f74294b2a32cec5`, identified by the installed ONNX Runtime Web version. The common JavaScript API uses the Microsoft MIT license too. |
| `espeak-ng-COPYING.txt`, `espeak-ng-ATTRIBUTION.txt`, `unicode-COPYING.txt` | GPL text, copyright lines from the engine/bindings/UCD Tools/speechPlayer/data, and the complete Unicode data notice from the researched eSpeak source candidate `b774a8fd712e2b43510c1cb6c2b8cd3f22fe0a86`. Attribution extraction retains original wording and source paths. |
| `emscripten-LICENSE.txt`, `musl-COPYRIGHT.txt`, `llvm-*-LICENSE.txt` | Emscripten, musl, compiler-rt, libc++, libc++abi and libunwind notices for eSpeak's 3.1.30 toolchain fingerprint and ONNX's 4.0.23 build pipeline; LLVM libc is additionally covered for 4.0.23. Shared files are byte-identical across those revisions. |
| `runtime-source-NOTICES.txt` | Original license comment blocks from portable musl source files, including the math/regex/qsort notices referenced by musl's COPYRIGHT, plus dlmalloc's attribution excerpt. Identical blocks are grouped with their source paths and toolchain versions; source bytes were checked against pinned Git tree blobs. |

The [pinned ONNX WASM build pipeline](https://github.com/microsoft/onnxruntime/blob/8d85527a010e294a26b274749f74294b2a32cec5/tools/ci_build/github/azure-pipelines/templates/linux-wasm-ci.yml)
selects Emscripten 4.0.23 and produces the `asyncify` artifacts copied by our build.
The Emscripten source revisions are `cfe2bdfe2692457cb5f5770672f6e5ccb3ffc2f2`
(3.1.30) and `7a5d93b50f6a3a35e85a0d2fc9e667b8498e6aed` (4.0.23).
Copied ONNX/Emscripten files were checked against upstream Git blob identities;
the manifest hashes protect the retained bytes during subsequent builds.
For source-comment extraction, use the pinned Emscripten archives. Inspect initial
C/C++ comment prefixes under `system/lib/libc/musl/src/`, excluding native-architecture
subdirectories. Retain complete comment blocks containing copyright, permission,
license, redistribution, public-domain or warranty text, and group identical blocks
with their paths. Preserve the dlmalloc attribution preceding its Quickstart section.
This supplements, rather than replaces, the complete top-level notice files.

Retain the complete upstream ONNX collection rather than guessing which notices
for shared kernels can be pruned. It also covers optional/native components absent
from this extension. The generated introduction makes that scope explicit: those
component-specific terms do not impose extra restrictions on the extension as a
whole. The supporting runtime notice sets likewise include optional portions;
their inclusion is not a claim that every corresponding object was linked.

The engine/data are supplied by the published phonemizer package. These notices
retain the identified third-party credits; the eSpeak source revision is labelled
as a best match inferred by Local TTS. The
[dependency source record](../../docs/espeak-provenance.md) states that evidence
and its limits. There is no separate engine build to maintain in this repository.

## Updating dependencies

When a reviewed npm version changes, inspect its upstream source and embedded
runtime versions, replace affected notice files from pinned sources, and update
`manifest.json`. Preserve complete license texts, original attribution and source
URLs. Recompute file hashes only after reviewing the changes. Run
`npm run test:tooling` to
check omission/tampering/version failures and the actual release ZIP contents.

`SOURCE.txt` identifies the package publisher and explains which eSpeak source
references are inferred. See [the licensing notes](../../docs/licensing.md)
for source access at release.
