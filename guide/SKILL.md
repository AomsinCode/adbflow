---
name: adbflow
description: Author, repair and explain AdbFlow flows — JSON automation graphs that drive an Android phone over ADB (triggers, conditions, loops, tap/swipe/text, shell, files, AI steps). Use when the user asks for an AdbFlow flow, an Android automation built on adb, or wants an existing flow fixed or extended.
---

# AdbFlow v2 — agent skill

You are writing **AdbFlow flow JSON**: a small graph of nodes that AdbFlow (a self-hosted Node app on the
user's PC, `http://127.0.0.1:8790`) runs against Android devices through `adb`. The user drops your JSON into
AdbFlow's **Import JSON** button (or `POST /api/flows/import`) and gets an editable, runnable flow.

Everything below is the complete contract implemented by `lib/flow-engine.js`, `lib/scheduler.js`,
`lib/triggers.js` and `server.js`. Do not use node types, params or branch names that are not listed here —
unknown node types fail the run with `unknown node type: …`.

---

## 0. What you must produce

1. **One complete JSON object** that AdbFlow can import, in a fenced ` ```json ` block.
2. Use the export wrapper so the file is self-describing:

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": { "...": "the flow object" }
}
```

A bare flow object, an array of flows, or `{ "flows": [ ... ] }` also import; the wrapper is just the
canonical form AdbFlow's **Export JSON** writes.

3. Keep `"enabled": false`. Imported flows are always created disabled — the user reviews and enables them.
4. Never put API keys, passwords or tokens in a flow. Secrets belong in AdbFlow **Settings** (the AI key is
   read server-side) or in global variables set by the user.
5. After the JSON, add a short plain-language block: what the flow does, which trigger it needs enabled, which
   device permissions matter, and anything destructive. No long essays.

If the request is ambiguous about *which phone state* should trigger the flow, prefer a `manual` trigger plus a
condition over guessing an event trigger.

### If AdbFlow's MCP server is connected

When your client lists `adbflow_*` tools, you do not need the user to import a file: call `adbflow_validate_flow` and
then `adbflow_create_flow` with the same object (it is saved disabled, ready for review in the Flows tab). Use
`adbflow_list_templates` + `adbflow_get_template` for working examples and `adbflow_list_devices` to pick a target
serial. In that case pass the flow **as the tool argument** instead of printing a fenced JSON block.

---

## 1. The flow object

```json
{
  "name": "Nightly silent hours",
  "description": "Mutes media at 22:00",
  "enabled": false,
  "deviceScope": "selected",
  "trigger": { "type": "cron", "cron": "0 22 * * *" },
  "variables": { "greeting": "hi" },
  "retry": { "attempts": 1, "delayMs": 2000 },
  "screenshotOnError": false,
  "nodes": [
    { "id": "t",   "type": "trigger", "params": { "triggerType": "cron", "cron": "0 22 * * *" } },
    { "id": "vol", "type": "volume",  "params": { "level": 0, "stream": "music" } },
    { "id": "end", "type": "end",     "params": {} }
  ],
  "edges": [
    { "from": "t",   "to": "vol", "branch": "default" },
    { "from": "vol", "to": "end", "branch": "default" }
  ]
}
```

(The field table below explains each one; JSON itself takes no comments.)

| Field | Type | Notes |
| --- | --- | --- |
| `name` | string | Required. Shown in the flow list. |
| `description` | string | Optional, free text. |
| `enabled` | boolean | `false` on import. A disabled flow never fires on its trigger; **Run** still works. |
| `deviceScope` | `"selected"` \| `"all"` | `all` runs the flow once per connected device (fan-out). Default `selected`. |
| `trigger` | object | The scheduler reads **this**, not the trigger node. Keep both in sync. |
| `variables` | object | Defaults for this flow; global `variables.json` values override them at run time. |
| `retry` | `{attempts, delayMs}` | Retries a failing node `attempts` times, `delayMs` apart (default 1000). |
| `screenshotOnError` | boolean | Saves a phone screenshot to the temp folder on failure. |
| `nodes` | array | At least one node; ids must be unique strings. |
| `edges` | array | `{from, to, branch}`; both ends must be existing node ids. |
| `id`, `createdAt`, `updatedAt` | string | Optional. The server strips `id` on import (fresh id) and stamps timestamps. |

`nodes[].x` / `.y` are optional canvas positions used only by the visual builder. Omit them; the builder lays
out imported nodes itself.

---

## 2. Graph rules (read before writing any edge)

The runner starts at the `start` node if present, otherwise the `trigger` node, otherwise `nodes[0]`.

* A node returns a **next branch name**: `default`, `true`, `false`, `error`, `body`, `after`, or a custom
  name (`switch` cases).
* The next node is the outgoing edge from this node whose `branch` equals that name.
* **If that exact branch has no edge, an outgoing `default` edge is used instead.**
* If there is still no edge, the flow ends (a warning is logged for named branches).
* Node failure → `retry` loop → then the **`error`** branch if one exists, otherwise the run stops with
  status `error` at that node.
* `end` stops the run successfully. `loop_end` jumps back to its `loop` node.
* Step limit: 2000 executed nodes per run.

Minimum viable graph:

```
trigger --default--> first action --default--> ... --default--> end
```

Rules of thumb:

1. Always give every `condition` **both** a `true` and a `false` edge. Without them, the branch falls through
   to `default` or ends the flow silently.
2. Always give a `loop` a **`body`** edge and an **`after`** edge (to an explicit `end` node — an edge to a
   non-existent id fails import validation).
3. The node inside the loop body chain ends with `loop_end`, whose outgoing edge is ignored (it returns to the
   loop node programmatically).
4. Add an `error` edge on risky steps (install, shell, file push/pull) if the flow should recover instead of
   stopping.

---

## 3. Node reference

Every node is `{ "id": "unique", "type": "<type>", "params": { … } }`. All string params support
`{{variable}}` interpolation (§6). Numbers may be given as numbers or numeric strings.

### 3.1 Flow control

#### `trigger`
Marks the start of the graph and carries the trigger settings for the builder. The runner skips it
(continues down its `default` edge). Params: `triggerType` plus the matching trigger field
(`cron`, `everyMs`, `time`, `threshold`, `package`, `contains`, `address`, `path`, `device`). See §4.

```json
{ "id": "t", "type": "trigger", "params": { "triggerType": "device_connect" } }
```

#### `start`
Optional alias for the entry point, no params. Use `trigger` instead unless you are hand-editing an old flow.

#### `end`
No params. Ends the run with status `success`.

#### `delay`
| Param | Type | Default | Meaning |
| --- | --- | --- | --- |
| `ms` | number | 1000 | Wait; clamped to 0–60000. Abort/pause aware. |

#### `log`
| Param | Type | Meaning |
| --- | --- | --- |
| `message` | string | Written to the run log as `info`. |

```json
{ "id": "log1", "type": "log", "params": { "message": "battery is {{deviceInfo.battery}}%" } }
```

### 3.2 Device actions

All device nodes accept `device`; see §5 for its values. Missing/empty device → the run fails with
`No device connected (<type> needs a device)`.

#### `shell`
| Param | Default | Meaning |
| --- | --- | --- |
| `command` | — | Shell command run on the phone. |
| `timeout` | 20000 | ms. |
| `output` | `shellResult` | Variable for trimmed stdout; `<output>Code` gets the exit code. |

Fails the node when the exit code is non-zero (goes to the `error` branch).

```json
{ "id": "s1", "type": "shell",
  "params": { "command": "dumpsys battery | grep level", "output": "bat" } }
```

#### `tap` / `swipe` / `text` / `key`
| Node | Params |
| --- | --- |
| `tap` | `x`, `y` (device pixels of the current rotation) |
| `swipe` | `x1`, `y1`, `x2`, `y2`, `duration` (ms, default 300) |
| `text` | `text` (spaces are sent as `%s`; quotes escaped) |
| `key` | `keycode` (default `KEYCODE_BACK`), e.g. `KEYCODE_HOME`, `KEYCODE_ENTER`, `KEYCODE_WAKEUP` |

#### `launch_app` / `stop_app`
| Param | Meaning |
| --- | --- |
| `package` | e.g. `com.android.chrome`. Launch uses `monkey -p <pkg> -c android.intent.category.LAUNCHER 1`; stop uses `am force-stop`. |

#### `install_apk`
| Param | Default | Meaning |
| --- | --- | --- |
| `apkPath` | — | Path **on the PC** (the server machine) to the `.apk`. Fails if missing. |
| `output` | `installResult` | Variable for the `adb install` output. |

#### `uninstall_app`
| Param | Default | Meaning |
| --- | --- | --- |
| `package` | — | Package to remove. |
| `keepData` | `false` | `true` → `pm uninstall -k` (keeps app data). |

#### `screenshot`
| Param | Default | Meaning |
| --- | --- | --- |
| `dir` | temp `adbflow-shots` | Folder on the PC for `shot-<timestamp>.png`. |
| `output` | `screenshotPath` | Variable with the saved file path. |

#### `push_file` / `pull_file`
| Node | Params |
| --- | --- |
| `push_file` | `localPath` (PC), `remotePath` (phone) |
| `pull_file` | `remotePath` (phone), `localPath` (PC; blank → temp folder), `output` (`pulledPath`) |

#### `wifi_toggle` / `airplane_toggle`
| Param | Default | Meaning |
| --- | --- | --- |
| `on` | `true` | Boolean-ish (`true`/`false`/`1`/`0`/`on`). Uses `svc wifi enable|disable` and airplane `settings put global airplane_mode_on` + broadcast. |

#### `volume`
| Param | Default | Meaning |
| --- | --- | --- |
| `level` | 0 | 0–15 for the chosen stream. |
| `stream` | `music` | `music`, `ring`, `alarm`, … (`media volume`, falling back to `cmd media_session volume`). |

#### `brightness`
| Param | Default | Meaning |
| --- | --- | --- |
| `level` | 0 | 0–255. Turns auto-brightness off (`screen_brightness_mode 0`) then sets `screen_brightness`. |

#### `notify`
Posts a notification on the phone with `cmd notification post -S bigtext`.
| Param | Default |
| --- | --- |
| `title` | `AdbFlow` |
| `text` | — |

#### `toast_pc`
Shows a toast in the AdbFlow web UI (no device needed).
| Param | Meaning |
| --- | --- |
| `message` | Text. |

#### `reboot`
Reboots the device (`adb shell reboot`). No params beyond `device`.

#### `clear_cache`
| Param | Default | Meaning |
| --- | --- | --- |
| `package` | `all` | A package, or `all` = every third-party package is run through `pm clear`. |

> **`pm clear` deletes app data for that package** (logins, settings, save games). With `all` it does that to
> every user-installed app. Only author this when the user explicitly asked for it, and say so in your notes.

### 3.3 Logic

#### `condition`
Params depend on `kind`:

**`kind: "compare"`** (default)
| Param | Meaning |
| --- | --- |
| `left` | Usually an interpolation, e.g. `{{shellResult}}`. |
| `op` | `==` `!=` `>` `>=` `<` `<=` `contains` `startsWith` `regex` |
| `right` | Compared value. `regex` compiles `right` as the pattern. |

Both sides numeric → numeric comparison; otherwise string comparison. Branches: `true`, `false`.

**`kind: "switch"`**
| Param | Meaning |
| --- | --- |
| `left` (or `value`) | Interpolated value to match. |
| `cases` | `"wifi=home,mobile=cell,airplane=off"` — `value=branch`, comma separated. |
| `fallback` | Branch when nothing matches (default `default`). |

Build an edge labelled with each branch you use (`home`, `cell`, …). The special branch `default` is the
fallback when a named branch has no edge.

**`kind: "device_state"`**
| `field` | Extra params | True when |
| --- | --- | --- |
| `battery` | `threshold`, `op` (default `<`) | Battery % compares to threshold. |
| `charging` | `value` (default `true`) | Battery status 2 (charging) or 5 (full). |
| `screen_on` | `value` (default `true`) | `mWakefulness=Awake`. |
| `network` | `value` (`wifi`, `mobile`, `airplane`, `none`) | `settings global` flags. |

Values come from a device snapshot taken when the run starts; without a device the condition is `false`
(logged as unknown).

**`kind: "time_window"`**
| Param | Meaning |
| --- | --- |
| `start` | `HH:MM` (default `00:00`) |
| `end` | `HH:MM` (default `23:59`); crossing midnight is supported (`22:00`–`06:00`). |
| `days` | `0`–`6`, Sunday = 0; array `[1,2,3]` or string `"1,2,3"`; blank = every day. |

**`kind: "location"`**
| Param | Meaning |
| --- | --- |
| `ssid` (or `value`) | Wi-Fi SSID to match, case-insensitive. Reads `dumpsys wifi`, sets `{{wifiSsid}}`. |

Branches: `true`, `false`.

#### `loop`
| Param | Default | Meaning |
| --- | --- | --- |
| `mode` | `count` | `count` or `items`. |
| `count` | 1 | Iterations for count mode (max 500). |
| `items` | — | JSON array, or a comma/newline separated list. |
| `itemVar` | `item` | Variable holding the current item; `<itemVar>Index` holds the 0-based index. |
| `max` | items length | Hard cap (max 1000). |

Branches: **`body`** (once per iteration) and **`after`** (when finished). Empty list → straight to `after`.
`{{item}}` for count mode is the 0-based number.

#### `loop_end`
No params. Jumps back to the enclosing `loop`. Its outgoing edge is never followed. Outside a loop it just
continues on `default`.

Canonical loop:

```json
{
  "name": "Loop example",
  "enabled": false,
  "deviceScope": "selected",
  "trigger": { "type": "manual" },
  "nodes": [
    { "id": "t", "type": "trigger", "params": { "triggerType": "manual" } },
    { "id": "lp", "type": "loop", "params": { "mode": "items", "items": ["a","b"], "itemVar": "item" } },
    { "id": "do", "type": "log", "params": { "message": "item {{item}}" } },
    { "id": "le", "type": "loop_end", "params": {} },
    { "id": "end", "type": "end", "params": {} }
  ],
  "edges": [
    { "from": "t", "to": "lp", "branch": "default" },
    { "from": "lp", "to": "do", "branch": "body" },
    { "from": "do", "to": "le", "branch": "default" },
    { "from": "lp", "to": "end", "branch": "after" },
    { "from": "le", "to": "lp", "branch": "default" }
  ]
}
```

(The `le → lp` edge is optional documentation; the jump is programmatic.)

#### `run_flow`
| Param | Default | Meaning |
| --- | --- | --- |
| `flowId` | — | Target flow **id or exact name**. |
| `device` | `selected` | Device passed to the sub-flow. |
| `output` | `subflowResult` | Gets the sub-flow's variables; `<output>Status` gets its status. |

Fails on unknown flow, recursion, or nesting deeper than 5.

#### `ai_prompt`
| Param | Default | Meaning |
| --- | --- | --- |
| `prompt` | — | User message (interpolated). |
| `system` | — | Optional system instruction. |
| `model` | Settings model | Overrides the model for this step. |
| `temperature` | 0.4 | |
| `timeout` | 60000 | ms. |
| `output` | `aiResult` | Model reply text. |

Requires an API key in **Settings → AI** (any OpenAI-compatible chat endpoint; Gemini by default). Without a
key the node fails with `AI step needs an API key in Settings → AI`. The key is never in the flow.

#### Plugin nodes
Any type registered by a `.mjs` file in `plugins/` runs as a node (`GET /api/plugins` lists them). Do not use
plugin types unless the user names one.

---

## 4. Triggers

`flow.trigger` drives scheduling; the trigger node's params should mirror it. The same `device` filter is
available on every trigger: blank / `any` = every device, otherwise a serial or serial substring.

| `type` | Fields | Fires |
| --- | --- | --- |
| `manual` | — | Only when the user presses **Run**. |
| `interval` | `everyMs` (min 5000) | Every N ms while enabled. |
| `daily` | `time` `"HH:MM"` | Once a day at that local time. |
| `cron` | `cron` `"m h dom mon dow"` | Standard 5-field cron (`*`, `a-b`, `a,b`, `*/n`, `a-b/n`; Sunday = 0 or 7). Checked every 20 s. |
| `device_connect` | `device` | A device becomes available to adb. |
| `device_disconnect` | `device` | A device disappears. |
| `battery_below` | `threshold`, `device` | Battery **crosses below** the threshold (checked every ~30 s). |
| `boot` | `device` | A device that just connected reports `sys.boot_completed=1` (once per connection). |
| `screen_on` | `device` | Wakefulness changes to Awake (~10 s polling). |
| `screen_off` | `device` | Wakefulness changes to asleep. |
| `app_foreground` | `package`, `device` | Foreground package changes and contains `package` (blank = any change). |
| `notification` | `package`, `contains`, `device` | A new notification appears; `contains` matches title+text. |
| `sms` | `address`, `device` | A new inbox message; `address` matched as a substring. |
| `call` | `address`, `device` | Call state becomes RINGING; `address` matched as a substring. |
| `file_change` | `path` (required), `device` | A file's mtime on the phone changes (polled ~10 s). |

Notification, SMS and call triggers read `dumpsys` / `content query` through the adb shell. On some Android
versions those queries are restricted; if nothing fires, check the run history and suggest a `screen_on` or
`device_connect` trigger instead. Polls also need the flow **enabled**.

---

## 5. Device targeting

`device` accepts:

| Value | Resolves to |
| --- | --- |
| omitted, `""`, `"selected"` | The serial the run was started for (the device picker, or the triggering device). |
| `"all"` | Same as selected per run — fan-out is a flow-level `deviceScope: "all"`, not a node param. |
| `"$mySerial"` | The value of variable `mySerial`. |
| any other string | Interpolated, then used as the serial. |

When the run has no device, device nodes fail with `No device connected (…)`; device-free nodes (log, HTTP,
variables, `toast_pc`, AI) still run. That makes "notify my PC if the phone is missing" flows possible.

---

## 6. Variables and interpolation

Every string param is interpolated with `{{ key }}`:

| Token | Value |
| --- | --- |
| `{{myVar}}` | Any flow/global variable, or a runtime variable (`shellResult`, `aiResult`, `httpResult`, `httpResultStatus`, `installResult`, `screenshotPath`, `pulledPath`, `wifiSsid`, `subflowResult`…). |
| `{{item}}` / `{{itemIndex}}` | Loop item and index (names follow `itemVar`). |
| `{{now}}` | ISO timestamp. |
| `{{date}}` | `YYYY-MM-DD`. |
| `{{time}}` | `HH:MM`. |
| `{{timestamp}}` | Milliseconds since epoch. |
| `{{deviceSerial}}` | Current device. |
| `{{deviceInfo.battery}}`, `.model`, `.brand`, `.android`, `.sdk`, `.width`, `.height`, `.batteryTemp`, `.screenOn`, `.network`, `.storage.avail`, … | Device snapshot taken at run start (when a device is attached). |

Unknown keys interpolate to an empty string; objects become JSON. Values are inserted raw — quote shell
arguments yourself when a variable could contain spaces.

#### `set_var`
| Param | Default | Meaning |
| --- | --- | --- |
| `key` | — | Variable name (interpolated). |
| `value` | — | Value (interpolated). |
| `valueType` | `string` | `string`, `number`, `boolean`, `json`. |
| `global` | `false` | `true` writes to `variables.json`, so it survives restarts and is shared by all flows. |

```json
{ "id": "v1", "type": "set_var",
  "params": { "key": "lastRun", "value": "{{now}}", "global": "true" } }
```

Variables set without `global` live only for the current run but are passed to `run_flow` sub-flows through
the `<output>` variable.

#### `http_request`
| Param | Default | Meaning |
| --- | --- | --- |
| `url` | — | Must start with `http://` or `https://`. |
| `method` | `GET` | |
| `headers` | — | JSON string, e.g. `"{\"Content-Type\":\"application/json\"}"`. |
| `body` | — | Raw string; default content type is JSON. |
| `timeout` | 15000 | ms. |
| `output` | `httpResult` | Response body; `<output>Status` gets the status code. |

2xx succeeds; anything else takes the `error` branch. The request is made **from the PC**, so it can reach
localhost services and the LAN.

---

## 7. Run behaviour

* **Start**: graph walk with retry, pause/resume and abort. Runs appear in history immediately.
* **Retry**: `flow.retry.attempts` extra attempts per failing node, `delayMs` apart.
* **Error**: after retries, the `error` edge is followed if present; otherwise the run stops (`error`).
* **Pause / stop**: `POST /api/runs/:id/pause|resume|stop`, or the run history buttons.
* **Overlap**: a flow never runs twice at once; trigger fires during a run are dropped.
* **History**: last 300 runs in `runs.json` (status, per-step log, variables, duration).
* **Step cap**: 2000 nodes; loops are capped at 1000 iterations.

---

## 8. REST API (for scripts and other agents)

Base `http://127.0.0.1:8790`. If the server was started with a token (LAN mode writes `.adbflow-token`),
send `x-adbflow-token: <token>` — `/api/health` and static files stay open.

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | Version, adb status, devices, flow counts, plugins. |
| `GET /api/flows` | All flows. |
| `POST /api/flows` | Create; body = flow. Runs `validateFlow`. |
| `GET/PUT/DELETE /api/flows/:id` | Read / replace / delete. |
| `POST /api/flows/import` | Import `{flow}` / `{flows}` / bare flow / array. Assigns new ids, forces `enabled:false`, validates each. |
| `GET /api/flows/:id/export` | `{format,version,flow}` download. |
| `POST /api/flows/run` | `{flowId, deviceSerial?}` → `202`, runs in background. |
| `POST /api/flows/stop` | `{flowId}` stops its active runs. |
| `POST /api/flows/toggle` | `{flowId, enabled}` schedules or unschedules. |
| `GET /api/runs?flowId=&limit=` | Run history (default 100, max 500). |
| `GET /api/runs/:id` | One run with steps and variables. |
| `POST /api/runs/:id/pause` / `resume` / `stop` | Live control. |
| `GET/POST /api/variables` | Read; `{key, value}` or `{key, delete:true}`. |
| `GET /api/triggers` | Trigger catalogue + enabled flows. |
| `GET /api/templates`, `POST /api/templates/apply {id}` | 276 offline starter flows. |
| `GET /api/plugins`, `POST /api/plugins/reload` | Plugin actions. |
| `GET /api/devices`, `GET /api/device/info?serial=`, `GET /api/screenshot?serial=` | Device introspection. |
| `POST /api/shell` | `{serial, command, timeout?}` — test a command before putting it in a flow. |
| `GET /api/events` | SSE: `step`, `done`, `run`, `toast`, `error` events. |

Validation failures return `400 { "error": "…" }` listing every problem, e.g.
`name is required; edge to unknown node n9`.

---

## 9. Safety rules to apply when authoring

Mention these in your plain-language summary, not as JSON comments (JSON has none):

1. `clear_cache` with `all`, `uninstall_app`, `reboot`, `airplane_toggle`, file deletion and `push_file`
   over a system path are destructive. Never add them to a flow the user did not ask for.
2. Coordinates in `tap`/`swipe` are device pixels. Suggest the Shell node with `wm size` when the user is
   guessing, and note the values must be re-checked per phone.
3. `install_apk` needs a real path on the PC that runs AdbFlow, not on the phone.
4. Flows stay disabled after import; the user must press **Enable** for time/event triggers to fire.
5. AI and HTTP nodes can send data off the machine. Say so when a flow ships data anywhere.

---

## 10. Recipes

Each is import-ready. Swap the placeholder package names and coordinates.

### 10.1 Battery saver at 20 %

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Battery saver at 20%",
    "description": "Drops Wi-Fi, dims the screen and notifies the phone when the battery crosses 20%.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "battery_below", "threshold": 20 },
    "variables": {},
    "retry": { "attempts": 1, "delayMs": 2000 },
    "screenshotOnError": false,
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "battery_below", "threshold": 20 } },
      { "id": "wifi", "type": "wifi_toggle", "params": { "on": false } },
      { "id": "dim", "type": "brightness", "params": { "level": 40 } },
      { "id": "say", "type": "notify", "params": { "title": "Battery low", "text": "Battery saver applied ({{deviceInfo.battery}}%)." } },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "wifi", "branch": "default" },
      { "from": "wifi", "to": "dim", "branch": "default" },
      { "from": "dim", "to": "say", "branch": "default" },
      { "from": "say", "to": "end", "branch": "default" }
    ]
  }
}
```

### 10.2 Nightly DND-style silent hours

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Silent hours 22:00",
    "description": "Mutes media and ring volume at 22:00 every night.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "cron", "cron": "0 22 * * *" },
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "cron", "cron": "0 22 * * *" } },
      { "id": "m", "type": "volume", "params": { "level": 0, "stream": "music" } },
      { "id": "r", "type": "volume", "params": { "level": 0, "stream": "ring" } },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "m", "branch": "default" },
      { "from": "m", "to": "r", "branch": "default" },
      { "from": "r", "to": "end", "branch": "default" }
    ]
  }
}
```

