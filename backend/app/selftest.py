"""Engine self-test: `python -m app.selftest`

Checks that ffmpeg runs and that both AI models load and run, and prints where each one runs
(graphics card or processor). The Windows build script runs it on the finished bundle, and it's
the first thing to run if the installed app can't transcribe on some PC.
Exit code 0 = everything works.
"""
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

from app import config


def main() -> int:
    from app.services.diarizer import create_diarizer
    from app.services.media import write_wav
    from app.services.transcriber import create_transcriber

    ok = True
    print(f"models folder: {config.MODELS_DIR}")
    try:
        v = subprocess.run([config.FFMPEG_BIN, "-version"], capture_output=True, text=True, timeout=30)
        print("ffmpeg:", v.stdout.splitlines()[0] if v.returncode == 0 else f"FAILED ({v.stderr.strip()[:200]})")
        ok &= v.returncode == 0
    except OSError as e:
        print(f"ffmpeg: FAILED ({e})")
        ok = False

    # 8 s test sound: a few tone bursts with gaps (enough for both models to run end to end)
    sr = config.SAMPLE_RATE
    t = np.arange(8 * sr) / sr
    sound = (0.2 * np.sin(2 * np.pi * 220 * t) * ((t % 2) < 1.2)).astype(np.float32)
    with tempfile.TemporaryDirectory() as d:
        wav = Path(d) / "selftest.wav"
        write_wav(wav, sound)
        try:
            t0 = time.time()
            asr = create_transcriber()
            asr.transcribe_file(wav, "en")
            print(f"speech-to-text: OK, {asr.name} on {getattr(asr, 'device', 'default device')} "
                  f"({time.time() - t0:.1f} s)")
        except Exception as e:  # noqa: BLE001
            print(f"speech-to-text: FAILED ({type(e).__name__}: {e})")
            ok = False
        try:
            t0 = time.time()
            diar = create_diarizer()
            diar.diarize(wav, None, None, None, lambda f: None)
            print(f"speaker detection: OK, {diar.name} on {getattr(diar, 'device', 'default device')} "
                  f"({time.time() - t0:.1f} s)")
        except Exception as e:  # noqa: BLE001
            print(f"speaker detection: FAILED ({type(e).__name__}: {e})")
            ok = False
    print("SELFTEST OK" if ok else "SELFTEST FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
