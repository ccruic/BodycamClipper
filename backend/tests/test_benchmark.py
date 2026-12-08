"""Tests for the benchmark's pure (non-ML) helpers."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import benchmark as b  # noqa: E402


def test_tokens_to_words_joins_subwords_and_punctuation():
    toks = [(" Hel", 0.0, 0.2, 0.9), ("lo", 0.2, 0.4, 0.8), (",", 0.4, 0.45, None),
            (" world", 0.6, 1.0, 0.95), ("▁again", 1.1, 1.4, None)]
    w = b.tokens_to_words(toks)
    assert [x["text"] for x in w] == ["Hello,", "world", "again"]
    assert (w[0]["start"], w[0]["end"], w[0]["confidence"]) == (0.0, 0.45, 0.8)
    assert w[2]["confidence"] is None


def test_overlap_regions_and_union():
    turns = [(0, 10, "A"), (8, 15, "B"), (14, 20, "A"), (30, 35, "B")]
    assert b.overlap_regions(turns) == [(8, 10), (14, 15)]
    assert b.union_length(turns) == 25


def test_assign_speakers_and_segments():
    words = [{"text": t, "start": s, "end": e} for t, s, e in
             [("hi", 0.5, 0.9), ("there", 1.0, 1.4), ("yes", 9.0, 9.3), ("ok", 50, 50.2)]]
    turns = [(0, 5, "SPEAKER_01"), (8.5, 12, "SPEAKER_00")]
    b.assign_speakers(words, turns, [(9.1, 9.2)])
    assert [w["speaker"] for w in words] == ["SPEAKER_01", "SPEAKER_01", "SPEAKER_00", "SPEAKER_00"]
    assert [w["crosstalk"] for w in words] == [False, False, True, False]
    t = b.build_transcript(words, Path("x.mp4"), 60)
    assert [s["name"] for s in t["speakers"]] == ["Speaker 1", "Speaker 2"]  # by first appearance
    assert t["speakers"][0]["id"] == "SPEAKER_01"
    assert len(t["segments"]) == 3  # split on speaker change and on the long pause


def test_phrase_vote_removes_mid_sentence_flip():
    # one sentence; diarization edge wrongly gives the last word to B
    words = [{"text": t, "start": s, "end": e, "sent": 0} for t, s, e in
             [("I", 0.0, 0.2), ("was", 0.25, 0.45), ("there", 0.5, 0.8), ("yesterday", 0.85, 1.3)]]
    turns = [(0.0, 0.9, "A"), (0.9, 3.0, "B")]
    b.assign_speakers(words, turns, [])
    assert words[-1]["speaker"] == "B"           # per-word: flip
    b.vote_speakers(words, turns)
    assert {w["speaker"] for w in words} == {"A"}  # per-phrase: consistent


def test_phrase_groups_split_on_sentence_and_pause():
    words = [{"start": 0, "end": 1, "sent": 0}, {"start": 1.1, "end": 2, "sent": 0},
             {"start": 3.0, "end": 3.5, "sent": 0}, {"start": 3.6, "end": 4, "sent": 1}]
    assert [len(g) for g in b.phrase_groups(words)] == [2, 1, 1]


def test_filter_short_turns():
    assert b.filter_short_turns([(0, 5, "A"), (5, 5.1, "B")], 0.3) == [(0, 5, "A")]
