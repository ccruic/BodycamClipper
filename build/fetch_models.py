"""Download the AI models into the installer's models folder (used by the build scripts).

    python build/fetch_models.py <models folder>

- Parakeet TDT 0.6B v3, ONNX int8 (speech-to-text): public.
- pyannote speaker-diarization-community-1 (speaker detection): free, but Hugging Face asks you to
  sign in and accept its terms once (https://huggingface.co/pyannote/speaker-diarization-community-1).
  Needs HF_TOKEN in the environment. Only the person building the installer needs this; the
  people who install the app never do.
Both are CC-BY-4.0 (attribution in licenses/THIRD-PARTY.txt). Already-downloaded models are kept.
"""
import os
import sys
from pathlib import Path

from huggingface_hub import snapshot_download

MODELS = [
    ("istupakov/parakeet-tdt-0.6b-v3-onnx", "parakeet-tdt-0.6b-v3-onnx",
     ["config.json", "vocab.txt", "nemo128.onnx", "*.int8.onnx"], False),
    ("pyannote/speaker-diarization-community-1", "speaker-diarization-community-1",
     ["config.yaml", "README.md", "embedding/*", "plda/*", "segmentation/*"], True),
]


def main() -> int:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    token = os.environ.get("HF_TOKEN") or None
    for repo, folder, patterns, gated in MODELS:
        print(f"  {repo} ...", flush=True)
        try:
            snapshot_download(repo, local_dir=out / folder, allow_patterns=patterns, token=token if gated else None)
        except Exception as e:  # noqa: BLE001
            print(f"\nCouldn't download {repo}: {e}")
            if gated:
                print("Check that you're signed in to Hugging Face, have accepted the model's terms at\n"
                      f"https://huggingface.co/{repo}\nand that your token is right.")
            return 1
        cache = out / folder / ".cache"          # huggingface_hub's download bookkeeping
        if cache.exists():
            import shutil
            shutil.rmtree(cache, ignore_errors=True)
    print("  models ready")
    return 0


if __name__ == "__main__":
    sys.exit(main())