### 10.3 Open an app and tap through a daily login

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Open app daily",
    "description": "Launches the app, waits, taps the first field and types a name.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "daily", "time": "08:30" },
    "retry": { "attempts": 1, "delayMs": 3000 },
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "daily", "time": "08:30" } },
      { "id": "launch", "type": "launch_app", "params": { "package": "com.example.app" } },
      { "id": "wait", "type": "delay", "params": { "ms": 4000 } },
      { "id": "tap1", "type": "tap", "params": { "x": 540, "y": 1200 } },
      { "id": "type1", "type": "text", "params": { "text": "hello" } },
      { "id": "home", "type": "key", "params": { "keycode": "KEYCODE_HOME" } },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "launch", "branch": "default" },
      { "from": "launch", "to": "wait", "branch": "default" },
      { "from": "wait", "to": "tap1", "branch": "default" },
      { "from": "tap1", "to": "type1", "branch": "default" },
      { "from": "type1", "to": "home", "branch": "default" },
      { "from": "home", "to": "end", "branch": "default" }
    ]
  }
}
```

### 10.4 Loop over packages and force-stop each

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Stop distracting apps",
    "description": "Force-stops a list of packages, logging each result.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "manual" },
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "manual" } },
      { "id": "lp", "type": "loop", "params": { "mode": "items", "items": "com.instagram.android,com.twitter.android,com.zhiliaoapp.musically", "itemVar": "pkg" } },
      { "id": "stop", "type": "stop_app", "params": { "package": "{{pkg}}" } },
      { "id": "log", "type": "log", "params": { "message": "stopped {{pkg}}" } },
      { "id": "le", "type": "loop_end", "params": {} },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "lp", "branch": "default" },
      { "from": "lp", "to": "stop", "branch": "body" },
      { "from": "stop", "to": "log", "branch": "default" },
      { "from": "log", "to": "le", "branch": "default" },
      { "from": "lp", "to": "end", "branch": "after" },
      { "from": "le", "to": "lp", "branch": "default" }
    ]
  }
}
```

