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

echo Starting AdbFlow on http://127.0.0.1:8790
echo Close this window to stop the server.
start "AdbFlow server" cmd /c "node server.js"
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:8790
