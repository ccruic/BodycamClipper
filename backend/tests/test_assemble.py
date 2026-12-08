from app.services import assemble


def W(text, s, e, sent=0):
    return {"text": text, "start": s, "end": e, "confidence": 0.9, "sent": sent}


def test_phrase_vote_and_numbering_by_first_appearance():
    words = [W("I", 0.0, 0.2), W("was", 0.25, 0.45), W("there", 0.5, 0.8), W("yesterday.", 0.85, 1.3),
             W("Okay.", 5.0, 5.4, sent=1)]
    diar = {"turns": [(0.0, 0.9, "SPEAKER_07"), (0.9, 3.0, "SPEAKER_02"), (4.8, 6, "SPEAKER_02")],
            "exclusive_turns": None}
    t = assemble.build_transcript("m", "/x.mp4", "en", 10, "fake", words, diar)
    assert [s.speaker for s in t.segments] == ["SPEAKER_07", "SPEAKER_02"]   # no mid-sentence flip
    assert [(s.id, s.name) for s in t.speakers] == [("SPEAKER_07", "Speaker 1"), ("SPEAKER_02", "Speaker 2")]
    assert [w.i for s in t.segments for w in s.words] == [0, 1, 2, 3, 4]


def test_crosstalk_flag_and_blip_filter():
    words = [W("a", 1.0, 1.2), W("b", 2.0, 2.2, sent=1)]
    turns = [(0, 3, "A"), (1.9, 2.5, "B"), (2.95, 3.0, "B")]
    raw = [dict(w) for w in words]
    assemble.assign_speakers(raw, assemble.filter_short_turns(turns, 0.3), assemble.overlap_regions(turns))
    assert [w["crosstalk"] for w in raw] == [False, True]


def test_no_diarization_gives_single_speaker():
    t = assemble.build_transcript("m", "/x.mp4", "en", 5, "fake", [W("hi", 0, 0.3)], None)
    assert len(t.speakers) == 1 and t.segments[0].speaker == "SPEAKER_00"
