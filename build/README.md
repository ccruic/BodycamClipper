# Building the installers

Two installers, each a single file that contains everything (the app, its own Python, both AI
models and ffmpeg) and works offline:

| | File | Built on | How |
|---|---|---|---|
| Windows 10/11, 64-bit | `Bodycam-Clipper-Setup-<version>.exe` (about 1.2 GB) | a Windows PC | double-click `Build-Windows.bat` |
| Mac, Apple Silicon | `Bodycam-Clipper-<version>-mac-arm64.dmg` (about 1 GB) | a Mac with Apple Silicon | `bash build/mac/build.sh` |

Both land in `build/out/`.

## Automatic builds on GitHub

`.github/workflows/release.yml` builds both on GitHub's own Mac and Windows machines whenever a
release is published, and attaches the two files to the release (about 30–60 minutes). The version
comes from the release tag (`v1.2.0` → 1.2.0). It can also be run by hand from the **Actions** tab
(the files are then kept as downloadable artifacts for 7 days).

It needs one repository secret, **`HF_TOKEN`** (Settings → Secrets and variables → Actions): a
Hugging Face token (type *Read*) from an account that has accepted the terms of
https://huggingface.co/pyannote/speaker-diarization-community-1. It's used only to download that
model during the build; people who install the app never need an account.

`.github/workflows/ci.yml` runs the engine tests (with stand-in models) and type-checks the app on
every push and pull request.

## Building on your own computer

You need **Node.js** (LTS, https://nodejs.org) and a **Hugging Face token** as above; the build
asks for the token once (or set `HF_TOKEN`). Everything else is downloaded into `build/` and
nothing is installed on the computer. The first build takes 15–30 minutes (about 3 GB of
downloads); running it again reuses what's already there. Delete `build/stage` and `build/cache`
to start from scratch, e.g. after changing a `requirements.txt`.

On Windows, put the project somewhere with a short path, e.g. `C:\src\BodycamClipper` (some
PyTorch files have very long names).

The steps (the same on both):

1. check the tools
2. a private copy of Python 3.13 into `build/stage/python` (Windows: nuget.org; Mac:
   python-build-standalone via uv)
3. the engine packages (`build/windows/requirements.txt` / `build/mac/requirements.txt`)
4. the engine code (`backend/app`)
5. ffmpeg (Windows: gyan.dev "essentials"; Mac: the static builds in the npm packages
   `@ffmpeg-installer/darwin-arm64` and `@ffprobe-installer/darwin-arm64`)
6. the two AI models (`build/fetch_models.py`)
7. the license notices
8. **self-test**: runs the bundled engine on a test sound and prints where each model runs. The
   build stops here if anything doesn't work.
9. the app and the installer (electron-builder; settings in `desktop/package.json`)

## What runs where

| Part | Windows | Mac |
|---|---|---|
| Speech-to-text (Parakeet TDT 0.6B v3, int8 ONNX) | any DirectX 12 graphics (NVIDIA, AMD, Intel) through ONNX Runtime DirectML; falls back to the processor automatically | the processor |
| Speaker detection (pyannote community-1, PyTorch) | the processor (about as long as the video) | the Apple graphics (MPS) |
| Clip Video | hardware video encoder when it works, else the processor | hardware video encoder |

Set `TE_ASR_DEVICE=cpu` to force speech-to-text onto the processor.

## If the installed app can't transcribe

Run the engine's self-test from the installed app's resources folder. On Windows (Command Prompt):

```
cd "%LOCALAPPDATA%\Programs\Bodycam Clipper\resources\backend"
set TE_MODELS_DIR=..\models
set TE_FFMPEG=..\ffmpeg\ffmpeg.exe
set TE_FFPROBE=..\ffmpeg\ffprobe.exe
..\python\python.exe -m app.selftest
```

On a Mac (Terminal):

```
cd "/Applications/Bodycam Clipper.app/Contents/Resources/backend"
TE_MODELS_DIR=../models TE_FFMPEG=../ffmpeg/ffmpeg TE_FFPROBE=../ffmpeg/ffprobe ../python/bin/python3 -m app.selftest
```

It prints which part fails and where each model runs.

## Notes

- **Unsigned.** Windows SmartScreen shows "Windows protected your PC" the first time: *More info →
  Run anyway*. The Mac app is ad-hoc signed but not notarized: see the main README for opening
  it. With a code-signing certificate / Apple Developer ID, electron-builder signs automatically
  (`CSC_LINK` / `CSC_KEY_PASSWORD`; for the Mac also set `mac.identity` and notarization).
- **Windows** installs per user into `%LOCALAPPDATA%\Programs\Bodycam Clipper` (no administrator
  rights), lets the user choose another folder, adds shortcuts and registers `.case` files.
- **User data** (the Collection, transcripts) is in `~/.transcript-editor` (Windows:
  `%USERPROFILE%\.transcript-editor`). Uninstalling keeps it.
- The released Mac app uses the ONNX speech model (640 MB), the same as Windows. A development
  setup on a Mac (`start.sh`) uses `parakeet-mlx` instead, whose model (2.5 GB) is too big for
  a GitHub release file (2 GB limit).
