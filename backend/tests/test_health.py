from fastapi.testclient import TestClient

from app.main import app


def test_health():
    r = TestClient(app).get("/api/health").json()
    assert r == {"ok": True, "asr_engine": "fake", "diar_engine": "fake"}
