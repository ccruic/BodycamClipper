"""Clip export with ffmpeg: video with its sound (.mp4), or audio only (.m4a/.wav/.mp3)."""
import functools
import subprocess
from pathlib import Path
from typing import Literal

from app import config

Mode = Literal["fast", "precise"]
AudioFormat = Literal["m4a", "wav", "mp3"]

# Hardware encoders first (fast), libx264 always works.
_CANDIDATES = ["h264_videotoolbox", "h264_nvenc", "h264_qsv", "h264_amf", "libx264"]
_AUDIO_CODEC = {"m4a": ["-c:a", "aac", "-b:a", "192k"],
                "wav": ["-c:a", "pcm_s16le"],
                "mp3": ["-c:a", "libmp3lame", "-q:a", "2"]}


@functools.cache
def pick_h264_encoder() -> str:
    """First encoder that actually works on this machine (being listed isn't enough:
    nvenc is listed even without an NVIDIA GPU). Tested once per engine run."""
    for enc in _CANDIDATES:
        r = subprocess.run(
            [config.FFMPEG_BIN, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.2",
             "-c:v", enc, "-f", "null", "-"], capture_output=True)
        if r.returncode == 0:
            return enc
    return "libx264"


def _video_args(enc: str) -> list[str]:
    if enc == "libx264":
        return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"]
    return ["-c:v", enc, "-b:v", "8M", "-pix_fmt", "yuv420p"]


def _run(cmd: list[str]) -> None:
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {r.stderr.strip()[-500:]}")


def cut_video(src: Path, start: float, end: float, out: Path, mode: Mode) -> Path:
    base = [config.FFMPEG_BIN, "-y", "-v", "error", "-ss", f"{start:.3f}", "-i", str(src),
            "-t", f"{end - start:.3f}", "-map", "0:v:0", "-map", "0:a:0?"]
    if mode == "fast":   # stream copy: instant, starts on the nearest keyframe
        cmd = base + ["-c", "copy", "-avoid_negative_ts", "make_zero"]
    else:                # re-encode: frame-accurate
        cmd = base + _video_args(pick_h264_encoder()) + _AUDIO_CODEC["m4a"]
    _run(cmd + ["-movflags", "+faststart", str(out)])
    return out


def cut_audio(src: Path, start: float, end: float, out: Path, fmt: AudioFormat) -> Path:
    _run([config.FFMPEG_BIN, "-y", "-v", "error", "-ss", f"{start:.3f}", "-i", str(src),
          "-t", f"{end - start:.3f}", "-vn", "-map", "0:a:0", *_AUDIO_CODEC[fmt], str(out)])
    return out


def clip_range(start: float, end: float, duration: float, padding: float | None) -> tuple[float, float]:
    """The part of the file a clip actually covers: the selection plus padding, inside the file."""
    pad = config.CLIP_PADDING_S if padding is None else padding
    s, e = max(0.0, start - pad), min(duration or end + pad, end + pad)
    if e <= s:
        raise ValueError("Empty clip range")
    return s, e


def export(src: Path, start: float, end: float, duration: float, out_path: Path,
           kind: str, mode: Mode, audio_format: AudioFormat, padding: float | None) -> list[Path]:
    s, e = clip_range(start, end, duration, padding)
    stem = out_path.with_suffix("")
    files = []
    if kind == "video":
        files.append(cut_video(src, s, e, stem.with_suffix(".mp4"), mode))
    else:
        files.append(cut_audio(src, s, e, stem.with_suffix(f".{audio_format}"), audio_format))
    return files