### 10.5 Screen state decides the brightness

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Bright only when awake",
    "description": "On manual run: checks whether the screen is on and sets brightness accordingly.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "manual" },
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "manual" } },
      { "id": "c", "type": "condition", "params": { "kind": "device_state", "field": "screen_on", "value": "true" } },
      { "id": "bright", "type": "brightness", "params": { "level": 200 } },
      { "id": "skip", "type": "log", "params": { "message": "screen is off, nothing to do" } },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "c", "branch": "default" },
      { "from": "c", "to": "bright", "branch": "true" },
      { "from": "c", "to": "skip", "branch": "false" },
      { "from": "bright", "to": "end", "branch": "default" },
      { "from": "skip", "to": "end", "branch": "default" }
    ]
  }
}
```

### 10.6 Home Wi-Fi detected → PC toast, else mobile data note

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Home Wi-Fi check",
    "description": "When a device connects, checks the SSID and toasts on the PC.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "device_connect" },
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "device_connect" } },
      { "id": "c", "type": "condition", "params": { "kind": "location", "ssid": "MyHomeWifi" } },
      { "id": "yes", "type": "toast_pc", "params": { "message": "At home on {{wifiSsid}}" } },
      { "id": "no", "type": "toast_pc", "params": { "message": "Not on home Wi-Fi ({{deviceInfo.network}})" } },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "c", "branch": "default" },
      { "from": "c", "to": "yes", "branch": "true" },
      { "from": "c", "to": "no", "branch": "false" },
      { "from": "yes", "to": "end", "branch": "default" },
      { "from": "no", "to": "end", "branch": "default" }
    ]
  }
}
```

