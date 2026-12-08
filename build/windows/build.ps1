# Builds the Windows installer: build\out\Bodycam-Clipper-Setup-<version>.exe
#
# Run it on a 64-bit Windows 10/11 PC by double-clicking Build-Windows.bat (in the project folder).
# Needs Node.js (https://nodejs.org, LTS) and an internet connection. Everything else, including
# its own copy of Python, is downloaded into build\ and nothing is installed on the PC.
# Re-running is quick: finished steps are kept (delete build\stage to start over).
#
# What goes into the installer (all under the app's resources folder):
#   python\   Python 3.13 with the engine's packages (requirements.txt, PyTorch CPU build)
#   backend\  the engine code (backend\app)
#   models\   Parakeet (speech-to-text) and pyannote community-1 (speaker detection)
#   ffmpeg\   ffmpeg.exe and ffprobe.exe
#   licenses\ third-party notices
# See build\README.md.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$PythonVersion = "3.13.12"
$TorchVersion = "2.15.0"
$TorchaudioVersion = "2.11.1"
$TorchIndex = "https://download.pytorch.org/whl/cpu"
$FfmpegUrl = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Build = Join-Path $Root "build"
$Cache = Join-Path $Build "cache"
$Stage = Join-Path $Build "stage"
$Py = Join-Path $Stage "python\python.exe"

function Step($n, $text) { Write-Host ""; Write-Host "[$n/9] $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host ""; Write-Host "BUILD STOPPED: $text" -ForegroundColor Red; exit 1 }
function Run($exe) {
    & $exe @args
    if ($LASTEXITCODE -ne 0) { Fail "$exe $($args -join ' ') failed (exit code $LASTEXITCODE)." }
}
function Download($url, $file) {
    if (Test-Path $file) { return }
    Write-Host "  downloading $url"
    & curl.exe -L --fail --retry 3 -o "$file.part" $url
    if ($LASTEXITCODE -ne 0) { Remove-Item "$file.part" -ErrorAction SilentlyContinue; Fail "Couldn't download $url" }
    Move-Item "$file.part" $file
}

Write-Host "Bodycam Clipper - Windows installer build" -ForegroundColor Green
Write-Host "Project folder: $Root"
if (-not [Environment]::Is64BitOperatingSystem) { Fail "This needs 64-bit Windows." }
if ($Root.Length -gt 80) {
    Write-Host "Note: the project folder's path is long. If the build fails with 'path too long', move the" -ForegroundColor Yellow
    Write-Host "      transcript-editor folder somewhere shorter, e.g. C:\te\transcript-editor." -ForegroundColor Yellow
}
New-Item -ItemType Directory -Force $Cache, $Stage | Out-Null

# 1. Tools ------------------------------------------------------------------------------------
Step 1 "Checking tools"
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Fail "Node.js is needed. Install the LTS version from https://nodejs.org, then run this again."
}
if (-not (Get-Command curl.exe -ErrorAction SilentlyContinue)) { Fail "curl.exe is missing (it comes with Windows 10 and 11)." }
Write-Host "  Node $(node --version)"

# 2. Python -----------------------------------------------------------------------------------
Step 2 "Python $PythonVersion (a private copy, only for the app)"
if (-not (Test-Path $Py)) {
    $zip = Join-Path $Cache "python-$PythonVersion.zip"
    Download "https://www.nuget.org/api/v2/package/python/$PythonVersion" $zip
    $tmp = Join-Path $Cache "python-unpack"
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    Expand-Archive $zip $tmp
    Remove-Item (Join-Path $Stage "python") -Recurse -Force -ErrorAction SilentlyContinue
    Move-Item (Join-Path $tmp "tools") (Join-Path $Stage "python")
    Remove-Item $tmp -Recurse -Force
}
Run $Py --version

# 3. Engine packages --------------------------------------------------------------------------
Step 3 "Engine packages (PyTorch, pyannote, ONNX Runtime DirectML, ...) - the slow step, about 1.5 GB"
$env:PYTHONNOUSERSITE = "1"
$env:PIP_DISABLE_PIP_VERSION_CHECK = "1"
& $Py -m pip --version *> $null
if ($LASTEXITCODE -ne 0) { Run $Py -m ensurepip --default-pip }
Run $Py -m pip install --no-warn-script-location --upgrade pip
Run $Py -m pip install --no-warn-script-location "torch==$TorchVersion" "torchaudio==$TorchaudioVersion" --index-url $TorchIndex
Run $Py -m pip install --no-warn-script-location -r (Join-Path $PSScriptRoot "requirements.txt")
# CPU onnxruntime must not sit next to the DirectML one (they share a folder); pulled in by a dependency?
& $Py -m pip show onnxruntime *> $null
if ($LASTEXITCODE -eq 0) {
    Run $Py -m pip uninstall -y onnxruntime
    Run $Py -m pip install --no-warn-script-location --force-reinstall --no-deps "onnxruntime-directml==1.24.4"
}
# Not needed to run: C++ headers, test data
$site = Join-Path $Stage "python\Lib\site-packages"
foreach ($d in @("torch\include", "pkg_resources\tests", "setuptools\tests")) {
    Remove-Item (Join-Path $site $d) -Recurse -Force -ErrorAction SilentlyContinue
}

# 4. Engine code ------------------------------------------------------------------------------
Step 4 "Engine code"
$backend = Join-Path $Stage "backend"
Remove-Item $backend -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $backend | Out-Null
Copy-Item (Join-Path $Root "backend\app") (Join-Path $backend "app") -Recurse
Get-ChildItem $backend -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force
# Pre-compile so the app starts faster (errors here are harmless)
& $Py -m compileall -q -j 0 (Join-Path $Stage "python\Lib") $backend *> $null

