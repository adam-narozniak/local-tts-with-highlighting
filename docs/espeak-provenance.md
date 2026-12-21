# Phonemizer dependency source record

**Investigation closed for `phonemizer@1.2.1`.** Keep the published package
and the inferred source references below. Revisit this record if the dependency
changes or the publisher provides new evidence, for example in
[upstream issue 8](https://github.com/xenova/phonemizer.js/issues/8).

The extension uses the published `phonemizer@1.2.1` package, including the eSpeak
engine/data supplied by its publisher. `npm ci` installs the locked package;
normal builds bundle it and apply the existing Chrome CSP adjustment. There is
no locally maintained engine fork, native compilation step or vendored source
archive.

## Verified package identity

- Publisher: [xenova/phonemizer.js](https://github.com/xenova/phonemizer.js).
- Package source commit: [`6835144b7ee9043129222549c1ed2f6a27216278`](https://github.com/xenova/phonemizer.js/tree/6835144b7ee9043129222549c1ed2f6a27216278).
- Published package: [phonemizer 1.2.1](https://registry.npmjs.org/phonemizer/-/phonemizer-1.2.1.tgz); `package-lock.json` pins its integrity.
- Published `dist/phonemizer.js` SHA-256: `193481f474f7c1ea81df3195d18b45df8ef7254dbdccb3f193d60215c4897bec`.

At that commit, the wrapper imports a generated `espeakng.worker.js` and the
repository includes compiled engine data. Its Rollup command bundles JavaScript;
it does not document the native engine's complete source/build recipe.

## Best matching original sources

| Component | Source reference | Basis and limit |
| --- | --- | --- |
| eSpeak NG engine/data | [`b774a8fd712e2b43510c1cb6c2b8cd3f22fe0a86`](https://github.com/espeak-ng/espeak-ng/tree/b774a8fd712e2b43510c1cb6c2b8cd3f22fe0a86) | A reconstruction reproduced all 333 embedded data files. This is our best matching source candidate, not a publisher-confirmed engine revision. |
| Emscripten runtime | [3.1.30, `cfe2bdfe2692457cb5f5770672f6e5ccb3ffc2f2`](https://github.com/emscripten-core/emscripten/tree/cfe2bdfe2692457cb5f5770672f6e5ccb3ffc2f2) | Version 3.1.30 appears in the supplied engine and built a working comparison. The complete original build settings remain unverified. |

## What remains uncertain

The 333 matching files cover the engine's **data**. The C++ binding in the
candidate source uses phoneme mode 8194. We reconstructed a change to mode 130
to match the supplied worker. With that change, all 40 English comparisons
matched (20 inputs in both `en-us` and `en`).

Those checks cover only the tested behavior. The publisher has not confirmed
the native revision, the full set of patches or the original build settings.
Other differences could remain in untested paths. Rebuilding the extension
from the lockfile reuses the compiled worker, so identical extension files
cannot settle that question.

## Notices and source access

`SOURCE.txt` and the third-party credits identify the package publisher and label
the inferred source references. Original licence texts and attribution are
retained in `scripts/release-licenses/` and included in both extension builds.

This record does not certify complete corresponding source. Public source access
and the limits of the current evidence are recorded in [licensing.md](licensing.md).
