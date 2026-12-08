#!/bin/bash
# Builds the Mac app: build/out/Bodycam-Clipper-<version>-mac-arm64.dmg (Apple Silicon)
#
#   bash build/mac/build.sh
#
# Needs a Mac with Apple Silicon, Node.js and an internet connection. Everything else, including
# its own copy of Python, is downloaded into build/ and nothing is installed on the Mac.
# Re-running is quick: finished steps are kept (delete build/stage to start over).
# HF_TOKEN must be set (or is asked for) to download the speaker model; see build/README.md.
# APP_VERSION overrides the version in desktop/package.json.
#
# What goes into the app (Contents/Resources):
#   python/   Python 3.13 (python-build-standalone, via uv) with build/mac/requirements.txt
#   backend/  the engine code (backend/app)
#   models/   Parakeet ONNX int8 (speech-to-text) and pyannote community-1 (speaker detection)
#   ffmpeg/   ffmpeg and ffprobe (static arm64 builds)
#   licenses/ third-party notices
set -euo pipefail

PYTHON_VERSION="3.13"
FFMPEG_PKG="@ffmpeg-installer/darwin-arm64@4.1.5"
FFPROBE_PKG="@ffprobe-installer/darwin-arm64@5.0.1"

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BUILD="$ROOT/build"; CACHE="$BUILD/cache"; STAGE="$BUILD/stage"
PY="$STAGE/python/bin/python3"

step() { printf '\n\033[36m[%s/9] %s\033[0m\n' "$1" "$2"; }
fail() { printf '\n\033[31mBUILD STOPPED: %s\033[0m\n' "$1"; exit 1; }

echo "Bodycam Clipper - Mac app build"
echo "Project folder: $ROOT"
[ "$(uname -s)" = "Darwin" ] || fail "This runs on a Mac."
[ "$(uname -m)" = "arm64" ] || fail "This needs a Mac with Apple Silicon (M1 or later)."
mkdir -p "$CACHE" "$STAGE"

# 1. Tools ------------------------------------------------------------------------------------
step 1 "Checking tools"
command -v node >/dev/null || fail "Node.js is needed: brew install node (or https://nodejs.org)."
echo "  Node $(node --version)"
UV="$(command -v uv || true)"
if [ -z "$UV" ]; then
  UV="$CACHE/uv/uv"
  if [ ! -x "$UV" ]; then
    mkdir -p "$CACHE/uv"
    curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="$CACHE/uv" UV_NO_MODIFY_PATH=1 sh
  fi
fi
echo "  $("$UV" --version)"

# 2. Python -----------------------------------------------------------------------------------
step 2 "Python $PYTHON_VERSION (a private copy, only for the app)"
if [ ! -x "$PY" ]; then
  rm -rf "$CACHE/python-unpack" "$STAGE/python"
  "$UV" python install "$PYTHON_VERSION" --install-dir "$CACHE/python-unpack" --no-bin
  src="$(find "$CACHE/python-unpack" -maxdepth 1 -type d -name 'cpython-*' | head -1)"
  [ -n "$src" ] || fail "uv didn't install Python."
  mv "$src" "$STAGE/python"
  rm -rf "$CACHE/python-unpack"
  rm -f "$STAGE"/python/lib/python3.*/EXTERNALLY-MANAGED   # it's the app's own copy: let pip install into it
  [ -x "$PY" ] || ln -s "$(ls "$STAGE/python/bin" | grep -E '^python3\.[0-9]+$' | head -1)" "$PY"
fi
"$PY" --version

# 3. Engine packages --------------------------------------------------------------------------
step 3 "Engine packages (PyTorch, pyannote, ONNX Runtime, ...) - the slow step"
export PYTHONNOUSERSITE=1 PIP_DISABLE_PIP_VERSION_CHECK=1
"$PY" -m pip --version >/dev/null 2>&1 || "$PY" -m ensurepip --default-pip
"$PY" -m pip install -q --upgrade pip
"$PY" -m pip install --no-warn-script-location -r "$ROOT/build/mac/requirements.txt"
SITE="$("$PY" -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')"
rm -rf "$SITE/torch/include" "$SITE/pkg_resources/tests" "$SITE/setuptools/tests"

# 4. Engine code ------------------------------------------------------------------------------
step 4 "Engine code"
rm -rf "$STAGE/backend"; mkdir -p "$STAGE/backend"
cp -R "$ROOT/backend/app" "$STAGE/backend/app"
find "$STAGE/backend" -name __pycache__ -type d -prune -exec rm -rf {} +
# pre-compile so the app starts faster and never writes into its own (signed) bundle
"$PY" -m compileall -q -j 0 "$STAGE/python/lib" >/dev/null 2>&1 || true

