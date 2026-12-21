# Local TTS V2-A word aligner

V2-A helps the reader highlight a word as you hear it. Clicking the word
should play its first consonant, even when the highlight looks better a few
milliseconds later. The model estimates those two times separately.

- **Model** · [word-aligner.onnx](../extension/models/word-aligner.onnx), 326,703 bytes
- **SHA-256** · `0706a4bcf164fba7d87ce3e632a6b42a58d2a4c655146d4021cba61fb2d79947`
- **Weights license** · [GPL-3.0-or-later](../LICENSE) under the [project grant](../COPYRIGHT.txt).

## How it works

The [reader](../extension/kokoro-word-aligner.mjs) starts with Kokoro's word
boundaries. For each word it samples a 200 ms window of audio, pitch and energy
at 5 ms intervals. A one-dimensional convolutional network combines these
features with nearby tokens and durations. A bidirectional gated recurrent unit
(GRU) uses the surrounding words to refine the timing.

The model returns three values in milliseconds per word. They adjust the seek
point, delay the highlight relative to that point and adjust the word end.
The reader keeps highlights in order and falls back to native timing if
refinement fails. Inference runs locally in WebAssembly.

## Training and attribution

Training used 2,902 English utterances synthesized at 1× with 20
[Kokoro voices](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231).
The corpus combined project prose, generated sentences and examples from
[OpenAssistant OASST1](https://huggingface.co/datasets/OpenAssistant/oasst1)
and [WikiText-103](https://huggingface.co/datasets/Salesforce/wikitext).

Word boundaries came from BFA 2.2 with [CUPE-3-en](https://huggingface.co/Tabahi/CUPE-3-en)
(ph66), [FuseAlign](https://huggingface.co/Zyphra/fusealign) and
[Montreal Forced Aligner](https://montreal-forced-aligner.readthedocs.io/) 3.4.1
(`english_us_arpa`). Each word required at least two estimates. Median
boundaries supplied the timing targets, with less weight given to larger
disagreements. Vowel onset and audio energy helped set highlight targets.
The final model learned from those targets and the averaged predictions of
three independently initialized models. The labeling tools and their weights
stay outside the extension.

## Evaluation and limitations

We processed 615 held-out synthetic utterances with the shipped ONNX model
and reader timing code in WebAssembly. Timing columns report mean absolute
error per word against the generated target, in milliseconds. Native timing
uses Kokoro's word start for both actions.

| Test voices | Words | Native seek | V2-A seek | Native highlight | V2-A highlight |
|---|---:|---:|---:|---:|---:|
| 20 used in training | 3,343 | 18.8 | 6.4 | 19.9 | 6.9 |
| 4 held out from training | 3,125 | 18.5 | 6.6 | 19.4 | 7.5 |

These errors measure agreement with automatic labels. They do not measure
screen latency or listener preference. The model relies on Kokoro's internal
signals and has only been evaluated on synthetic English speech.

In the original training run, a cache reader misinterpreted the order of pitch,
energy and style data for 882 training utterances. The shipped weights predate
the fix. Playback and the evaluation above read pitch and energy directly from
the synthesis tracks. The effect of retraining with corrected inputs is unknown.
