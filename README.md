# AdbFlow v2 — ADB Workflow Automation

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Build **flows** (trigger → conditions → actions) in the browser and let your PC drive Android devices over ADB.
Tasker/Automate-style automation, but the work happens on the PC — no app installed on the phone and no root for most actions.

The original mirror/control panels (screen mirror, apps, files, logcat, shell, device info, wireless pairing) are still
there as **tools** you can use next to your flows.

Free and open source under the [MIT license](LICENSE). No build step, no dependencies, no CDN, no telemetry — the
whole app is plain Node.js plus static files, so it runs fully offline once extracted.

## Install (offline, no build)

Download the archive for your platform from [Releases](https://github.com/AomsinCode/adbflow/releases/latest):

| File | Use |
| --- | --- |
| `adbflow-2.1.0.zip` | Windows (also fine on macOS/Linux) |
| `adbflow-2.1.0.tar.gz` | Linux, macOS |

The archive contains the complete app in an `adbflow-2.1.0/` folder:

1. Extract it anywhere (no administrator rights, no installer, nothing is written outside that folder).
2. Start it:
   - **Windows:** double-click `start.bat`.
   - **Linux / macOS:** `sh start.sh` (or `chmod +x start.sh && ./start.sh` once).
   - **Any system:** `node server.js` from inside the folder.
3. The browser opens http://127.0.0.1:8790 — done.

There is **no `npm install`** step and nothing is downloaded at runtime: `package.json` has zero dependencies and the
QR library is vendored in `public/vendor/`. The only prerequisites are Node.js and, for actual device control, Android
Platform Tools — both one-time installs you may already have.

No Termux, APK, app store or third-party installer is involved on any platform. The full walkthrough for computer and
phone is in **[INSTALL.md](INSTALL.md)**.

- **Computer:** optionally install the browser app with the toolbar **⤓ Install** button (Chrome/Edge on
  `localhost`) for its own window and icon; otherwise use `start.bat` / `start.sh`.
- **Phone:** nothing is installed on Android. Run `start-phone.bat` (Windows) or `./start-phone.sh` and scan the QR
  code it opens — the phone loads AdbFlow already unlocked, then *Add to Home screen* makes it open like an app. The
  token is generated for you and stored in `.adbflow-token`, so there is no IP or token to type. Full PWA installation
  needs HTTPS/localhost, which a LAN `http://` address is not; the shortcut still opens the same phone-friendly UI.
- `public/manifest.webmanifest`, `public/sw.js` and `public/icon-*.png` provide the install metadata and an offline
  shell for the installed window; `/api/*` traffic is never cached.

## Requirements

- Node.js 20.12+
- Android Platform Tools (`adb`) on PATH, or set the binary path in **Settings**.
  - Windows: https://developer.android.com/studio/releases/platform-tools → extract → add to PATH.
  - Phone: enable Developer options → USB debugging (and Wireless debugging for Wi-Fi pairing).

Without `adb` the UI still runs and device-free flows (log, variables, HTTP, PC toast, conditions, delay) work; device
steps report `No device connected` in the run history instead of hanging.

## Run it

```bash
cd adbflow-2.1.0
node server.js
```

Open http://127.0.0.1:8790

- Binds to `127.0.0.1:8790` by default; `PORT` and `HOST` override it.
- `HOST=0.0.0.0` exposes the UI to your network. AdbFlow then creates a random access token (`.adbflow-token`) unless
  `ADBFLOW_TOKEN` is set; every API call needs it (`x-adbflow-token` header or `?token=`), while `/api/health` and the
  static files stay public. The phone QR page at `/connect` is served to `localhost` only, so the token stays off the LAN.
- Flow secrets belong in globals you manage yourself or in Settings; flows never store credentials.

## Use it from your phone

The UI is fully responsive (drawer navigation, stacked panels, touch-sized controls), so the phone is just a second
screen for the PC that owns the ADB connection — no app to install on Android.

1. Run **`start-phone.bat`** (Windows) or **`./start-phone.sh`** (macOS/Linux). It binds `HOST=0.0.0.0` and opens a page
   with a large QR code at `http://127.0.0.1:8790/connect`.
2. Scan the QR code with the phone camera and tap the link. The phone opens AdbFlow already logged in — the token is
   generated automatically, kept in `.adbflow-token`, and carried inside the link.
3. Use the browser menu → **Add to Home screen** to get an app-like shortcut — no APK, Termux or installer.
4. Pair the phone over Wi-Fi from the drawer's **Pair device…** dialog, or plug it in over USB.

The toolbar **📱** button reopens the QR page whenever you need it, and `/connect` answers only on the computer itself so
other devices cannot read the token. Both devices stay offline the whole time if the router has no internet — only local
traffic is used.

## The tabs

| Tab | Purpose |
| --- | --- |
| **Flows** | List of flows: edit, run, export JSON, enable/disable, delete, plus **Import JSON**. |
| **Builder** | Node canvas, action palette, inspector, trigger toolbar, save/run/stop, live run console. |
| **Runs** | Run history with status, duration, per-step log, device and Pause/Resume/Stop for active runs. |
| **Variables** | Global variables (shared across flows, persisted). |
| **Templates** | 276 ready-made flows in 14 categories, with search and a category filter — apply one and it becomes an editable flow. |
| **Mirror / Apps / Files / Logcat / Shell / Device info** | The original ADB tool panels. |
| **Guide** | In-app manual: setup, triggers, every action, conditions, loops, sub-flows, AI, plugins, tokens, troubleshooting. |

The UI is a classic light theme with an Automate-style drawer: on phones the navigation slides in from the ☰ button,
the FAB starts a new flow, and every panel stacks into one column.

## Wireless pairing

Drawer → **Pair device…** opens a dialog with two ways to pair over Wi-Fi:

- **QR code** — the app shows a `WIFI:T:ADB;S:…;P:…;;` code; on the phone open Developer options →
  Wireless debugging → *Pair device with QR code* and scan it. The page then polls `adb mdns services` for the
  `_adb-tls-pairing` service the phone announces, pairs with the code's secret, and connects via `_adb-tls-connect`.
  Needs mDNS support in adb (platform-tools 30+).
- **Pairing code** — type the address and 6-digit code the phone shows, or connect to an already-paired device with
  its `host:port`.

## Concepts

**Flow** — a named graph of nodes: one trigger, then actions, with optional `condition` branches (true/false).
Flows carry a device scope (`selected` or `all`), retry settings, and their own variables.

**Trigger** — how a flow starts:

| Type | Parameters |
| --- | --- |
| `manual` | run from the UI |
| `interval` | `everyMs` (minimum 5 s) |
| `daily` | `time` in `HH:MM`, checked on a 20 s tick with a once-per-minute guard |
| `cron` | `cron` 5-field expression (`minute hour day month weekday`), supports `*`, ranges, lists and steps, e.g. `0 9-17/2 * * 1-5` |
| `device_connect` / `device_disconnect` | fires when a device appears/disappears |
| `battery_below` | `threshold` percent, polled every 30 s |
| `boot` | device connects and `sys.boot_completed` is 1 |
| `screen_on` / `screen_off` | screen wakefulness changes (10 s poll) |
| `app_foreground` | foreground package changes; optional `package` filter |
| `notification` | new notification (`dumpsys notification`); optional `package` / `contains` filters |
| `sms` | new inbox message (`content://sms`); optional `address` filter |
| `call` | call state becomes RINGING; optional `address` filter |
| `file_change` | `path` on the device gets a new mtime (10 s poll) |

**Action nodes** — `shell`, `tap`, `swipe`, `text`, `key`, `launch_app`, `stop_app`, `install_apk`, `uninstall_app`,
`screenshot`, `push_file`, `pull_file`, `wifi_toggle`, `airplane_toggle`, `volume`, `brightness`, `notify`, `toast_pc`,
`http_request`, `set_var`, `delay`, `log`, `reboot`, `clear_cache`, `ai_prompt`, `run_flow`, `loop`, `loop_end`, plus any
plugin action.

**Loops** — `loop` has `body` and `after` branches: connect the steps to repeat to `body`, finish the chain with
`loop_end`, and wire `after` to the rest of the flow. `mode=count` repeats `count` times; `mode=items` iterates a JSON
array or comma/newline list. `{{item}}` / `{{itemIndex}}` (or `itemVar`) are available inside the body, and `max` caps
the iterations.

**Sub-flows** — `run_flow` runs a saved flow by id or name, waits for it, and stores its variables in `output`
(default `subflowResult`) plus the status in `<output>Status`. Nesting is limited to five levels and a flow cannot call
itself.

**AI step** — `ai_prompt` posts a prompt to the OpenAI-compatible endpoint configured in Settings → AI (default:
Gemini) and stores the reply in `output` (default `aiResult`). The API key lives in `settings.json` on the PC and is
never written into a flow or sent to the browser.

**Plugins** — drop a `.mjs` file into `plugins/` default-exporting `{ type, label, params, run(ctx, params) }`; it shows
up in the builder palette under *Plugins*. See `plugins/README.md` and the example `plugins/random.mjs`. Press
**Reload plugins** after adding one. Plugins run in the server process, so only install ones you trust.

`install_apk` takes `apkPath` — an `.apk` already on the PC (`adb install -r`); `uninstall_app` takes `package` and an
optional `keepData`. The **Apps** panel installs an APK you pick from disk on the selected device.

**Conditions** — one `condition` node type with three kinds:

- `compare` — `left` vs `right` with `== != > >= < <= contains startsWith regex`
- `switch` — `left` value matched against `cases` ("a=caseA,b=caseB", branch names are yours) with `fallback`
- `device_state` — `field` = `battery | charging | screen_on | network`, `op` + `threshold`
- `time_window` — `start`/`end` in `HH:MM` plus optional `days` (0=Sun … 6=Sat, blank = any day)
- `location` — compares the current Wi-Fi SSID (`dumpsys wifi`) with `ssid`; needs a connected device

Conditions route to a `true` or `false` branch; a missing branch falls through to the node's default edge.

**Variables** — set with `set_var` (`string | number | boolean | json`, optionally global). Read anywhere with
`{{name}}`; built-ins are `{{now}}`, `{{date}}`, `{{time}}`, `{{timestamp}}` and `{{device.serial}}`.

## Execution details

- `POST /api/flows/run` answers **202** immediately; the run is recorded as `running` and patched when it finishes.
  The UI refreshes runs over SSE (`/api/events`) and polls as a fallback.
- Retry runs the flow up to `retry.attempts` times with `retry.delayMs` between attempts.
- `Stop` (`/api/runs/:id/stop` or `/api/flows/stop`) aborts an active run at the next step boundary; the run is marked
  `aborted`. `Pause` / `Resume` (`/api/runs/:id/pause`, `/resume`) hold a run between steps without losing its state.
- `screenshotOnError: true` saves a screenshot of the device's last state when a run fails; the path is written to the
  run log.
- Interval/daily schedules never overlap themselves: a flow that is still running is skipped for the next tick.
- `deviceScope: "all"` fans out one run per connected device, each with its own device context.
- Run history keeps the latest 300 runs and lives in `runs.json`.

## Templates

`templates/flows.json` holds 276 flows across 14 categories (Device & System, Input & Gestures, Network &
Connectivity, Media & Camera, Files & Storage, Apps & Launch, Performance & Diagnostics, Productivity & Focus,
Security & Privacy, Data & Web, Health & Routine, Multi-device, Developer/Debug, Alerts & Notifications).
They cover everything the engine can drive over adb: shell/dumpsys/getprop inspection, taps, swipes, text and
keycodes, package management (install, uninstall, disable, permissions, APK extraction), file push/pull and cleaning,
radio toggles, screen capture and screenrecord, wm/settings overrides, webhooks and cron schedules. Apply one from
the Templates tab — it lands in Flows as a disabled copy you can edit; filter by category or search by name.

Templates are generated so the graphs stay consistent:

```bash
node tools/gen-templates.mjs   # or: npm run templates
```

## Let an AI write flows

`guide/SKILL.md` is a complete, self-contained description of the flow format — every node type, param, branch,
trigger, variable, limit and import rule — written so an AI assistant can author a flow for you. Copy it from the
**Guide → 19. Let an AI write flows for you** buttons (or open `http://127.0.0.1:8790/guide/SKILL.md`), paste it
into the assistant as a skill or system prompt, and describe what you want. Import the JSON it returns with
**Flows → Import JSON**; it is validated on import and arrives disabled.

## Use it from an AI app (MCP)

AdbFlow is also a **Model Context Protocol server**, so an AI app can build the flow for you instead of you copying
JSON. Add this URL as a custom remote / Streamable HTTP MCP server (the app asks for a name and a URL; no command, no
install):

```
http://127.0.0.1:8790/mcp
```

It exposes seven tools: `adbflow_get_skill` (the full `guide/SKILL.md` reference), `adbflow_list_templates`,
`adbflow_get_template`, `adbflow_validate_flow`, `adbflow_create_flow`, `adbflow_list_flows` and
`adbflow_list_devices`. A flow created over MCP is validated by the same engine as the UI and saved **disabled**, so it
appears in the Flows tab for review before anything runs.

The endpoint is stateless (`POST /mcp`, JSON-RPC: `initialize`, `tools/list`, `tools/call`). When an access token is
active (phone/LAN mode), put it in the URL as `?token=…` or send `Authorization: Bearer …`. Cross-origin browser
requests are rejected; MCP clients running on this computer or the LAN talk to it directly.

## Data files

| File | Contents |
| --- | --- |
| `flows.json` | flows (definitions, enabled flags) |
| `runs.json` | run history (newest first, capped at 300) |
| `variables.json` | global variables |
| `settings.json` | adb path, poll interval, saved devices |

JSON storage keeps the app dependency-free; it is read/written through `lib/store.js`, so a SQLite backend can be
dropped in later without touching the engine.

## API

Automation and monitoring endpoints (all JSON, all local):

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | version, adb availability, settings, device/flow/run counts |
| `GET/POST /api/flows`, `GET/PUT/DELETE /api/flows/:id` | flow CRUD (POST/PUT validate the graph) |
| `POST /api/flows/run` | start a flow → `202`; body `{ flowId, deviceSerial? }` |
| `POST /api/flows/stop` | stop every active run of a flow |
| `POST /api/flows/toggle` | enable/disable a flow and (un)schedule it |
| `GET /api/flows/active` | active run ids + scheduled flow ids |
| `GET/POST /api/runs`, `GET /api/runs/:id`, `DELETE /api/runs` | run history; `POST /api/runs/:id/stop`, `/pause`, `/resume` control one run |
| `GET/POST /api/variables` | list/set/delete (`{ key, value }` or `{ key, delete: true }`) |
| `GET /api/flows/:id/export` | download the flow as a workflow `.adbflow.json` file |
| `POST /api/flows/import` | import a flow file (single flow, `{ flow }`, `{ flows: [] }` or a bare array); ids are regenerated and the copy starts disabled |
| `GET /api/templates`, `POST /api/templates/apply` | template library, apply `{ id }` |
| `GET /api/plugins`, `POST /api/plugins/reload` | installed plugin actions and a hot reload |
| `GET /api/triggers` | trigger types with their fields, plus enabled flows and their triggers |
| `GET /api/events` | SSE stream of device + run events |
| `GET /api/devices`, `GET /api/device/info`, `GET /api/screenshot` | device tools |
| `POST /api/input/tap`, `/swipe`, `/text`, `/key`, `/shell` | input + shell |
| `GET /api/apps`, `POST /api/apps/install`, `/uninstall` | app management |
| `GET /api/files/list`, `POST /api/files/push`, `GET /api/files/pull` | file transfer |
| `POST /api/wireless/pair`, `/connect`, `/disconnect` | wireless ADB |
| `GET /api/wireless/mdns` | `adb mdns services` (used by QR pairing to find the phone's `_adb-tls-pairing` service) |

## Layout

```
server.js              HTTP server, REST + SSE routing
lib/adb.js             device HAL (all adb calls)
lib/flow-engine.js     graph runner: conditions, interpolation, retry, abort, validation
lib/cron.js            5-field cron parser/matcher (no dependencies)
lib/scheduler.js       interval/daily/cron scheduling, per-device fan-out, overlap guard
lib/triggers.js        device + event trigger pollers (boot, screen, app, notification, SMS, call, file)
lib/plugins.js         plugin loader for custom action nodes
plugins/               drop-in .mjs actions (random.mjs is an example)
lib/store.js           JSON persistence for flows, runs, variables
lib/mcp.js             MCP server (POST /mcp): skill, templates, validate and create flows
public/                UI: index.html, app.js, styles.css
public/manifest.webmanifest, public/sw.js, public/icon-*.png   installable web app (no APK/Termux)
INSTALL.md             computer + phone install walkthrough
guide/SKILL.md         agent skill that teaches an AI to author flow JSON
templates/flows.json   generated template library
tools/gen-templates.mjs template generator
```

## Notes and limits

- Mirroring is still screenshot polling; scrcpy-level latency needs an on-device H.264 stream (not in v2).
- Event triggers poll every 10 s, so they are near-real-time rather than instant. Some Android builds restrict
  `dumpsys notification` or `content://sms` for the adb shell; those triggers then simply never fire on that device.
- Flashlight, GPS and sensor reads depend on the OEM shell; use a Shell node with the vendor's command.
- Some OEMs (Xiaomi etc.) require "USB debugging (Security settings)" for input injection.
- Delays are capped at 60 s per node; interval triggers at a 5 s minimum.

## Contributing

Issues and pull requests are welcome. The project has no build step and no dependencies, so a checkout is ready to run:

```bash
git clone https://github.com/AomsinCode/adbflow.git
cd adbflow
node server.js
```

Keep the app dependency-free (Node built-ins and the vendored files in `public/vendor/` only), keep `adb` calls inside
`lib/adb.js`, and leave `templates/flows.json` generated — edit `tools/gen-templates.mjs` and run `npm run templates`.

## License

[MIT](LICENSE) © 2026 AomsinCode.

The bundled QR encoder in `public/vendor/qrcode.js` is
[qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4, also MIT licensed.