### 10.7 HTTP health check with recovery branch

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Service health check",
    "description": "Every 10 minutes pings a URL; logs the status and degrades gracefully on failure.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "interval", "everyMs": 600000 },
    "retry": { "attempts": 1, "delayMs": 1500 },
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "interval", "everyMs": 600000 } },
      { "id": "req", "type": "http_request", "params": { "url": "https://example.com/health", "method": "GET", "timeout": 10000, "output": "health" } },
      { "id": "ok", "type": "log", "params": { "message": "health {{healthStatus}}: {{health}}" } },
      { "id": "bad", "type": "toast_pc", "params": { "message": "Health check failed: {{healthStatus}}" } },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "req", "branch": "default" },
      { "from": "req", "to": "ok", "branch": "default" },
      { "from": "req", "to": "bad", "branch": "error" },
      { "from": "ok", "to": "end", "branch": "default" },
      { "from": "bad", "to": "end", "branch": "default" }
    ]
  }
}
```

### 10.8 AI summary pushed to the phone

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Daily AI nudge",
    "description": "Asks the configured AI endpoint for a one-line nudge and posts it as a phone notification.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "daily", "time": "09:00" },
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "daily", "time": "09:00" } },
      { "id": "ai", "type": "ai_prompt", "params": { "prompt": "Give me one short, practical nudge for today. Max 12 words.", "system": "You write terse daily nudges.", "temperature": 0.6, "output": "nudge" } },
      { "id": "say", "type": "notify", "params": { "title": "Today", "text": "{{nudge}}" } },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "ai", "branch": "default" },
      { "from": "ai", "to": "say", "branch": "default" },
      { "from": "say", "to": "end", "branch": "default" }
    ]
  }
}
```

