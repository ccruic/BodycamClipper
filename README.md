<p align="center"><img src="desktop/build/icon.png" width="128" alt="Bodycam Clipper icon"></p>

<h1 align="center">Bodycam Clipper</h1>

<p align="center">Transcribe bodyworn-camera footage, find what was said, and clip it, all on your own computer.<br>
Free and open source, for Mac and Windows.</p>

---

Drop in hours of bodycam video and get a transcript with **who spoke when** and the exact time of
every word. Search across all your footage at once, click any word to jump the video there, and
save the part you need as a video clip with a matching transcript.

**Everything runs on your computer.** No uploads, no accounts, no subscriptions. The speech and
speaker models are bundled with the app and work offline, so the footage never leaves the machine.

![The Video tab: video, transcript with speakers, and a waveform coloured by speaker](docs/images/video.png)

## Features

- **Transcripts with speaker labels.** Each word has its own timestamp. Speakers are told apart
  automatically (Speaker 1, Speaker 2, ...), and you can rename them or move words to another
  speaker. Where people talk over each other, it's marked.
- **Click a word to jump the video there.** The transcript follows along as the video plays.
- **A waveform coloured by speaker**, with zoom, so you can see at a glance who talks when.
- **Clip Video**: select words (or drag on the waveform) and save that part as a video clip,
  optionally with a PDF transcript of just that part, timed from the start of the clip.
- **Collection**: import whole folders, transcribe everything in the background (one at a time,
  shortest first; it carries on after a restart), and **search across all your footage**:
  `Bob, store` finds every video where both were said, with the count and context for each.
- **Bodyworn Camera #** for each video. It appears in search, exports and copied text.
- **Copy** a selection with its camera number and times, ready to paste into a report:
  `[BWC-09278 05:13-06:29] lazy brown dog`.
- **Export** transcripts as PDF or TXT, with speakers, times, camera number and page numbers.
- **Cases**: save your Collection, speaker names and place in each video as a case file, which
  autosaves and reopens where you left off.

![The Collection tab: a list of videos and a search across all transcripts](docs/images/collection.png)

## Download

Get the latest version from the **[Releases page](../../releases/latest)**:

| | Download | Needs |
|---|---|---|
| **Windows** | `Bodycam-Clipper-Setup-<version>.exe` | Windows 10 or 11, 64-bit, 8 GB memory (16 GB recommended) |
| **Mac** | `Bodycam-Clipper-<version>-mac-arm64.dmg` | A Mac with Apple Silicon (M1 or later), macOS 14 or later, 8 GB memory (16 GB recommended) |

Each download is about 1 GB, because the AI models are included. Intel Macs aren't supported.

### Installing on Windows

Run the installer. It installs just for you (no administrator rights needed) and adds Start menu
and desktop shortcuts.

The app isn't code-signed yet, so Windows may say **"Windows protected your PC"**. Click
**More info**, then **Run anyway**.

### Installing on a Mac

Open the `.dmg` and drag **Bodycam Clipper** into **Applications**.

The app isn't notarized by Apple yet, so the first time you open it macOS says it can't check it
for malicious software. To open it anyway:

1. Try to open the app once, and click **Done** (or **OK**) on the warning.
2. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to
   the message about Bodycam Clipper. Confirm with your password.

Or, in Terminal, run this once:

```bash
xattr -dr com.apple.quarantine "/Applications/Bodycam Clipper.app"
```

## How long it takes

Speech-to-text and speaker detection run at the same time. Rough times for **one hour of video**:

- **Mac (M1 or later):** about 10–15 minutes.
- **Windows:** speech-to-text uses the graphics card where it can (NVIDIA, AMD or Intel), but
  speaker detection runs on the processor, so expect roughly 30–40 minutes on a typical laptop.
  **Options → Speaker detection → Faster** roughly halves that, and is slightly less accurate
  when there are many brief speakers.

Transcripts are saved, so re-opening a video is instant.

## Privacy

- Audio and video are processed only on your computer. The app's engine listens only on
  `127.0.0.1` (your own computer) and makes no internet connections when transcribing.
- Usage statistics in the speaker-detection library are switched off.
- Your Collection and transcripts are stored in a `.transcript-editor` folder in your home
  folder. Uninstalling the app keeps them; delete that folder to remove them.

## Please check the transcript against the footage

Speech recognition and speaker detection are good but not perfect, especially with crosstalk,
wind, sirens or radio chatter. Treat the transcript as a guide to find the right moments, and
check anything important against the video itself before relying on it.

## How it works

| Part | What | Runs on |
|---|---|---|
| Speech-to-text | [NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) (int8 ONNX), with native word timestamps | Windows: graphics card through DirectML, else the processor. Mac: the processor |
| Speaker detection | [pyannote speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) (pyannote.audio 4) | Windows: the processor. Mac: the Apple graphics |
| Video and audio | [FFmpeg](https://ffmpeg.org) | |
| App | Electron, React, TypeScript; Python engine (FastAPI) on 127.0.0.1 | |

Long videos are processed in two-minute chunks that are saved as they finish, so partial text
appears while it works and a crash or quit resumes where it stopped.

```
desktop/    Electron: starts the engine, native menus, dialogs, streams media files to the window
frontend/   React + TypeScript: Collection, video player, transcript, waveform
backend/    Python engine: speech-to-text, speaker detection, jobs, clips, exports, search, cases
build/      installer builds for Windows and Mac (see build/README.md)
scripts/e2e end-to-end tests of the real app (Playwright)
```

## Building from source

### Run it in development (Mac or Linux)

You need [Node.js](https://nodejs.org) and Python 3.10–3.13, and a free
[Hugging Face](https://huggingface.co) account that has accepted the terms of
[pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1)
(the speaker model is downloaded on first use; the script asks for your token once).

```bash
bash start.sh
```

The first run sets up a Python environment in `backend/.venv` and installs everything (several
minutes, about 2 GB). On a Mac with Apple Silicon the development setup uses
[parakeet-mlx](https://github.com/senstella/parakeet-mlx) for speech-to-text.

To try the app without any AI models (stand-in transcripts, any OS):

```bash
TE_ASR_ENGINE=fake TE_DIAR_ENGINE=fake bash start.sh
```

### Tests

```bash
cd backend && python -m pytest -q
```

```bash
cd frontend && npx tsc --noEmit -p . && npm run build
```

End-to-end tests drive the real app with Playwright; see [scripts/e2e/README.md](scripts/e2e/README.md).

### Installers

See **[build/README.md](build/README.md)**. In short: `Build-Windows.bat` on a Windows PC,
`bash build/mac/build.sh` on an Apple Silicon Mac, or publish a GitHub release and the
**Build installers** workflow builds both and attaches them to the release. The build needs a
Hugging Face token once (as the `HF_TOKEN` repository secret for GitHub builds); people who
install the app never do.

## Contributing

Bug reports and pull requests are welcome. Please don't attach real footage or transcripts to
issues: describe the problem, or use a recording made for the purpose.

## Licence

Bodycam Clipper is released under the [MIT Licence](LICENSE).

The installers also include third-party software and models under their own licences, listed in
[build/THIRD-PARTY.txt](build/THIRD-PARTY.txt): the Parakeet and pyannote models
(CC-BY-4.0), FFmpeg (GPL, included as separate unmodified programs), Python, PyTorch and others.
