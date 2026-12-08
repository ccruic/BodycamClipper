@echo off
rem Builds the Windows installer (see build\README.md). Double-click this file.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "build\windows\build.ps1"
echo.
pause
