#!/bin/sh
# AdbFlow launcher for Linux and macOS.
# Runs completely offline: no package install, no network access needed.
set -u

cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20.12 or newer is required and was not found on PATH."
  echo "Debian/Ubuntu: sudo apt install nodejs   |   macOS: brew install node"
  exit 1
fi

PORT="${PORT:-8790}"
URL="http://127.0.0.1:${PORT}"

echo "Starting AdbFlow on ${URL}"
echo "Press Ctrl+C to stop."
node server.js &
PID=$!
trap 'kill "$PID" 2>/dev/null' INT TERM

sleep 1
if command -v termux-open-url >/dev/null 2>&1; then
  termux-open-url "$URL" >/dev/null 2>&1
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 &
elif command -v open >/dev/null 2>&1; then
  open "$URL" >/dev/null 2>&1
else
  echo "Open ${URL} in your browser."
fi

wait "$PID"