# 5. ffmpeg -----------------------------------------------------------------------------------
step 5 "ffmpeg"
FF="$STAGE/ffmpeg"
if [ ! -x "$FF/ffprobe" ]; then
  rm -rf "$CACHE/ff"; mkdir -p "$CACHE/ff" "$FF"
  (cd "$CACHE/ff" && npm pack --silent "$FFMPEG_PKG" "$FFPROBE_PKG" >/dev/null)
  for t in "$CACHE"/ff/*.tgz; do tar -xzf "$t" -C "$CACHE/ff" && mv "$CACHE/ff/package" "$CACHE/ff/$(basename "$t" .tgz)"; done
  cp "$CACHE"/ff/ffmpeg-installer-*/ffmpeg "$FF/ffmpeg"
  cp "$CACHE"/ff/ffprobe-installer-*/ffprobe "$FF/ffprobe"
  chmod 755 "$FF/ffmpeg" "$FF/ffprobe"
  codesign --force -s - "$FF/ffmpeg" "$FF/ffprobe"
  rm -rf "$CACHE/ff"
fi
echo "  $("$FF/ffmpeg" -version | head -1)"

# 6. AI models --------------------------------------------------------------------------------
step 6 "AI models (about 700 MB)"
MODELS="$STAGE/models"
if [ ! -f "$MODELS/speaker-diarization-community-1/config.yaml" ] || [ ! -f "$MODELS/parakeet-tdt-0.6b-v3-onnx/vocab.txt" ]; then
  if [ -z "${HF_TOKEN:-}" ] && [ ! -f "$MODELS/speaker-diarization-community-1/config.yaml" ]; then
    [ -z "${CI:-}" ] || fail "HF_TOKEN isn't set (add it as a repository secret)."
    echo
    echo "  The speaker-detection model is free but needs a Hugging Face account, once, for this build:"
    echo "   1. Sign in at https://huggingface.co"
    echo "   2. Open https://huggingface.co/pyannote/speaker-diarization-community-1 and accept the terms"
    echo "   3. Create a token at https://huggingface.co/settings/tokens (type: Read)"
    read -r -s -p "  Paste the token (starts with hf_) and press Return: " HF_TOKEN; echo
    export HF_TOKEN
  fi
  "$PY" "$BUILD/fetch_models.py" "$MODELS" || fail "Couldn't download the models."
fi
echo "  models ready (the people who install the app don't need an account)"

# 7. Licenses ---------------------------------------------------------------------------------
step 7 "License notices"
mkdir -p "$STAGE/licenses"
cp "$BUILD/THIRD-PARTY.txt" "$STAGE/licenses/"
cp "$ROOT/LICENSE" "$STAGE/licenses/LICENSE.txt" 2>/dev/null || true

# 8. Self-test of the bundled engine ----------------------------------------------------------
step 8 "Testing the bundled engine (ffmpeg, speech-to-text, speaker detection)"
(cd "$STAGE/backend" && env -u HF_TOKEN TE_MODELS_DIR="$MODELS" TE_FFMPEG="$FF/ffmpeg" TE_FFPROBE="$FF/ffprobe" \
  TE_DATA_DIR="$CACHE/selftest-data" HF_HUB_OFFLINE=1 "$PY" -m app.selftest) || fail "The self-test failed."
find "$STAGE/backend" -name __pycache__ -type d -prune -exec rm -rf {} +
"$PY" -m compileall -q "$STAGE/backend" >/dev/null 2>&1 || true

# 9. App and disk image -----------------------------------------------------------------------
step 9 "App and disk image (Electron)"
(cd "$ROOT/frontend" && npm install --no-audit --no-fund && npm run build)
cd "$ROOT/desktop"
npm install --no-audit --no-fund
node -e "require('electron')" >/dev/null 2>&1 || bash "$ROOT/fix-electron.sh"
npm run build
VER=()
[ -z "${APP_VERSION:-}" ] || VER=("-c.extraMetadata.version=$APP_VERSION")
# electron-builder's own signing opens every file in the bundle at once (tens of thousands with
# PyTorch) and fails with "too many open files", so: build the .app unsigned, sign it here, then
# make the disk image from the signed app.
rm -rf "$BUILD/out/mac-arm64"
npx --no-install electron-builder --mac dir --arm64 --publish never -c.mac.identity=null ${VER[@]+"${VER[@]}"}
APP="$BUILD/out/mac-arm64/Bodycam Clipper.app"
[ -d "$APP" ] || fail "The app wasn't made (see the messages above)."
echo "  signing (ad-hoc)"
# the engine's programs and libraries first (Apple Silicon only runs signed code), then the app
{ find "$APP/Contents/Resources" -type f \( -name '*.so' -o -name '*.dylib' \) -print0
  find "$APP/Contents/Resources/python/bin" "$APP/Contents/Resources/ffmpeg" -type f -perm -u+x -print0
} | xargs -0 file | grep 'Mach-O' | grep -v '(for architecture' | cut -d: -f1 | tr '\n' '\0' | xargs -0 -n 50 -P 4 codesign --force -s - >/dev/null
codesign --force --deep -s - "$APP"
codesign --verify --deep --strict "$APP" || fail "The signed app didn't verify."
npx --no-install electron-builder --mac dmg --arm64 --publish never --prepackaged "$APP" -c.mac.identity=null ${VER[@]+"${VER[@]}"}

DMG="$(ls -t "$BUILD"/out/Bodycam-Clipper-*-mac-arm64.dmg 2>/dev/null | head -1)"
[ -n "$DMG" ] || fail "The disk image wasn't made (see the messages above)."
printf '\n\033[32mDONE.\033[0m Disk image:\n  %s  (%s)\n' "$DMG" "$(du -h "$DMG" | cut -f1)"