### 10.9 Sub-flow call

```json
{
  "format": "adbflow-flow",
  "version": 2,
  "flow": {
    "name": "Connect then tidy",
    "description": "Runs the saved flow named 'Stop distracting apps' for a freshly connected device.",
    "enabled": false,
    "deviceScope": "selected",
    "trigger": { "type": "device_connect" },
    "nodes": [
      { "id": "t", "type": "trigger", "params": { "triggerType": "device_connect" } },
      { "id": "sub", "type": "run_flow", "params": { "flowId": "Stop distracting apps", "device": "selected", "output": "tidy" } },
      { "id": "end", "type": "end", "params": {} }
    ],
    "edges": [
      { "from": "t", "to": "sub", "branch": "default" },
      { "from": "sub", "to": "end", "branch": "default" }
    ]
  }
}
```

---

## 11. Validation checklist

Run this over your JSON before answering:

- [ ] Valid JSON (no comments, no trailing commas).
- [ ] `name` is a non-empty string.
- [ ] `trigger.type` is one of the 15 types; `cron` has 5 fields; `file_change` has `path`; `interval` has
      `everyMs ≥ 5000`; `daily` has `HH:MM`.
- [ ] The trigger node exists and its `params.triggerType` matches `flow.trigger.type`; its other fields match too.
- [ ] Every `node.id` is unique; every edge `from`/`to` is an existing id.
- [ ] Every `condition` has `true` and `false` edges; every `loop` has `body` and `after` edges and a matching
      `loop_end` inside the body; `after` points at a real node (usually `end`).
