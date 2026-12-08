import pytest

from app.models import SpeakerPatch
from app.services import assemble
from app.services.speakers import SpeakerEditError, apply


def transcript():
    words = [{"text": f"w{i}", "start": i, "end": i + 0.5, "sent": i // 3} for i in range(9)]
    diar = {"turns": [(0, 3, "A"), (3, 6, "B"), (6, 9, "A")], "exclusive_turns": None}
    return assemble.build_transcript("m", "/x.mp4", "en", 9, "fake", words, diar)


def test_rename_and_merge():
    t = apply(transcript(), SpeakerPatch(op="rename", speaker_id="A", name=" Officer "))
    assert t.speakers[0].name == "Officer"
    t = apply(t, SpeakerPatch(op="merge", speaker_id="B", into_speaker_id="A"))
    assert [s.id for s in t.speakers] == ["A"] and len(t.segments) == 1


def test_reassign_and_create():
    t = apply(transcript(), SpeakerPatch(op="reassign", speaker_id="B", word_range=(0, 2)))
    assert [s.speaker for s in t.segments] == ["B", "A"]
    assert [s.id for s in t.speakers] == ["B", "A"] or {s.id for s in t.speakers} == {"A", "B"}
    t = apply(t, SpeakerPatch(op="create", name="Bystander", word_range=(8, 8)))
    assert t.segments[-1].speaker == "SPEAKER_U01"
    assert any(s.name == "Bystander" for s in t.speakers)


def test_errors():
    with pytest.raises(SpeakerEditError):
        apply(transcript(), SpeakerPatch(op="rename", speaker_id="nope", name="x"))
    with pytest.raises(SpeakerEditError):
        apply(transcript(), SpeakerPatch(op="reassign", speaker_id="A", word_range=(0, 99)))
