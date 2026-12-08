#!/bin/bash
# Start Bodycam Clipper (development build). Run from Terminal:  ./start.sh
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null; then
  echo "Node.js is needed first. Run:  brew install node   then run ./start.sh again."
  exit 1
fi

# Python with the engine's packages: $TE_PYTHON, an existing backend/.venv, or a new one made here
PY=""
for c in "$TE_PYTHON" backend/.venv/bin/python "$HOME/Desktop/bench/.venv-bench/bin/python"; do
  if [ -n "$c" ] && [ -x "$c" ]; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
  BASE=""
  for c in python3.13 python3.12 python3.11 python3.10; do
    if command -v "$c" >/dev/null; then BASE="$c"; break; fi
  done
  if [ -z "$BASE" ]; then
    echo "Python 3.10-3.13 is needed first. On a Mac run:  brew install python@3.13   then run this again."
    exit 1
  fi
  echo "Setting up the engine with $BASE (one time, several minutes, about 2 GB)…"
  "$BASE" -m venv backend/.venv
  backend/.venv/bin/python -m pip install -q --upgrade pip
  backend/.venv/bin/python -m pip install -e "backend[dev]"
  PY=backend/.venv/bin/python
fi
echo "Using Python: $PY"
if ! "$PY" -c "import fastapi, uvicorn, reportlab, httpx" 2>/dev/null; then
  echo "Installing a few engine packages (one time)…"
  "$PY" -m pip install -q fastapi uvicorn reportlab httpx
fi

# Hugging Face token for the speaker model: asked once, then remembered
if [ -z "$HF_TOKEN" ] && [ ! -f "$HOME/.cache/huggingface/token" ] && [ "$TE_DIAR_ENGINE" != "fake" ]; then
  echo
  echo "The speaker model needs your Hugging Face token once (it starts with hf_)."
  read -r -s -p "Paste it here and press Return: " T; echo
  HF_T="$T" "$PY" -c "import os; from huggingface_hub import login; login(token=os.environ['HF_T'], add_to_git_credential=False)"
  echo "Saved. You won't be asked again."
fi

if [ ! -d frontend/node_modules ]; then echo "Installing app parts (one time, a few minutes)…"; (cd frontend && npm install); fi
if [ ! -d desktop/node_modules ]; then (cd desktop && npm install); fi

# Electron downloads its app program in a separate step; check it arrived and repair if not.
if ! (cd desktop && node -e "require('electron')" >/dev/null 2>&1); then
  bash fix-electron.sh || true
  if ! (cd desktop && node -e "require('electron')" >/dev/null 2>&1); then
    echo
    echo "Electron still isn't installed. Please copy the messages above into an issue on GitHub."
    exit 1
  fi
fi

echo "Building…"
(cd frontend && npm run -s build >/dev/null)
echo "Starting Bodycam Clipper…"
cd desktop && TE_PYTHON="$PY" npm start --silent
