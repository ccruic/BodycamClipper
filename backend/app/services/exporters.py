"""Transcript -> PDF or TXT. Each paragraph: speaker name (bold, colored),
optional timestamp, text."""
from datetime import date
from pathlib import Path
from xml.sax.saxutils import escape

from app.models import Segment, Transcript
from app.services import store


def fmt_ts(seconds: float) -> str:
    """75.2 -> '01:15'; 3675 -> '1:01:15'."""
    s = int(seconds)
    h, rem = divmod(s, 3600)
    m, sec = divmod(rem, 60)
    return f"{h}:{m:02d}:{sec:02d}" if h else f"{m:02d}:{sec:02d}"


def seg_text(seg: Segment) -> str:
    return " ".join(w.text for w in seg.words)


def _names(t: Transcript) -> dict[str, tuple[str, str]]:
    return {s.id: (s.name, s.color) for s in t.speakers}


def _title(t: Transcript) -> str:
    return Path(t.media_path).stem


BEGIN = "// BEGIN TRANSCRIPTION //"
END = "// END TRANSCRIPTION //"


def _camera(t: Transcript) -> str | None:
    """The header line with the video's Bodyworn Camera # (shown in bold), if it has one."""
    cam = store.camera(t.media_id)
    return f"Bodyworn Camera # {cam}" if cam else None


def _meta(t: Transcript) -> str:
    names = ", ".join(s.name for s in t.speakers)
    return f"Duration {fmt_ts(t.duration)} · Speakers: {names} · Exported {date.today().isoformat()}"


def clip_transcript(t: Transcript, start: float, end: float) -> Transcript:
    """The words spoken in [start, end] (by word midpoint), with times shifted so 0 = the clip's start."""
    segs = []
    for seg in t.segments:
        words = [w.model_copy(update={"start": max(0.0, w.start - start), "end": min(end, w.end) - start})
                 for w in seg.words if start <= (w.start + w.end) / 2 <= end]
        if words:
            segs.append(seg.model_copy(update={"start": words[0].start, "end": words[-1].end, "words": words}))
    used = {s.speaker for s in segs}
    return t.model_copy(update={"segments": segs, "duration": end - start,
                                "speakers": [s for s in t.speakers if s.id in used]})


def export_clip_pdf(t: Transcript, start: float, end: float, out: Path) -> Path:
    """The transcript that matches a clip: speakers and timestamps, timed to the clip."""
    c = clip_transcript(t, start, end)
    names = ", ".join(s.name for s in c.speakers) or "none"
    meta = (f"Clip from {Path(t.media_path).name}, {fmt_ts(start)} – {fmt_ts(end)} of the original · "
            f"Times below are from the start of the clip · Speakers: {names} · Exported {date.today().isoformat()}")
    return to_pdf(c, out, timestamps=True, speakers=True, title=out.stem, meta=meta)


def to_pdf(t: Transcript, out: Path, *, timestamps: bool, speakers: bool,
           title: str | None = None, meta: str | None = None) -> Path:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.lib.enums import TA_CENTER
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfgen.canvas import Canvas
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

    class PagedCanvas(Canvas):
        """Draws "Page X of Y" at the bottom of every page once the total is known."""
        def __init__(self, *a, **k):
            super().__init__(*a, **k)
            self._pages = []

        def showPage(self):
            self._pages.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            n = len(self._pages)
            for state in self._pages:
                self.__dict__.update(state)
                self.setFont("Helvetica", 8)
                self.setFillColorRGB(0.53, 0.53, 0.53)
                self.drawCentredString(A4[0] / 2, 1.2 * cm, f"Page {self._pageNumber} of {n}")
                super().showPage()
            super().save()

    styles = getSampleStyleSheet()
    body = styles["BodyText"]
    body.spaceAfter = 6
    mark = ParagraphStyle("marker", parent=body, alignment=TA_CENTER, spaceBefore=4, spaceAfter=10)
    title = title or _title(t)
    story = [Paragraph(escape(title), styles["Title"])]
    cam = _camera(t)
    if cam:
        story.append(Paragraph(f"<b>{escape(cam)}</b>", body))
    story += [Paragraph(f'<font size="8" color="#888888">{escape(meta or _meta(t))}</font>', body),
              Spacer(1, 0.4 * cm), Paragraph(f"<b>{BEGIN}</b>", mark)]
    head = len(story)
    names = _names(t)
    for seg in t.segments:
        parts = []
        if speakers:
            name, color = names.get(seg.speaker, (seg.speaker, "#000000"))
            parts.append(f'<font color="{color}"><b>{escape(name)}</b></font>')
        if timestamps:
            parts.append(f'<font size="8" color="#888888">[{fmt_ts(seg.start)}]</font>')
        parts.append(escape(seg_text(seg)))
        story.append(Paragraph(" ".join(parts), body))
    if len(story) == head:
        story.append(Paragraph('<font color="#888888">Nothing was said in this part.</font>', body))
    story.append(Paragraph(f"<b>{END}</b>", mark))
    SimpleDocTemplate(str(out), pagesize=A4, title=title,
                      leftMargin=2 * cm, rightMargin=2 * cm).build(story, canvasmaker=PagedCanvas)
    return out


def to_txt(t: Transcript, *, timestamps: bool, speakers: bool) -> str:
    names = _names(t)
    lines = []
    for seg in t.segments:
        prefix = (f"[{fmt_ts(seg.start)}] " if timestamps else "") + \
                 (f"{names.get(seg.speaker, (seg.speaker,))[0]}: " if speakers else "")
        lines.append(prefix + seg_text(seg))
    cam = _camera(t)
    return "\n\n".join(([cam] if cam else []) + [BEGIN] + lines + [END]) + "\n"


def export(t: Transcript, fmt: str, out: Path, *, timestamps: bool, speakers: bool) -> Path:
    """PDF or plain text: the only transcript formats the app offers."""
    out = out.with_suffix(f".{fmt}")
    if fmt == "pdf":
        return to_pdf(t, out, timestamps=timestamps, speakers=speakers)
    if fmt == "txt":
        out.write_text(to_txt(t, timestamps=timestamps, speakers=speakers), encoding="utf-8")
        return out
    raise ValueError(f"Unsupported format: {fmt}")
