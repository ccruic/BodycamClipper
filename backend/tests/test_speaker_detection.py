"""Speaker detection speed settings and pyannote's usage statistics being off."""
import os

import numpy as np
import pytest

from app import config  # noqa: F401  (importing it switches pyannote's statistics off)
from app.services.diarizer import SkipSilentSlots
from tests.test_pipeline import wait_done


def test_pyannote_usage_statistics_off():
    assert os.environ["PYANNOTE_METRICS_ENABLED"] == "0"


class FakeVoicePrints:
    dimension = 4

    def __init__(self):
        self.rows = 0

    def __call__(self, waveforms, masks=None):
        self.rows += len(waveforms)
        return np.tile(masks.sum(dim=1, keepdim=True).numpy().astype(np.float32), (1, 4))


def test_skip_silent_slots_only_computes_slots_with_speech():
    torch = pytest.importorskip("torch")
    inner = FakeVoicePrints()
    skip = SkipSilentSlots(inner)
    masks = torch.tensor([[1., 1., 0.], [0., 0., 0.], [0., 1., 0.], [0., 0., 0.]])
    out = skip(torch.zeros(4, 1, 160), masks=masks)
    assert inner.rows == 2 and skip.computed == 2 and skip.skipped == 2
    assert out.shape == (4, 4) and out[0, 0] == 2 and out[2, 0] == 1
    assert np.isnan(out[1]).all() and np.isnan(out[3]).all()
    assert skip.dimension == 4                                  # other attributes pass through
    allsilent = skip(torch.zeros(2, 1, 160), masks=torch.zeros(2, 3))
    assert allsilent.shape == (2, 4) and np.isnan(allsilent).all()


def test_faster_setting_reaches_the_speaker_model(sample_video):
    from fastapi.testclient import TestClient

    from app.main import app
    with TestClient(app) as c:
        body = c.post("/api/media", json={"path": str(sample_video), "force": True,
                                          "options": {"speaker_detection": "faster"}}).json()
        job, _ = wait_done(c, body["job_id"])
        assert job["status"] == "done", job
        t = c.get(f"/api/transcripts/{body['media']['media_id']}").json()
        assert t["engine"].endswith("fake (faster)")
        body = c.post("/api/media", json={"path": str(sample_video), "force": True}).json()
        wait_done(c, body["job_id"])
        assert not c.get(f"/api/transcripts/{body['media']['media_id']}").json()["engine"].endswith("(faster)")
        bad = c.post("/api/media", json={"path": str(sample_video), "options": {"speaker_detection": "turbo"}})
        assert bad.status_code == 422
