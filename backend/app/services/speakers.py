"""Speaker edits: rename, recolor, merge, reassign a word range, create."""
from app.models import Speaker, SpeakerPatch, Transcript
from app.services.assemble import PALETTE, segments_from_words


class SpeakerEditError(ValueError):
    pass


def apply(t: Transcript, p: SpeakerPatch) -> Transcript:
    by_id = {s.id: s for s in t.speakers}
    words = [w for seg in t.segments for w in seg.words]

    def need(sid: str | None) -> Speaker:
        if not sid or sid not in by_id:
            raise SpeakerEditError(f"Unknown speaker: {sid}")
        return by_id[sid]

    if p.op == "rename":
        if not p.name or not p.name.strip():
            raise SpeakerEditError("Name is required")
        need(p.speaker_id).name = p.name.strip()
    elif p.op == "recolor":
        if not p.color:
            raise SpeakerEditError("Color is required")
        need(p.speaker_id).color = p.color
    elif p.op == "create":
        n = 1
        while f"SPEAKER_U{n:02d}" in by_id:
            n += 1
        new = Speaker(id=f"SPEAKER_U{n:02d}", name=(p.name or f"Speaker {len(by_id) + 1}").strip(),
                      color=p.color or PALETTE[len(by_id) % len(PALETTE)])
        t.speakers.append(new)
        if p.word_range:  # create and assign in one step
            _reassign(words, p.word_range, new.id)
    elif p.op == "reassign":
        need(p.speaker_id)
        if not p.word_range:
            raise SpeakerEditError("word_range is required")
        _reassign(words, p.word_range, p.speaker_id)
    elif p.op == "merge":
        need(p.speaker_id)
        need(p.into_speaker_id)
        if p.speaker_id == p.into_speaker_id:
            raise SpeakerEditError("Cannot merge a speaker into itself")
        for w in words:
            if w.speaker == p.speaker_id:
                w.speaker = p.into_speaker_id
        t.speakers = [s for s in t.speakers if s.id != p.speaker_id]

    t.segments = segments_from_words(words)
    used = {w.speaker for w in words}
    # keep speakers that still have words, plus any just created
    t.speakers = [s for s in t.speakers if s.id in used or (p.op == "create" and s.id.startswith("SPEAKER_U"))]
    return t


def _reassign(words, word_range: tuple[int, int], sid: str) -> None:
    a, b = sorted(word_range)
    if a < 0 or b >= len(words):
        raise SpeakerEditError("word_range out of bounds")
    for w in words[a: b + 1]:
        w.speaker = sid
