from pathlib import Path

from app.services import assemble, exporters


def transcript():
    words = [{"text": t, "start": i * 0.5, "end": i * 0.5 + 0.4, "sent": 0}
             for i, t in enumerate("Hello <there> & welcome to the show.".split())]
    words += [{"text": "Thanks.", "start": 3700, "end": 3700.5, "sent": 1}]
    diar = {"turns": [(0, 10, "A"), (3699, 3701, "B")], "exclusive_turns": None}
    return assemble.build_transcript("m", "/videos/My Interview.mp4", "en", 3710, "fake", words, diar)


def test_timestamp_formats():
    assert exporters.fmt_ts(75.2) == "01:15" and exporters.fmt_ts(3675) == "1:01:15"


def test_text_formats():
    t = transcript()
    txt = exporters.to_txt(t, timestamps=True, speakers=True)
    assert txt.startswith("// BEGIN TRANSCRIPTION //\n\n[00:00] Speaker 1: Hello <there> & welcome")
    assert "[1:01:40] Speaker 2: Thanks." in txt and txt.endswith("Thanks.\n\n// END TRANSCRIPTION //\n")
    import pytest
    for fmt in ("docx", "srt", "vtt"):                 # PDF and TXT only
        with pytest.raises(ValueError):
            exporters.export(t, fmt, Path("x"), timestamps=True, speakers=True)


def test_txt_and_pdf(tmp_path):
    t = transcript()
    d = exporters.export(t, "txt", tmp_path / "out", timestamps=True, speakers=True)
    assert d.suffix == ".txt" and "Speaker 1: Hello <there> & welcome" in d.read_text()
    p = exporters.export(t, "pdf", tmp_path / "out", timestamps=False, speakers=True)
    assert p.read_bytes()[:5] == b"%PDF-" and p.stat().st_size > 1000


def pdf_text(data: bytes) -> bytes:
    """The PDF's page content streams, decompressed (reportlab writes them as ASCII85 + Flate)."""
    import base64
    import re
    import zlib
    out = []
    for m in re.finditer(rb"stream\r?\n(.*?)endstream", data, re.S):
        chunk = m.group(1).strip()
        for dec in (lambda c: zlib.decompress(base64.a85decode(c if c.startswith(b"<~") else b"<~" + c, adobe=True)),
                    zlib.decompress):
            try:
                out.append(dec(chunk))
                break
            except Exception:  # noqa: BLE001
                continue
    return b"\n".join(out)


def test_markers_camera_and_page_footer(tmp_path, monkeypatch):
    """BEGIN/END markers around the transcript, the camera number in bold, "Page X of Y" on every page."""
    from app.services import store
    monkeypatch.setattr(store, "camera", lambda mid: "BWC-1142")
    t = transcript()
    t.segments = t.segments * 60                      # long enough for several pages
    p = exporters.export(t, "pdf", tmp_path / "long", timestamps=True, speakers=True)
    raw = pdf_text(p.read_bytes())
    n = int(raw.split(b"(Page 1 of ")[1].split(b")")[0])
    assert n >= 3 and all(f"(Page {i} of {n})".encode() in raw for i in range(1, n + 1))
    assert b"// BEGIN TRANSCRIPTION //" in raw and b"// END TRANSCRIPTION //" in raw
    import re
    assert re.search(rb"/F2 [\d.]+ Tf[^()]*\(Bodyworn Camera # BWC-1142\)", raw)    # F2 = Helvetica-Bold
    txt = exporters.to_txt(t, timestamps=False, speakers=False)
    assert txt.startswith("Bodyworn Camera # BWC-1142\n\n// BEGIN TRANSCRIPTION //")