# 5. ffmpeg -----------------------------------------------------------------------------------
Step 5 "ffmpeg"
$ff = Join-Path $Stage "ffmpeg"
if (-not (Test-Path (Join-Path $ff "ffprobe.exe"))) {
    $zip = Join-Path $Cache "ffmpeg-essentials.zip"
    Download $FfmpegUrl $zip
    $tmp = Join-Path $Cache "ffmpeg-unpack"
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    Expand-Archive $zip $tmp
    New-Item -ItemType Directory -Force $ff | Out-Null
    $bin = Get-ChildItem $tmp -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1
    if (-not $bin) { Fail "ffmpeg.exe wasn't in the downloaded zip." }
    Copy-Item (Join-Path $bin.DirectoryName "ffmpeg.exe"), (Join-Path $bin.DirectoryName "ffprobe.exe") $ff
    $lic = Get-ChildItem $tmp -Recurse -Filter "LICENSE*" | Select-Object -First 1
    if ($lic) { Copy-Item $lic.FullName (Join-Path $ff "FFMPEG-LICENSE.txt") }
    Remove-Item $tmp -Recurse -Force
}
Write-Host "  $((& (Join-Path $ff 'ffmpeg.exe') -version)[0])"

# 6. AI models --------------------------------------------------------------------------------
Step 6 "AI models (about 700 MB)"
$models = Join-Path $Stage "models"
$diar = Join-Path $models "speaker-diarization-community-1\config.yaml"
$asr = Join-Path $models "parakeet-tdt-0.6b-v3-onnx\vocab.txt"
if (-not ((Test-Path $diar) -and (Test-Path $asr))) {
    if (-not $env:HF_TOKEN -and -not (Test-Path $diar)) {
        if ($env:CI) { Fail "HF_TOKEN isn't set (add it as a repository secret)." }
        Write-Host ""
        Write-Host "  The speaker-detection model is free but needs a Hugging Face account, once, for this build:"
        Write-Host "   1. Sign in at https://huggingface.co"
        Write-Host "   2. Open https://huggingface.co/pyannote/speaker-diarization-community-1 and accept the terms"
        Write-Host "   3. Create a token at https://huggingface.co/settings/tokens (type: Read)"
        $sec = Read-Host "  Paste the token (starts with hf_) and press Enter" -AsSecureString
        $env:HF_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
            [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
    }
    Run $Py (Join-Path $Build "fetch_models.py") $models
}
Write-Host "  models ready (the people who install the app don't need an account)"

# 7. Licenses ---------------------------------------------------------------------------------
Step 7 "License notices"
$licenses = Join-Path $Stage "licenses"
New-Item -ItemType Directory -Force $licenses | Out-Null
Copy-Item (Join-Path $Build "THIRD-PARTY.txt") $licenses -Force
if (Test-Path (Join-Path $Root "LICENSE")) { Copy-Item (Join-Path $Root "LICENSE") (Join-Path $licenses "LICENSE.txt") -Force }
if (Test-Path (Join-Path $ff "FFMPEG-LICENSE.txt")) { Copy-Item (Join-Path $ff "FFMPEG-LICENSE.txt") $licenses -Force }

# 8. Self-test of the bundled engine ----------------------------------------------------------
Step 8 "Testing the bundled engine (ffmpeg, speech-to-text, speaker detection)"
$env:TE_MODELS_DIR = $models
$env:TE_FFMPEG = Join-Path $ff "ffmpeg.exe"
$env:TE_FFPROBE = Join-Path $ff "ffprobe.exe"
$env:TE_DATA_DIR = Join-Path $Cache "selftest-data"
$env:HF_HUB_OFFLINE = "1"
Push-Location $backend
try { Run $Py -m app.selftest } finally { Pop-Location }
foreach ($v in "TE_MODELS_DIR", "TE_FFMPEG", "TE_FFPROBE", "TE_DATA_DIR", "HF_HUB_OFFLINE", "HF_TOKEN") {
    Remove-Item "Env:$v" -ErrorAction SilentlyContinue
}
# the self-test leaves fresh bytecode caches in the engine code; keep the bundle clean
Get-ChildItem $backend -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force
& $Py -m compileall -q $backend *> $null

# 9. App and installer ------------------------------------------------------------------------
Step 9 "App and installer (Electron)"
Push-Location (Join-Path $Root "frontend")
try {
    Run npm.cmd install --no-audit --no-fund
    Run npm.cmd run build
} finally { Pop-Location }
Push-Location (Join-Path $Root "desktop")
try {
    Run npm.cmd install --no-audit --no-fund
    Run npm.cmd run build
    # APP_VERSION (e.g. from a GitHub release tag) overrides the version in desktop\package.json
    $ver = @()
    if ($env:APP_VERSION) { $ver = @("-c.extraMetadata.version=$($env:APP_VERSION)") }
    Run npx.cmd --no-install electron-builder --win nsis --x64 --publish never @ver
} finally { Pop-Location }

$exe = Get-ChildItem (Join-Path $Build "out") -Filter "Bodycam-Clipper-Setup-*.exe" |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $exe) { Fail "The installer wasn't made (see the messages above)." }
Write-Host ""
Write-Host "DONE. Installer:" -ForegroundColor Green
Write-Host "  $($exe.FullName)  ($([math]::Round($exe.Length / 1GB, 2)) GB)"
Write-Host "Copy it to any 64-bit Windows 10/11 PC and double-click it to install."
