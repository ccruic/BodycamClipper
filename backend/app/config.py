"""Engine settings. Electron passes overrides via env vars prefixed TE_."""
import os
from pathlib import Path

# pyannote.audio sends usage statistics (model, version, file length) to its makers by default.
# Nothing leaves this computer: switch it off before pyannote is ever imported.
os.environ["PYANNOTE_METRICS_ENABLED"] = "0"

DATA_DIR = Path(os.getenv("TE_DATA_DIR", Path.home() / ".transcript-editor"))
LIBRARY_FILE = DATA_DIR / "library.json"      # the Collection: imported files
QUEUE_FILE = DATA_DIR / "queue.json"          # pending transcriptions (survives a restart)
SEARCH_CACHE = DATA_DIR / "search-index.json"  # word lists of finished transcripts, for search
# Processing time / video length, for the queue's time estimate (M1 benchmark: 17 min for 107 min).
PROCESS_RATIO = float(os.getenv("TE_PROCESS_RATIO", "0.17"))
JOBS_DIR = DATA_DIR / "jobs"   # per media: media.json, audio.wav, peaks.json, chunks/, transcript.json
MODELS_DIR = Path(os.getenv("TE_MODELS_DIR", DATA_DIR / "models"))

# Engines. "fake" engines need no ML libraries: for UI development and tests on any machine.
ASR_ENGINE = os.getenv("TE_ASR_ENGINE", "auto")     # auto | parakeet-mlx | parakeet-onnx | fake
DIAR_ENGINE = os.getenv("TE_DIAR_ENGINE", "auto")   # auto (pyannote) | fake
PARAKEET_MLX_MODEL = os.getenv("TE_PARAKEET_MLX_MODEL", "mlx-community/parakeet-tdt-0.6b-v3")
PARAKEET_ONNX_MODEL = os.getenv("TE_PARAKEET_ONNX_MODEL", "nemo-parakeet-tdt-0.6b-v3")
ASR_DEVICE = os.getenv("TE_ASR_DEVICE", "auto")    # auto (graphics card if it works, else processor) | cpu
DEFAULT_LANGUAGE = os.getenv("TE_LANGUAGE", "en")   # en now; es later (same Parakeet v3 model)
DIAR_DEVICE = os.getenv("TE_DIAR_DEVICE", "auto")   # auto -> mps on Mac, cuda if present, else cpu
DIARIZATION_MODEL = os.getenv("TE_DIARIZATION_MODEL", "pyannote/speaker-diarization-community-1")
HF_TOKEN = os.getenv("HF_TOKEN")   # dev only; release builds bundle weights in MODELS_DIR

# Long-audio chunking: each chunk is saved as it finishes (partial results + resume).
CHUNK_S = float(os.getenv("TE_CHUNK_S", "120"))
CHUNK_OVERLAP_S = float(os.getenv("TE_CHUNK_OVERLAP_S", "15"))

# Speaker matching (tuned on real bodycam footage)
MIN_TURN_S = float(os.getenv("TE_MIN_TURN_S", "0.3"))       # ignore diarization blips
PHRASE_GAP_S = float(os.getenv("TE_PHRASE_GAP_S", "0.5"))   # phrase = same sentence, no longer pause
SEGMENT_GAP_S = float(os.getenv("TE_SEGMENT_GAP_S", "1.5")) # new paragraph after a longer pause

PEAKS_PER_SECOND = int(os.getenv("TE_PEAKS_PER_SECOND", "100"))
CLIP_PADDING_S = float(os.getenv("TE_CLIP_PADDING_S", "0.15"))
FFMPEG_BIN = os.getenv("TE_FFMPEG", "ffmpeg")
FFPROBE_BIN = os.getenv("TE_FFPROBE", "ffprobe")
SAMPLE_RATE = 16_000
