#!/bin/sh
# One-click phone access: bind the whole LAN, let AdbFlow create/reuse its
# token, and open the QR page that logs the phone in without typing anything.
set -u

cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20.12 or newer is required and was not found on PATH."
  echo "Debian/Ubuntu: sudo apt install nodejs   |   macOS: brew install node"
  exit 1
fi

HOST=0.0.0.0
export HOST

echo "Starting AdbFlow for your phone..."
echo "A QR page will open in your browser. Scan it with the phone camera."
echo "Press Ctrl+C to stop."
echo
exec node server.js
