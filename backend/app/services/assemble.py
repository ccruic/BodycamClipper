"""Merge ASR words + diarization turns into the final Transcript.
Matching rules were tuned on the benchmark: exclusive turns, drop blips
shorter than MIN_TURN_S, then a phrase-level majority vote."""
import bisect

import numpy as np

from app import config
from app.models import Segment, Speaker, Transcript, Word

PALETTE = ["#4F7CFF", "#E5484D", "#30A46C", "#F5A524", "#8E4EC6", "#12A594", "#D6409F", "#7C6F64"]
Turn = tuple[float, float, str]


def overlap_regions(turns: list[Turn]) -> list[tuple[float, float]]:
    """Time ranges where 2+ speakers talk at once (crosstalk)."""
    events = sorted([(s, 1) for s, _, _ in turns] + [(e, -1) for _, e, _ in turns])
    regions, active, start = [], 0, 0.0
    for t, d in events:
        if active < 2 <= active + d:
            start = t
        elif active >= 2 > active + d and t > start:
            regions.append((start, t))
        active += d
    return regions


def filter_short_turns(turns: list[Turn], min_turn: float) -> list[Turn]:
    kept = [t for t in turns if t[1] - t[0] >= min_turn]
    return kept or turns


def assign_speakers(words: list[dict], turns: list[Turn], crosstalk: list[tuple[float, float]]) -> None:
    """Each word -> speaker with most time overlap (nearest turn if none); flag crosstalk."""
    ct_starts = [r[0] for r in crosstalk]
    if turns:
        starts = np.array([t[0] for t in turns])
        ends = np.array([t[1] for t in turns])
        labels = [t[2] for t in turns]
    for w in words:
        if turns:
            ov = np.minimum(ends, w["end"]) - np.maximum(starts, w["start"])
            k = int(np.argmax(ov))
            if ov[k] <= 0:
                k = int(np.argmin(np.maximum(starts - w["end"], w["start"] - ends)))
            w["speaker"] = labels[k]
        else:
            w["speaker"] = "SPEAKER_00"
        mid = (w["start"] + w["end"]) / 2
        j = bisect.bisect_right(ct_starts, mid) - 1
        w["crosstalk"] = bool(j >= 0 and crosstalk[j][1] > mid)


def phrase_groups(words: list[dict], max_gap: float) -> list[list[dict]]:
    groups: list[list[dict]] = []
    for w in words:
        g = groups[-1] if groups else None
        if (g and w.get("sent") is not None and w.get("sent") == g[-1].get("sent")
                and w["start"] - g[-1]["end"] <= max_gap):
            g.append(w)
        else:
            groups.append([w])
    return groups


def vote_speakers(words: list[dict], turns: list[Turn], max_gap: float) -> None:
    """Phrase-level majority vote, removing mid-sentence speaker flips at turn edges."""
    if not turns:
        return
    starts = np.array([t[0] for t in turns])
    ends = np.array([t[1] for t in turns])
    labels = np.array([t[2] for t in turns])
    for g in phrase_groups(words, max_gap):
        score: dict[str, float] = {}
        for w in g:
            ov = np.clip(np.minimum(ends, w["end"]) - np.maximum(starts, w["start"]), 0, None)
            for lab in set(labels[ov > 0].tolist()):
                score[lab] = score.get(lab, 0.0) + float(ov[labels == lab].sum())
        if score:
            winner = max(score, key=score.get)
            for w in g:
                w["speaker"] = winner


def segments_from_words(words: list[Word], gap: float | None = None) -> list[Segment]:
    """Split into segments on speaker change or pauses longer than `gap`."""
    gap = config.SEGMENT_GAP_S if gap is None else gap
    segs: list[Segment] = []
    for w in words:
        prev = segs[-1] if segs else None
        if prev and prev.speaker == w.speaker and w.start - prev.end <= gap:
            prev.words.append(w)
            prev.end = w.end
        else:
            segs.append(Segment(id=len(segs), start=w.start, end=w.end, speaker=w.speaker, words=[w]))
    return segs


def to_words(raw: list[dict]) -> list[Word]:
    return [Word(i=i, text=w["text"], start=w["start"], end=w["end"],
                 confidence=w.get("confidence"), speaker=w.get("speaker", ""),
                 crosstalk=w.get("crosstalk", False)) for i, w in enumerate(raw)]


def build_transcript(media_id: str, media_path: str, language: str, duration: float, engine: str,
                     raw_words: list[dict], diar: dict | None) -> Transcript:
    raw = [dict(w) for w in sorted(raw_words, key=lambda w: w["start"])]
    if diar and diar.get("turns"):
        turns = [tuple(t) for t in diar["turns"]]
        match = filter_short_turns([tuple(t) for t in (diar.get("exclusive_turns") or turns)],
                                   config.MIN_TURN_S)
        assign_speakers(raw, match, overlap_regions(turns))
        vote_speakers(raw, match, config.PHRASE_GAP_S)
    else:
        assign_speakers(raw, [], [])
    words = to_words(raw)
    order: list[str] = []
    for w in words:
        if w.speaker not in order:
            order.append(w.speaker)
    speakers = [Speaker(id=sid, name=f"Speaker {n + 1}", color=PALETTE[n % len(PALETTE)])
                for n, sid in enumerate(order)]
    return Transcript(media_id=media_id, media_path=media_path, language=language,
                      duration=duration, engine=engine, speakers=speakers,
                      segments=segments_from_words(words))
