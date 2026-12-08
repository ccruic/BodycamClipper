"""ffmpeg / ffprobe helpers."""
import hashlib
import json
import subprocess
import wave
from pathlib import Path

import numpy as np

from app import config
from app.models import MediaInfo


class MediaError(Exception):
    pass


def media_id_for(path: Path) -> str:
    """Stable id from path + size + mtime, so re-opening a file finds its earlier transcript."""
    st = path.stat()
    key = f"{path.resolve()}|{st.st_size}|{st.st_mtime_ns}"
    return hashlib.sha1(key.encode()).hexdigest()[:16]


def probe(path: Path) -> MediaInfo:
    try:
        out = subprocess.run(
            [config.FFPROBE_BIN, "-v", "error", "-print_format", "json",
             "-show_format", "-show_streams", str(path)],
            check=True, capture_output=True, text=True,
        ).stdout
    except subprocess.CalledProcessError as e:
        raise MediaError(f"Not a readable media file: {path.name}") from e
    info = json.loads(out)
    streams = info.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"
                  and not s.get("disposition", {}).get("attached_pic")), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if audio is None:
        raise MediaError(f"{path.name} has no audio track")
    return MediaInfo(
        media_id=media_id_for(path), path=str(path.resolve()),
        duration=float(info.get("format", {}).get("duration") or audio.get("duration") or 0),
        has_video=video is not None,
        video_codec=video.get("codec_name") if video else None,
        audio_codec=audio.get("codec_name"),
    )


def extract_audio(src: Path, out_wav: Path) -> Path:
    """16 kHz mono 16-bit wav: input for ASR, diarization and waveform peaks."""
    tmp = out_wav.with_suffix(".part.wav")
    subprocess.run(
        [config.FFMPEG_BIN, "-y", "-v", "error", "-i", str(src), "-vn", "-ac", "1",
         "-ar", str(config.SAMPLE_RATE), "-c:a", "pcm_s16le", str(tmp)],
        check=True,
    )
    tmp.replace(out_wav)
    return out_wav


def load_wav(path: Path) -> np.ndarray:
    """float32 samples in -1..1."""
    with wave.open(str(path), "rb") as w:
        if w.getframerate() != config.SAMPLE_RATE or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise MediaError(f"Unexpected wav format: {path}")
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    return pcm.astype(np.float32) / 32768.0


def write_wav(path: Path, samples: np.ndarray) -> None:
    pcm = (np.clip(samples, -1, 1) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(config.SAMPLE_RATE)
        w.writeframes(pcm.tobytes())
