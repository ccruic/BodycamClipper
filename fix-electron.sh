#!/bin/bash
# Installs Electron's app program directly (for when npm skips Electron's own setup step).
# Run from Terminal:  bash fix-electron.sh
set -u
cd "$(dirname "$0")/desktop" || exit 1
E=node_modules/electron
if [ ! -f "$E/package.json" ]; then
  echo "Installing the Electron package first…"
  npm install || exit 1
fi
V=$(node -p "require('./$E/package.json').version")
case "$(uname -s)" in
  Darwin) OS=darwin; EXE="Electron.app/Contents/MacOS/Electron" ;;
  Linux)  OS=linux;  EXE="electron" ;;
  *) echo "On Windows, use the Windows instructions instead."; exit 1 ;;
esac
ARCH=$(uname -m); case "$ARCH" in arm64|aarch64) ARCH=arm64 ;; *) ARCH=x64 ;; esac
URL="https://github.com/electron/electron/releases/download/v$V/electron-v$V-$OS-$ARCH.zip"

echo "Downloading Electron $V for $OS-$ARCH (about 100 MB)…"
TMP=$(mktemp -d)
if ! curl -fL --progress-bar -o "$TMP/electron.zip" "$URL"; then
  echo "✘ The download failed. Check your internet connection (or VPN/firewall) and try again."
  rm -rf "$TMP"; exit 1
fi
echo "Unpacking…"
rm -rf "$E/dist" && mkdir -p "$E/dist"
if [ "$OS" = darwin ]; then
  ditto -x -k "$TMP/electron.zip" "$E/dist"      # keeps the Mac app bundle intact
else
  unzip -q "$TMP/electron.zip" -d "$E/dist"
fi
printf "%s" "$EXE" > "$E/path.txt"
rm -rf "$TMP"

if [ -x "$E/dist/$EXE" ] && node -e "require('electron')" >/dev/null 2>&1; then
  echo "✔ Electron is installed. Now run:  bash start.sh"
else
  echo "✘ Something went wrong unpacking Electron. Please copy the messages above into an issue on GitHub."
  exit 1
fi
