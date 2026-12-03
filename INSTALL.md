# Install AdbFlow — no Termux, no APK, no installer

AdbFlow is one small folder that runs on your **computer** and opens in a **browser**. There is **no phone app to
install**, no Termux, no APK, no app store and no third-party installer. The phone is just a second screen for the
computer that owns the ADB connection.

You need two things, both free and one-time:

1. **Node.js 20.12 or newer** on the computer — https://nodejs.org (LTS installer).
2. **Android Platform Tools** (`adb`) on the computer — https://developer.android.com/studio/releases/platform-tools
   (needed only for device control; the UI and device-free flows run without it).

There is **no `npm install`** step: the app has zero dependencies and everything it needs is in the folder.

---

## Computer (Windows / macOS / Linux)

1. Download `adbflow-2.1.0.zip` (Windows/macOS) or `adbflow-2.1.0.tar.gz` (Linux/macOS) from
   [Releases](https://github.com/AomsinCode/adbflow/releases/latest), or clone the repository.
2. Extract it anywhere you can write (no administrator rights, nothing is installed system-wide).
3. Start it:
   - **Windows:** double-click **`start.bat`** (it starts the server and opens the browser).
   - **macOS / Linux:** run **`sh start.sh`** once; later `./start.sh`.
   - **Any system:** `node server.js` inside the folder.
4. The browser opens `http://127.0.0.1:8790`. Keep the terminal window open while you use the app.

Optional: install it like an app (Chrome/Edge, when opened via `localhost`) — use the **⤓ Install** button in the
toolbar or the install icon in the address bar. You get its own window and app icon; the server still has to be
running, so start it with `start.bat` / `start.sh`.

Optional, Windows convenience: right-click `start.bat` → *Create shortcut*, then move the shortcut to your desktop or
Start menu. No installer is involved.

### If the page does not open

- Make sure Node is installed: run `node -v` in a terminal — it must print `v20.12.0` or newer.
- If port 8790 is busy, start with another port: `set PORT=8791 && node server.js` (Windows) or
  `PORT=8791 node server.js` (macOS/Linux), then open `http://127.0.0.1:8791`.
- The terminal window must stay open; closing it stops AdbFlow.

---

## Phone (one click, no Termux, no APK)

The phone uses the browser to open the PC's copy of AdbFlow. Nothing is installed on Android.

1. Put the phone and the computer on the **same Wi-Fi/LAN**.
2. On the computer run the phone launcher:
   - **Windows:** double-click **`start-phone.bat`**.
   - **macOS/Linux:** run **`./start-phone.sh`** (or `HOST=0.0.0.0 node server.js`).
   - A page titled **“AdbFlow on your phone”** opens with a large QR code.
3. Scan that QR code with the **phone camera** (or Google Lens) and tap the link. AdbFlow opens in the phone browser
   already unlocked — you never type an IP address or token.
4. In the phone browser menu, choose **Add to Home screen** (iPhone Safari: Share → Add to Home Screen). It now opens
   like an app.
5. Optional: pair the phone over Wi-Fi from the drawer's **Pair device…** dialog, or use USB.

How it works, and what to keep in mind:

- `start-phone.bat` / `start-phone.sh` set `HOST=0.0.0.0`, so the server listens on your network. On first run AdbFlow
  creates a random access token, saves it in `.adbflow-token` next to the app, and embeds it in the QR link. Delete that
  file to get a new token, or set `ADBFLOW_TOKEN=your-own-secret` to choose one.
- The QR page (`http://127.0.0.1:8790/connect`) is only served to the computer itself — a phone cannot open it, so the
  token never leaks to the network. The toolbar **📱** button opens it again at any time.
- Anyone with the QR link or token can control the connected phones, so treat it like a password. Stop the server
  (close the window) when you are done.
- Over a plain `http://` LAN address browsers do not allow full PWA installation (that needs HTTPS or `localhost`), so
  Android/iPhone create a home-screen shortcut that opens in the browser. The UI itself is fully phone-friendly (drawer
  navigation, stacked panels, touch-sized controls).
- Windows Firewall may ask to allow Node on private networks the first time — allow it for your home network only.
- To uninstall: remove the home-screen shortcut, stop the server, delete the folder. Nothing was installed system-wide.

---

## What "install" means here

| Device | What you install | How |
| --- | --- | --- |
| Computer | The app folder + a desktop shortcut, and optionally the installed browser app | Extract, `start.bat` / `start.sh`, optional ⤓ Install |
| Phone | Nothing (a home-screen shortcut to the PC's address) | Open the URL, *Add to Home screen* |
| Android device being controlled | Nothing | Enable USB debugging / Wireless debugging |

No Termux, no ADB app, no root, no installer, no account, no cloud service.
