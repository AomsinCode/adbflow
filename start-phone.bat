@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js 20.12 or newer is required and was not found on PATH.
  echo Download the Windows installer from https://nodejs.org/ and run this again.
  echo.
  pause
  exit /b 1
)

rem Bind to the whole network so the phone can reach this PC. AdbFlow creates a
rem random access token on first run (stored in .adbflow-token) and opens a page
rem with a QR code; scanning it logs the phone in without typing anything.
set HOST=0.0.0.0

echo Starting AdbFlow for your phone...
echo A QR page will open in your browser. Scan it with the phone camera.
echo Keep this window open while you use the phone.
echo.
node server.js

echo.
echo AdbFlow stopped.
pause
