import importlib.util
import unittest
from pathlib import Path

script = Path(__file__).resolve().parents[2] / "scripts/benchmark-highlight-audio.py"
spec = importlib.util.spec_from_file_location("benchmark_highlight_audio", script)
bench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bench)


class SourceTranscriptTests(unittest.TestCase):
    def test_a_repeated_word_cannot_borrow_speech_from_another_wav(self):
        clips = [dict(audio=0, words=[dict(index=0)]), dict(audio=1, words=[dict(index=1)])]
        rec = {0: dict(heard=[]), 1: dict(heard=[dict(chunk=1, text="and", startMs=5, endMs=45, confidence=1)])}
        rows, extra = bench.audit_recordings(["and", "and"], {}, {}, clips, rec, "heard")
        self.assertEqual([(r["word"], r["status"]) for r in rows], [(0, "unmatched"), (1, "matched")])
        self.assertEqual(extra, [])

    def test_corroborated_speech_uses_only_intersecting_independent_intervals(self):
        def row(i, start, end):
            return dict(word=i, text="a", status="matched", chunk=0, referenceMs=start, endMs=end)
        rec = {0: dict(audio=0, chunk=0, startMs=100, endMs=1000, sha256="wav")}
        labels = bench.speech_intervals([row(0, 80, 150), row(1, 200, 250)],
                                        rec, [row(0, 90, 200), row(1, 255, 290)])
        self.assertEqual([(r["word"], r["startMs"], r["endMs"]) for r in labels], [(0, 100, 150)])

    def test_extra_word_missing_range_connector_and_low_confidence_are_preserved(self):
        observed = [
            dict(chunk=0, text=text, startMs=i * 100, endMs=(i + 1) * 100,
                 confidence=0.5 if text == "Kevin" else 0.99)
            for i, text in enumerate(["Backslash", "Kevin", "Huo", "233,", "270.", "one", "legged"])
        ]
        expected = ["Kevin", "Huo", "233–270", "one-legged", "man"]
        rows, extra = bench.audit(expected, {"233–270": "233 to 270"}, {}, observed)
        self.assertEqual([r["status"] for r in rows], ["lowConfidence", "matched", "partial", "matched", "unmatched"])
        self.assertEqual(rows[2]["missing"], ["to"])
        self.assertEqual(rows[3]["referenceMs"], 500)
        self.assertEqual([r["token"] for r in extra], ["backslash"])


if __name__ == "__main__":
    unittest.main()