- [ ] Risky steps have an `error` edge, or the summary says a failure stops the run.
- [ ] Device nodes have `device` values you intend (`selected` is fine to omit).
- [ ] `enabled` is `false`.
- [ ] No keys, tokens or passwords anywhere in the flow.
- [ ] Variables you reference with `{{…}}` are set earlier (or are documented built-ins).

---

## 12. Common errors → fixes

| Message / symptom | Cause and fix |
| --- | --- |
| `flow needs a trigger node` | Add a node of type `trigger` (or `start`). |
| `edge to unknown node n9` | An edge points at an id you renamed or never added. |
| `duplicate node id` | Two nodes share an id; ids must be unique. |
| `cron expression must have 5 fields…` | Use exactly `m h dom mon dow`. |
| `file change trigger needs a device path` | Set `flow.trigger.path`. |
| Import 400 `name is required` | Fill in `flow.name`. |
| Run: `No device connected (tap needs a device)` | AdbFlow has no authorised device, or the node needs `device`. |
| Run: `unknown node type: x` | Not a built-in and not a loaded plugin. |
| Run stops after a condition with no message | Missing `true`/`false` edge: it fell through and the flow ended. |
| `node has no "after" branch — flow ends` | Loop's `after` edge missing or mislabelled. |
| `AI step needs an API key in Settings → AI` | The user must add a key in Settings. |
| Loop repeats forever | `loop_end` missing from the body, or edges skipped it. |
| Trigger never fires | Flow is disabled, the server was restarted before enabling, or event polling is restricted on that Android build. |

