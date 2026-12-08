"""Test setup: fake engines, thread workers, a throwaway data folder, short chunks."""
import os
import subprocess
import tempfile
from pathlib import Path

import pytest

_DATA = tempfile.mkdtemp(prefix="te-test-")
os.environ.update({
    "TE_DATA_DIR": _DATA, "TE_ASR_ENGINE": "fake", "TE_DIAR_ENGINE": "fake",
    "TE_WORKERS": "thread", "TE_CHUNK_S": "30", "TE_CHUNK_OVERLAP_S": "5",
})


@pytest.fixture(scope="session")
def sample_video(tmp_path_factory) -> Path:
    """75 s test video with a tone (long enough for several 30 s chunks)."""
    p = tmp_path_factory.mktemp("media") / "sample video.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25",
                    "-f", "lavfi", "-i", "sine=frequency=300", "-t", "75", "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", str(p)], check=True)
    return p


@pytest.fixture(scope="session")
def sample_audio(tmp_path_factory) -> Path:
    p = tmp_path_factory.mktemp("media") / "audio only.m4a"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=300",
                    "-t", "12", "-c:a", "aac", str(p)], check=True)
    return p
