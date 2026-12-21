"""Audit played audio against a source transcript. ASR provides provisional landmarks."""
import argparse
import difflib
import hashlib
import json
import re
import subprocess
from pathlib import Path

def tokens(text, numerals):
    # Split compounds on both sides. A numeric separator printed by ASR does
    # not establish that the range connector was actually spoken.
    pieces = re.findall(r"[^\W_]+(?:'[^\W_]+)*", text.casefold().replace("’", "'"))
    return [part for piece in pieces for part in numerals.get(piece, piece).split()]


def matched_indexes(left, right):
    matcher = difflib.SequenceMatcher(None, left, right, autojunk=False)
    return {a + i: b + i for a, b, size in matcher.get_matching_blocks() for i in range(size)}


def audit(expected_words, forms, numerals, heard):
    expected, by_word = [], []
    for word in expected_words:
        parts = tokens(forms.get(word, word), numerals)
        by_word.append(range(len(expected), len(expected) + len(parts)))
        expected.extend(parts)
    observed, recordings = [], []
    for i, word in enumerate(heard):
        parts = tokens(word["text"], numerals)
        observed.extend(parts)
        recordings.extend([i] * len(parts))
    matches = matched_indexes(expected, observed)
    used = set(matches.values())
    extra = [dict(token=part, **heard[recordings[i]]) for i, part in enumerate(observed) if i not in used]
    rows = []
    for index, positions in enumerate(by_word):
        aligned = [heard[recordings[matches[i]]] for i in positions if i in matches]
        missing = [expected[i] for i in positions if i not in matches]
        row = dict(word=index, text=expected_words[index], missing=missing)
        if aligned:
            row.update(chunk=aligned[0]["chunk"], referenceMs=aligned[0]["startMs"],
                       endMs=aligned[-1]["endMs"], confidence=min(w["confidence"] for w in aligned))
        row["status"] = ("unmatched" if not aligned else "crossChunk" if aligned[0]["chunk"] != aligned[-1]["chunk"] else
                         "partial" if missing else
                         "lowConfidence" if row["confidence"] < 0.75 else "matched")
        rows.append(row)
    return rows, extra


def audit_recordings(expected, forms, numerals, clips, recordings, transcript):
    # Fit blind transcripts only to the source occurrences assigned to that WAV.
    # A repeated word in the next recording cannot supply a missing word here.
    rows, extras = [], []
    for clip in clips:
        first = len(rows)
        limit = first + len(clip["words"])
        if not clip["words"] or [w["index"] for w in clip["words"]] != list(range(first, limit)):
            raise ValueError("Acoustic reference needs a contiguous source word plan for each recording")
        local, extra = audit(expected[first:limit], forms, numerals, recordings[clip["audio"]][transcript])
        for row in local:
            row["word"] += first
        rows.extend(local)
        extras.extend(extra)
    if len(rows) != len(expected):
        raise ValueError("Acoustic reference needs a recording for every source word")
    return rows, extras


def load_ctc(model_name):
    import torch
    from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor
    torch.set_num_threads(2)
    processor = Wav2Vec2Processor.from_pretrained(model_name)
    model = Wav2Vec2ForCTC.from_pretrained(model_name).eval()
    frame_ms = 1000 * model.config.inputs_to_logits_ratio / 16000

    def recognize(samples, start_ms, clip):
        inputs = processor(samples, return_tensors="pt", sampling_rate=16000)
        with torch.inference_mode():
            logits = model(inputs.input_values).logits[0]
            ids = logits.argmax(-1)
            peaks = logits.softmax(-1).amax(-1)
        result = []
        for w in processor.decode(ids, output_word_offsets=True).word_offsets:
            start, end = int(w["start_offset"]), int(w["end_offset"])
            letters = ids[start:end] != model.config.pad_token_id
            confidence = peaks[start:end][letters].mean().item() if letters.any() else 0
            result.append(dict(text=w["word"], chunk=clip, startMs=start_ms + frame_ms * start,
                               endMs=start_ms + frame_ms * end, confidence=confidence))
        return result
    return recognize