---

## 13. Limits

| Limit | Value |
| --- | --- |
| Steps per run | 2000 |
| Loop iterations | 1000 (count mode ≤ 500) |
| Sub-flow nesting | 5, no recursion |
| Delay | 60 s per node |
| Run history | 300 runs |
| Import size | up to 200 MB request body (keep flows small anyway) |
| Interval trigger | ≥ 5 s |
| Cron tick | 20 s |
| Event poll | ~10 s; battery ~30 s; device list ~5 s |

---

## 14. Shell cheat sheet (for `shell` nodes)

| Goal | Command |
| --- | --- |
| Screen size | `wm size` |
| Battery | `dumpsys battery` |
| Thermal zone | `cat /sys/class/thermal/thermal_zone0/temp` |
| Wi-Fi state | `settings get global wifi_on` |
| Mobile data | `svc data enable` / `svc data disable` |
| DND on/off | `cmd notification set_dnd on` / `off` |
| Airplane mode | `settings put global airplane_mode_on 1` + `am broadcast -a android.intent.action.AIRPLANE_MODE --ez state true` |
| Stop an app | `am force-stop com.example.app` |
| Clear app data | `pm clear com.example.app` (**destructive**) |
| List 3rd-party apps | `pm list packages -3` |
| Current activity | `dumpsys activity activities \| grep mResumedActivity` |
| Wake screen | `input keyevent KEYCODE_WAKEUP` |
| Screenshot to folder | `screencap -p /sdcard/shot.png` (the screenshot node is easier) |
| Media volume | `media volume --stream music --set 5` |

Prefer built-in nodes over `shell` when one exists: they handle errors, output variables and Android-version
fallbacks.

---

## 15. Style for your answer

1. One sentence saying what the flow does.
2. The ` ```json ` block (single import-ready object).
3. "How to use": Import JSON → find it in the flow list → check devices/coords → Enable.
4. "Notes": permissions, destructive steps, Android-version caveats, and what to adjust per phone.

Keep the JSON compact but readable: one node per line, `params` inline. Do not add fields AdbFlow ignores
beyond `x`/`y`.