def speech_intervals(rows, recordings, corroboration=None):
    intervals = []
    for r in rows:
        if r["status"] != "matched":
            continue
        start, end = r["referenceMs"], r["endMs"]
        if corroboration is not None:
            other = corroboration[r["word"]]
            if other["status"] != "matched" or other["chunk"] != r["chunk"]:
                continue
            start, end = max(start, other["referenceMs"]), min(end, other["endMs"])
        rec = recordings[r["chunk"]]
        start, end = max(start, rec["startMs"]), min(end, rec["endMs"])
        if end > start:
            intervals.append(dict(word=r["word"], text=r["text"], chunk=rec["chunk"], audio=rec["audio"],
                                  wavSha256=rec["sha256"], startMs=start, endMs=end))
    return intervals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path, help="Completed eval:highlights directory with --save-audio")
    parser.add_argument("--reference", type=Path, help="Independent fixture with transcribed sentences")
    parser.add_argument("--model", default="small.en")
    parser.add_argument("--ctc-model", help="Cross-check matching word intervals with a second acoustic model")
    args = parser.parse_args()
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio

    def read(name):
        return json.loads((args.run / name).read_text())

    trace, report = read("trace.json"), read("report.json")
    if trace["version"] != 3 or not trace["completed"] or len(report["runs"]) != 1:
        parser.error("Acoustic benchmark requires an uninterrupted recorded traversal of the fixture")
    reference = json.loads((args.reference or args.run / "reference.json").read_text())
    expected = [word for sentence in reference["sentences"] for word in sentence.split()]
    display = [w["text"] for w in read("audio/words.json")]
    if expected != display:
        parser.error("Independent source words differ from the rendered document. Inspect the source-stage failure.")
    forms, numerals = reference.get("spokenForms", {}), reference.get("numerals", {})
    model = WhisperModel(args.model, device="cpu", compute_type="int8", cpu_threads=4)
    recognize_ctc = load_ctc(args.ctc_model) if args.ctc_model else None
    recordings = {}
    for clip in report["clips"]:
        i = clip["audio"]
        path = args.run / "audio" / f"{i}.wav"
        playing = [e["mediaMs"] for e in clip["playbackEvents"] if e["action"] == "playing"]
        ended = [e["mediaMs"] for e in clip["playbackEvents"] if e["action"] == "ended"]
        if len(playing) != 1 or len(ended) != 1 or ended[0] <= playing[0]:
            parser.error(f"Cannot establish an uninterrupted played interval for recording {i}")
        start, end = playing[0], ended[0]
        samples = decode_audio(str(path), sampling_rate=16000)[round(start * 16):round(end * 16)]
        segments, _ = model.transcribe(samples, language="en", word_timestamps=True, beam_size=3,
                                       condition_on_previous_text=False, vad_filter=False)
        items = [dict(text=w.word.strip(), chunk=i, startMs=start + w.start * 1000,
                      endMs=start + w.end * 1000, confidence=w.probability)
                 for segment in segments for w in segment.words or []]
        recordings[i] = dict(audio=i, chunk=clip["chunk"], startMs=start, endMs=end,
                             sha256=hashlib.sha256(path.read_bytes()).hexdigest(), heard=items)
        if recognize_ctc:
            recordings[i]["ctcHeard"] = recognize_ctc(samples, start, i)

    rows, extra = audit_recordings(expected, forms, numerals, report["clips"], recordings, "heard")
    labels = dict(sourceSha256=trace["sha256"], model=args.model, words=rows, extra=extra,
                  recordings=list(recordings.values()), intervals=speech_intervals(rows, recordings))
    if recognize_ctc:
        ctc_rows, ctc_extra = audit_recordings(expected, forms, numerals, report["clips"], recordings, "ctcHeard")
        labels.update(ctcModel=args.ctc_model, ctcWords=ctc_rows, ctcExtra=ctc_extra,
                      consensus=speech_intervals(rows, recordings, ctc_rows))
    target = args.run / "speech-reference.json"
    target.write_text(json.dumps(labels, indent=2))
    scorer = Path(__file__).with_name("score-listening-labels.mjs")
    with (args.run / "acoustic.json").open("w") as output:
        scored = subprocess.run(["node", str(scorer), str(args.run), str(target),
                                 "--csv", str(args.run / "word-audit.csv")], stdout=output)
    if scored.returncode not in (0, 2):
        raise SystemExit(scored.returncode)
    print(json.dumps(read("acoustic.json")["summary"], indent=2))
    raise SystemExit(scored.returncode)


if __name__ == "__main__":
    main()
