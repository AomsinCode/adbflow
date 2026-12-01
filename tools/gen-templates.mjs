/**
 * Builds templates/flows.json (the starter flow library).
 * Run: node tools/gen-templates.mjs
 *
 * Every template is a plain flow graph (trigger -> nodes -> end) using only the
 * node types implemented in lib/flow-engine.js, so anything here can be applied,
 * edited in the builder and run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', 'templates', 'flows.json');

const C = {
  sys: 'Device & System',
  net: 'Network & Connectivity',
  media: 'Media & Camera',
  files: 'Files & Storage',
  apps: 'Apps & Launch',
  focus: 'Productivity & Focus',
  sec: 'Security & Privacy',
  data: 'Data & Web',
  routine: 'Health & Routine',
  multi: 'Multi-device',
  dev: 'Developer/Debug',
  alerts: 'Alerts & Notifications',
  input: 'Input & Gestures',
  perf: 'Performance & Diagnostics',
};

// ---- step helpers ----
const sh = (command, extra = {}) => ['shell', { command, ...extra }];
const log = (message) => ['log', { message }];
const wait = (ms) => ['delay', { ms }];
const setVar = (key, value, extra = {}) => ['set_var', { key, value, ...extra }];
const http = (url, extra = {}) => ['http_request', { url, ...extra }];
const key = (keycode) => ['key', { keycode }];
const launch = (pkg) => ['launch_app', { package: pkg }];
const stopApp = (pkg) => ['stop_app', { package: pkg }];
const notify = (title, text) => ['notify', { title, text }];
const toast = (message) => ['toast_pc', { message }];
const tap = (x, y) => ['tap', { x, y }];
const swipe = (x1, y1, x2, y2, duration = 300) => ['swipe', { x1, y1, x2, y2, duration }];
const shot = (extra = {}) => ['screenshot', { dir: 'C:/adbflow-shots', ...extra }];
const wifi = (on) => ['wifi_toggle', { on }];
const airplane = (on) => ['airplane_toggle', { on }];
const volume = (level, stream = 'music') => ['volume', { level, stream }];
const brightness = (level) => ['brightness', { level }];
const reboot = () => ['reboot', {}];
const install = (apkPath) => ['install_apk', { apkPath }];
const uninstall = (pkg, keepData = false) => ['uninstall_app', { package: pkg, keepData }];
const cacheClear = (pkg) => ['clear_cache', { package: pkg }];
const keys = (codes) => sh(`input keyevent ${codes.join(' ')}`);

// ---- condition helpers ----
const cmp = (left, op, right) => ({ kind: 'compare', left, op, right });
const batt = (op, threshold) => ({ kind: 'device_state', field: 'battery', op, threshold });
const win = (start, end, days) => ({ kind: 'time_window', start, end, ...(days ? { days } : {}) });
const iff = (params, then = [], otherwise = []) => ({ if: params, then, else: otherwise });

// ---- triggers ----
const manual = { type: 'manual' };
const every = (ms) => ({ type: 'interval', everyMs: ms });
const daily = (time) => ({ type: 'daily', time });
const onConnect = { type: 'device_connect' };
const onDisconnect = { type: 'device_disconnect' };
const lowBattery = (threshold) => ({ type: 'battery_below', threshold });
const cron = (expr) => ({ type: 'cron', cron: expr });

const MIN = 60000;
const HOUR = 60 * MIN;

// ---- template table: [category, name, description, trigger, steps, opts?] ----
const T = [
  // ===== Device & System =====
  [C.sys, 'Battery saver at 20%', 'Drops Wi-Fi, dims the screen and notifies when the battery falls below 20%.',
    lowBattery(20), [wifi(false), brightness(40), notify('Battery low', 'Battery saver applied at 20%')]],

  [C.sys, 'Critical battery at 10%', 'Last-call alerts on both the phone and the PC when the battery hits 10%.',
    lowBattery(10), [brightness(10), notify('Battery critical', 'Charge now — 10% left'), toast('Phone battery critical (10%)')]],

  [C.sys, 'Battery full alert', 'Checks every 10 minutes and notifies once the battery reaches 100%.',
    every(10 * MIN), [iff(batt('>=', 100), [notify('Battery full', 'You can unplug the charger')])]],

  [C.sys, 'Keep screen awake while charging', 'Disables the screen timeout when the device connects on power.',
    onConnect, [
      iff({ kind: 'device_state', field: 'charging', value: true }, [
        sh('settings put system screen_off_timeout 2147483647'),
        notify('Stay awake', 'Screen will not time out while charging'),
      ], [log('not charging, nothing to do')]),
    ]],

  [C.sys, 'Restore 30 s screen timeout', 'Puts the screen timeout back to the Android default.',
    manual, [sh('settings put system screen_off_timeout 30000'), notify('Screen timeout', 'Back to 30 seconds')]],

  [C.sys, 'Nightly reboot at 03:00', 'Reboots the phone every night inside a 03:00–03:05 guard window.',
    daily('03:00'), [iff(win('03:00', '03:05'), [reboot()])], { retry: { attempts: 0, delayMs: 1000 } }],

  [C.sys, 'Weekly reboot on Sunday 03:00', 'Reboots only when the daily 03:00 check lands on a Sunday.',
    daily('03:00'), [iff(win('03:00', '03:05', [0]), [reboot()], [log('not Sunday, skip reboot')])],
    { retry: { attempts: 0, delayMs: 1000 } }],

  [C.sys, 'Clear all app caches nightly', 'Runs pm clear for every third-party app at 03:30.',
    daily('03:30'), [['clear_cache', { package: 'all' }], log('nightly cache clear finished')]],

  [C.sys, 'Dim screen at 21:00', 'Lowers brightness in the evening.', daily('21:00'), [brightness(45), log('evening brightness applied')]],

  [C.sys, 'Bright screen at 07:00', 'Raises brightness in the morning.', daily('07:00'), [brightness(170), log('morning brightness applied')]],

  [C.sys, 'Silent hours 22:00–07:00', 'Mutes the ringer during the night window.',
    daily('22:00'), [iff(win('22:00', '07:00'), [volume(0, 'ring'), notify('Silent hours', 'Ringer muted until 07:00')])]],

  [C.sys, 'Thermal alert', 'Reads the first thermal zone every 15 minutes and warns above 55 °C.',
    every(15 * MIN), [
      sh('cat /sys/class/thermal/thermal_zone0/temp', { output: 'temp' }),
      iff(cmp('{{temp}}', '>', '55000'), [notify('Device is hot', 'Thermal zone at {{temp}} (0.001 °C)')]),
    ]],

  [C.sys, 'Lock auto-rotate', 'Pins the screen orientation.', manual,
    [sh('settings put system accelerometer_rotation 0'), notify('Rotation locked', 'Auto-rotate is off')]],

  [C.sys, 'Unlock auto-rotate', 'Re-enables automatic rotation.', manual,
    [sh('settings put system accelerometer_rotation 1'), notify('Rotation unlocked', 'Auto-rotate is on')]],

  // ===== Network & Connectivity =====
  [C.net, 'Wi-Fi on when a device connects', 'Makes sure Wi-Fi is enabled as soon as the phone attaches.',
    onConnect, [wifi(true), log('Wi-Fi enabled on connect')]],

  [C.net, 'Wi-Fi off at 00:30', 'Turns Wi-Fi off overnight.', daily('00:30'), [wifi(false), log('Wi-Fi off for the night')]],

  [C.net, 'Wi-Fi on at 07:00', 'Turns Wi-Fi back on in the morning.', daily('07:00'), [wifi(true), log('Wi-Fi back on')]],

  [C.net, 'Airplane mode at 23:30', 'Enables airplane mode for the night.', daily('23:30'),
    [airplane(true), notify('Airplane mode', 'Radio off until morning')]],

  [C.net, 'Airplane mode off at 06:30', 'Disables airplane mode in the morning.', daily('06:30'),
    [airplane(false), notify('Good morning', 'Airplane mode off')]],

  [C.net, 'Restart Wi-Fi', 'Cycles the Wi-Fi radio to recover a stuck connection.', manual,
    [wifi(false), wait(3000), wifi(true), log('Wi-Fi restarted')]],

  [C.net, 'Mobile data on', 'Enables cellular data.', manual, [sh('svc data enable'), log('mobile data enabled')]],

  [C.net, 'Mobile data off', 'Disables cellular data.', manual, [sh('svc data disable'), log('mobile data disabled')]],

  [C.net, 'Connectivity ping every 5 min', 'Pings 8.8.8.8 and logs whether the phone has internet.',
    every(5 * MIN), [
      sh('ping -c 1 -W 2 8.8.8.8', { output: 'ping' }),
      iff(cmp('{{pingCode}}', '==', '0'), [log('online')], [log('offline — ping failed')]),
    ]],

  [C.net, 'Reconnect Wi-Fi when the ping fails', 'Cycles Wi-Fi only if the connectivity check fails.',
    every(10 * MIN), [
      sh('ping -c 1 -W 2 1.1.1.1', { output: 'ping' }),
      iff(cmp('{{pingCode}}', '!=', '0'), [wifi(false), wait(4000), wifi(true), toast('Wi-Fi was stuck — restarted')]),
    ]],

  [C.net, 'Public IP logger', 'Stores the current public IP in a global variable every hour.',
    every(HOUR), [
      http('https://api.ipify.org', { output: 'ip' }),
      setVar('publicIp', '{{ip}}', { global: true }),
      log('public IP is {{ip}}'),
    ]],

  [C.net, 'Wi-Fi SSID logger', 'Reads the connected SSID from dumpsys wifi.', manual,
    [sh("dumpsys wifi | grep -m1 'SSID'", { output: 'ssid' }), log('connected SSID: {{ssid}}')]],

  [C.net, 'Connection check on connect', 'Requests a tiny URL when a device attaches and logs the HTTP status.',
    onConnect, [http('https://1.1.1.1', { output: 'check', timeout: 8000 }), log('connect check HTTP {{checkStatus}}')]],

  [C.net, 'Webhook on device connect', 'POSTs a JSON payload to any webhook when a phone connects.',
    onConnect, [
      http('https://example.com/adbflow/webhook', {
        method: 'POST', output: 'hook',
        headers: '{"Content-Type":"application/json"}',
        body: '{"event":"device_connect","serial":"{{device.serial}}","time":"{{now}}"}',
      }),
      log('webhook HTTP {{hookStatus}}'),
    ]],

  // ===== Media & Camera =====
  [C.media, 'Daily screenshot at 09:00', 'Captures the screen every morning to C:/adbflow-shots.',
    daily('09:00'), [shot(), log('saved {{screenshotPath}}')]],

  [C.media, 'Screenshot every 30 min', 'Periodic screen capture for time-lapse or evidence.', every(30 * MIN),
    [shot(), log('saved {{screenshotPath}}')]],

  [C.media, 'Screenshot on connect', 'Takes a picture of the screen whenever the phone connects.', onConnect,
    [shot(), log('connect screenshot {{screenshotPath}}')]],

  [C.media, 'Alarm volume to max', 'Sets the alarm stream to 15.', manual, [volume(15, 'alarm'), log('alarm volume maxed')]],

  [C.media, 'Mute media playback', 'Sets media volume to 0.', manual, [volume(0, 'music'), log('media muted')]],

  [C.media, 'Play / pause media', 'Sends the media play-pause key.', manual, [key('KEYCODE_MEDIA_PLAY_PAUSE')]],

  [C.media, 'Next track', 'Skips to the next song.', manual, [key('KEYCODE_MEDIA_NEXT')]],

  [C.media, 'Launch camera and shoot', 'Opens the camera app, waits, then taps the shutter area.', manual,
    [launch('com.android.camera'), wait(2500), tap(540, 1800), log('camera triggered')]],

  [C.media, 'Brightness max for photos', 'Sets the display to full brightness before shooting.', manual,
    [brightness(255), log('brightness maxed')]],

  // ===== Files & Storage =====
  [C.files, 'Storage report at 08:00', 'Logs free space on /sdcard every morning.', daily('08:00'),
    [sh('df -h /sdcard', { output: 'storage' }), log('storage: {{storage}}')]],

  [C.files, 'Low storage alert', 'Warns when free space reports in megabytes (heuristic for a nearly full card).',
    every(HOUR), [
      sh("df /sdcard | tail -1 | tr -s ' ' | cut -d' ' -f4", { output: 'free' }),
      iff(cmp('{{free}}', 'contains', 'M'), [notify('Storage low', 'Only {{free}} free on /sdcard')]),
    ]],

  [C.files, 'List camera folder', 'Dumps the DCIM/Camera listing into the run log.', manual,
    [sh('ls -la /sdcard/DCIM/Camera', { output: 'files' }), log('{{files}}')]],

  [C.files, 'Pull a file from Downloads', 'Downloads /sdcard/Download/sample.txt to C:/adbflow-downloads.',
    manual, [['pull_file', { remotePath: '/sdcard/Download/sample.txt', localPath: 'C:/adbflow-downloads/sample.txt' }],
      log('saved {{pulledPath}}')]],

  [C.files, 'Push a file to Downloads', 'Uploads C:/adbflow-inbox/push.txt to the phone.',
    manual, [['push_file', { localPath: 'C:/adbflow-inbox/push.txt', remotePath: '/sdcard/Download/push.txt' }],
      log('file pushed')]],

  [C.files, 'Export recent logcat', 'Stores the last 800 log lines in a global variable.', manual,
    [sh('logcat -d -t 800', { output: 'logcat' }), setVar('lastLogcat', '{{logcat}}', { global: true }), log('logcat exported')]],

  [C.files, 'App inventory backup', 'Saves the installed third-party package list every night at 04:00.', daily('04:00'),
    [sh('pm list packages -3', { output: 'apps' }), setVar('appList', '{{apps}}', { global: true }), log('inventory saved')]],

  [C.files, 'Clear the Download folder', 'Deletes everything in /sdcard/Download. Destructive — read before enabling.',
    manual, [iff(win('00:00', '23:59'), [sh('rm -rf /sdcard/Download/*'), log('Download cleared')])]],

  [C.files, 'List 10 largest files in Download', 'Finds space hogs before you clean up.', manual,
    [sh('du -h /sdcard/Download/* 2>/dev/null | sort -rh | head -10', { output: 'big' }), log('{{big}}')]],

  [C.files, 'Data partition usage', 'Shows how full /data is.', manual,
    [sh('df -h /data', { output: 'data' }), log('{{data}}')]],

  [C.files, 'Backup screenshots folder', 'Lists the screenshot folder and reports the newest entries.', daily('21:30'),
    [sh('ls -t /sdcard/Pictures/Screenshots | head -5', { output: 'shots' }), log('newest screenshots: {{shots}}')]],

  // ===== Apps & Launch =====
  [C.apps, 'Open the camera', 'Launches the default camera app.', manual, [launch('com.android.camera')]],

  [C.apps, 'Open the dialer', 'Opens the phone app with a number prefilled.', manual,
    [sh('am start -a android.intent.action.DIAL -d tel:100'), log('dialer opened')]],

  [C.apps, 'Open Android settings', 'Jumps straight to the settings app.', manual,
    [sh('am start -a android.settings.SETTINGS'), log('settings opened')]],

  [C.apps, 'Open a URL in the browser', 'Opens example.com in the default browser.', manual,
    [sh('am start -a android.intent.action.VIEW -d https://example.com'), log('URL opened')]],

  [C.apps, 'Open YouTube', 'Launches the YouTube app.', manual, [launch('com.google.android.youtube')]],

  [C.apps, 'Navigate to Bangkok in Maps', 'Opens a geo: intent for Bangkok.', manual,
    [sh('am start -a android.intent.action.VIEW -d "geo:0,0?q=Bangkok"'), log('maps opened')]],

  [C.apps, 'Force-stop social apps', 'Stops Instagram, TikTok and X.', manual,
    [stopApp('com.instagram.android'), stopApp('com.zhiliaoapp.musically'), stopApp('com.twitter.android'), log('social apps stopped')]],

  [C.apps, 'Launch an app then screenshot', 'Useful for visual regression checks after a build.', manual,
    [launch('com.android.settings'), wait(2000), shot(), log('saved {{screenshotPath}}')]],

  [C.apps, 'Close the foreground app', 'Two back presses to leave whatever is open.', manual,
    [key('KEYCODE_BACK'), wait(600), key('KEYCODE_BACK')]],

  [C.apps, 'Open the notification shade', 'Pulls down the status bar.', manual,
    [sh('cmd statusbar expand-notifications'), log('shade opened')]],

  [C.apps, 'Collapse the notification shade', 'Closes the status bar.', manual,
    [sh('cmd statusbar collapse'), log('shade collapsed')]],

  [C.apps, 'Go home', 'Sends the home key.', manual, [key('KEYCODE_HOME')]],

  // ===== Productivity & Focus =====
  [C.focus, 'Focus mode on', 'Enables Do Not Disturb.', manual, [sh('settings put global zen_mode 1'), notify('Focus on', 'Do Not Disturb enabled')]],

  [C.focus, 'Focus mode off', 'Disables Do Not Disturb.', manual, [sh('settings put global zen_mode 0'), notify('Focus off', 'Notifications are back')]],

  [C.focus, 'Weekday DND at 09:00', 'Silences notifications on weekday mornings.', daily('09:00'),
    [iff(win('09:00', '18:00', [1, 2, 3, 4, 5]), [sh('settings put global zen_mode 1'), log('weekday DND on')])]],

  [C.focus, 'DND off at 18:00', 'Ends the work day quietly.', daily('18:00'), [sh('settings put global zen_mode 0'), log('DND off')]],

  [C.focus, '25-minute break timer', 'Fires a notification every 25 minutes so you stand up and look away.',
    every(25 * MIN), [notify('Break', 'Look 20 feet away for 20 seconds')]],

  [C.focus, 'Hourly stand-up reminder', 'One notification an hour to move.', every(HOUR),
    [notify('Stand up', 'Move for two minutes')]],

  [C.focus, 'Water reminder every 2 h', 'Hydration nudge every two hours.', every(2 * HOUR),
    [notify('Water', 'Time for a glass of water')]],

  [C.focus, 'Open the calendar at 08:00', 'Puts today\'s schedule in front of you.', daily('08:00'),
    [launch('com.google.android.calendar')]],

  [C.focus, 'End-of-day summary', 'Reports battery and screen state at 18:30 on the phone and the PC.',
    daily('18:30'), [
      sh('dumpsys battery | grep -E "level|status"', { output: 'batt' }),
      notify('Day is done', '{{batt}}'),
      toast('Phone at {{batt}}'),
    ]],

  [C.focus, 'Lock the screen at midnight', 'Hits the power key at 23:59.', daily('23:59'), [key('KEYCODE_POWER')]],

  // ===== Security & Privacy =====
  [C.sec, 'Lock the phone at 23:45', 'Guarantees the device is locked overnight.', daily('23:45'),
    [iff(win('23:45', '23:59'), [key('KEYCODE_POWER'), log('device locked')])]],

  [C.sec, 'Mute the microphone', 'Sets the system mic-mute flag where the ROM supports it.', manual,
    [sh('settings put secure mic_mute 1'), notify('Microphone', 'Mic muted')]],

  [C.sec, 'Unmute the microphone', 'Clears the mic-mute flag.', manual,
    [sh('settings put secure mic_mute 0'), notify('Microphone', 'Mic active')]],

  [C.sec, 'Disable Bluetooth', 'Turns the Bluetooth radio off.', manual, [sh('svc bluetooth disable'), log('bluetooth off')]],

  [C.sec, 'Enable Bluetooth', 'Turns the Bluetooth radio on.', manual, [sh('svc bluetooth enable'), log('bluetooth on')]],

  [C.sec, 'Screen off now', 'Sends the power key.', manual, [key('KEYCODE_POWER')]],

  [C.sec, 'Check whether ADB is still enabled', 'Logs the global adb_enabled flag so you notice debug access left on.', daily('12:00'),
    [sh('settings get global adb_enabled', { output: 'adbEnabled' }), log('adb_enabled = {{adbEnabled}}')]],

  [C.sec, 'Airplane mode overnight', 'Kills all radios at 23:00 for a quieter, less exposed night.', daily('23:00'),
    [airplane(true), notify('Radios off', 'Airplane mode for the night')]],

  // ===== Data & Web =====
  [C.data, 'Daily weather notification', 'Fetches a one-line forecast from wttr.in at 08:00.',
    daily('08:00'), [http('https://wttr.in/Bangkok?format=3', { output: 'weather' }), notify('Weather', '{{weather}}')]],

  [C.data, 'Weather every 3 hours', 'Refreshes the forecast and logs it.', every(3 * HOUR),
    [http('https://wttr.in/Bangkok?format=3', { output: 'weather' }), log('{{weather}}')]],

  [C.data, 'Website uptime check', 'Hits example.com every five minutes and warns on a non-200.', every(5 * MIN), [
    http('https://example.com', { output: 'site', timeout: 10000 }),
    iff(cmp('{{siteStatus}}', '==', '200'), [log('site up')], [notify('Site down', 'example.com returned {{siteStatus}}')]),
  ]],

  [C.data, 'Public IP change alert', 'Notifies when the public IP differs from the stored one.', every(HOUR), [
    http('https://api.ipify.org', { output: 'ip' }),
    iff(cmp('{{publicIp}}', '!=', '{{ip}}'), [setVar('publicIp', '{{ip}}', { global: true }), notify('New public IP', '{{ip}}')]),
  ]],

  [C.data, 'Crypto price log', 'Polls a price every 15 minutes and logs it.', every(15 * MIN), [
    http('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd', { output: 'price' }),
    log('BTC: {{price}}'),
  ]],

  [C.data, 'Daily quote', 'Fetches a random quote and shows it as a notification at 07:30.', daily('07:30'), [
    http('https://zenquotes.io/api/random', { output: 'quote' }),
    notify('Quote of the day', '{{quote}}'),
  ]],

  [C.data, 'Home Assistant webhook', 'Triggers a Home Assistant automation over HTTP.', manual, [
    http('http://homeassistant.local:8123/api/webhook/adbflow', {
      method: 'POST',
      headers: '{"Content-Type":"application/json"}',
      body: '{"action":"run","serial":"{{device.serial}}"}',
      output: 'ha',
    }),
    log('home assistant HTTP {{haStatus}}'),
  ]],

  [C.data, 'GitHub repo stats', 'Fetches repo metadata daily and stores it in a variable.', daily('09:00'), [
    http('https://api.github.com/repos/nodejs/node', { output: 'repo', headers: '{"User-Agent":"AdbFlow"}' }),
    setVar('lastRepoStats', '{{repo}}', { global: true }),
    log('repo stats refreshed (HTTP {{repoStatus}})'),
  ]],

  [C.data, 'Exchange rate snapshot', 'Stores today\'s USD rates.', daily('08:15'), [
    http('https://open.er-api.com/v6/latest/USD', { output: 'rates' }),
    setVar('usdRates', '{{rates}}', { global: true }),
    log('rates refreshed'),
  ]],

  [C.data, 'POST status to a webhook every hour', 'Heartbeat for external dashboards.', every(HOUR), [
    http('https://example.com/adbflow/heartbeat', {
      method: 'POST',
      headers: '{"Content-Type":"application/json"}',
      body: '{"serial":"{{device.serial}}","time":"{{now}}"}',
      output: 'beat',
    }),
    log('heartbeat HTTP {{beatStatus}}'),
  ]],

  // ===== Health & Routine =====
  [C.routine, 'Morning routine 07:00', 'Bright screen, Wi-Fi on and a news app in the foreground.', daily('07:00'), [
    brightness(170),
    wifi(true),
    launch('com.google.android.apps.magazines'),
    notify('Good morning', 'Routine started'),
  ]],

  [C.routine, 'Sleep routine 22:45', 'Mutes audio, dims the screen and cuts the radios.', daily('22:45'), [
    volume(0, 'music'),
    brightness(20),
    airplane(true),
    notify('Good night', 'Sleep routine done'),
  ]],

  [C.routine, 'Wake-up volume at 06:50', 'Makes sure the alarm is loud enough.', daily('06:50'),
    [volume(15, 'alarm'), notify('Alarm ready', 'Alarm volume at maximum')]],

  [C.routine, 'Night light on at 20:00', 'Enables the blue-light filter.', daily('20:00'),
    [sh('settings put secure night_display_activated 1'), log('night light on')]],

  [C.routine, 'Night light off at 07:00', 'Disables the blue-light filter.', daily('07:00'),
    [sh('settings put secure night_display_activated 0'), log('night light off')]],

  [C.routine, 'Weekend DND off at 09:30', 'Only lifts Do Not Disturb on Saturday and Sunday mornings.', daily('09:30'),
    [iff(win('09:30', '10:00', [0, 6]), [sh('settings put global zen_mode 0'), log('weekend DND lifted')])]],

  [C.routine, 'Eye-rest reminder every 20 min', 'The 20-20-20 rule as a notification.', every(20 * MIN),
    [notify('20-20-20', 'Look 20 feet away for 20 seconds')]],

  [C.routine, 'Morning weather + alarm loudness', 'Sets the alarm volume and reads the forecast at 06:55.', daily('06:55'), [
    volume(15, 'alarm'),
    http('https://wttr.in/Bangkok?format=3', { output: 'weather' }),
    notify('Today', '{{weather}}'),
  ]],

  [C.routine, 'Evening wind-down at 22:30', 'Dims the screen and puts the phone in DND.', daily('22:30'), [
    brightness(30),
    sh('settings put global zen_mode 1'),
    notify('Wind down', 'DND on, screen dimmed'),
  ]],

  // ===== Multi-device =====
  [C.multi, 'Notification on every device', 'Sends the same notification to all connected phones.', manual,
    [notify('AdbFlow', 'Broadcast to all devices')], { scope: 'all' }],

  [C.multi, 'Screenshot every device', 'Captures each connected phone.', manual, [shot(), log('captured {{device.serial}}')], { scope: 'all' }],

  [C.multi, 'Dim every device', 'Sets brightness to 128 on all phones.', manual, [brightness(128)], { scope: 'all' }],

  [C.multi, 'Wi-Fi off on every device', 'Cuts Wi-Fi across the fleet.', manual, [wifi(false)], { scope: 'all' }],

  [C.multi, 'Battery report for every device', 'Logs the battery line of each connected phone.', manual,
    [sh('dumpsys battery | grep level', { output: 'batt' }), log('{{device.serial}} → {{batt}}')], { scope: 'all' }],

  [C.multi, 'Reboot every device', 'Reboots all connected phones. Dangerous — enable deliberately.', manual,
    [reboot()], { scope: 'all', retry: { attempts: 0, delayMs: 1000 } }],

  [C.multi, 'Open a URL on every device', 'Opens example.com on the whole fleet.', manual,
    [sh('am start -a android.intent.action.VIEW -d https://example.com'), log('opened on {{device.serial}}')], { scope: 'all' }],

  // ===== Developer/Debug =====
  [C.dev, 'Capture logcat', 'Saves the last 500 lines for a bug report.', manual,
    [sh('logcat -d -t 500', { output: 'log' }), setVar('lastLog', '{{log}}', { global: true }), log('captured {{log}}')]],

  [C.dev, 'Dump the crash buffer', 'Reads logcat -b crash.', manual,
    [sh('logcat -b crash -d -t 300', { output: 'crash' }), log('{{crash}}')]],

  [C.dev, 'Activity stack', 'Shows the top of dumpsys activity.', manual,
    [sh('dumpsys activity activities | head -60', { output: 'acts' }), log('{{acts}}')]],

  [C.dev, 'CPU usage snapshot', 'Top 20 lines of dumpsys cpuinfo.', manual,
    [sh('dumpsys cpuinfo | head -20', { output: 'cpu' }), log('{{cpu}}')]],

  [C.dev, 'Memory snapshot', 'Top 30 lines of dumpsys meminfo.', manual,
    [sh('dumpsys meminfo | head -30', { output: 'mem' }), log('{{mem}}')]],

  [C.dev, 'App version check', 'Prints the versionName of a package.', manual,
    [sh('dumpsys package com.android.settings | grep versionName', { output: 'ver' }), log('{{ver}}')]],

  [C.dev, 'Screen resolution and density', 'wm size plus wm density.', manual,
    [sh('wm size; wm density', { output: 'display' }), log('{{display}}')]],

  // ===== Alerts & Notifications =====
  [C.alerts, 'Test notification', 'A one-step smoke test for the notify action.', manual,
    [notify('AdbFlow test', 'Notifications are working')]],

  [C.alerts, 'Test PC toast', 'Shows a toast in the AdbFlow web UI.', manual, [toast('Hello from AdbFlow')]],

  [C.alerts, 'Device connected toast', 'PC-side toast plus a log line when a phone attaches.', onConnect,
    [toast('Device connected: {{device.serial}}'), log('connected {{device.serial}}')]],

  [C.alerts, 'Device disconnected toast', 'PC-side alert when a phone goes away (no device steps are possible).', onDisconnect,
    [toast('Device disconnected'), log('a device went away')]],

  [C.alerts, 'Charging started notification', 'Confirms charging actually started on connect.', onConnect,
    [iff({ kind: 'device_state', field: 'charging', value: true }, [notify('Charging', 'Power connected')])]],

  [C.alerts, 'Daily summary at 20:00', 'Battery and storage summary on the phone.', daily('20:00'), [
    sh('dumpsys battery | grep level', { output: 'batt' }),
    sh('df -h /sdcard | tail -1', { output: 'disk' }),
    notify('Daily summary', '{{batt}} · {{disk}}'),
  ]],

  [C.alerts, 'Low battery 15% on PC and phone', 'Two-channel warning below 15%.', lowBattery(15),
    [toast('Phone battery below 15%'), notify('Low battery', '15% or less remaining')]],

  [C.alerts, 'Wi-Fi connected notification', 'Notifies when the phone reports a Wi-Fi network.', onConnect,
    [iff({ kind: 'device_state', field: 'network', value: 'wifi' }, [notify('On Wi-Fi', 'Connected to {{device.serial}}')])]],
];

// ============================================================
// Full-control expansion: deep coverage of everything adb can drive
// ============================================================
const T2 = [
  // ===== Device & System =====
  [C.sys, 'Reboot into bootloader', 'Sends the phone to the bootloader (fastboot mode); it stays there until you reset it.',
    manual, [log('rebooting to bootloader'), sh('reboot bootloader')], { retry: { attempts: 0, delayMs: 1000 } }],

  [C.sys, 'Reboot into recovery', 'Sends the phone to recovery mode.',
    manual, [log('rebooting to recovery'), sh('reboot recovery')], { retry: { attempts: 0, delayMs: 1000 } }],

  [C.sys, 'Bootloader lock check', 'Reads the verified-boot state and whether the bootloader is locked.', manual, [
    sh('getprop ro.boot.verifiedbootstate', { output: 'bootState' }),
    sh('getprop ro.boot.flash.locked', { output: 'locked' }),
    log('verified boot: {{bootState}} · flash locked: {{locked}}'),
  ]],

  [C.sys, 'Set density to 420 dpi', 'Raises the display density, which makes everything on screen smaller.',
    manual, [sh('wm density 420'), notify('Display', 'Density set to 420 dpi')]],

  [C.sys, 'Reset display density', 'Restores the density the phone shipped with.',
    manual, [sh('wm density reset'), log('density reset')]],

  [C.sys, 'Force a 1080x1920 resolution', 'Overrides the logical screen size for automation that assumes a known canvas.',
    manual, [sh('wm size 1080x1920'), log('screen size overridden')]],

  [C.sys, 'Reset screen resolution', 'Clears the wm size override.',
    manual, [sh('wm size reset'), log('screen size reset')]],

  [C.sys, 'Disable animations (fast UI)', 'Sets all three animation scales to 0 for instant transitions.',
    manual, [sh('settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0'), log('animations off')]],

  [C.sys, 'Restore animation speeds', 'Puts the three animation scales back to 1x.',
    manual, [sh('settings put global window_animation_scale 1; settings put global transition_animation_scale 1; settings put global animator_duration_scale 1'), log('animations restored')]],

  [C.sys, 'Show taps and pointer location', 'Draws every touch on screen, which is useful while recording demos.',
    manual, [sh('settings put system show_touches 1; settings put system pointer_location 1'), log('touch overlay on')]],

  [C.sys, 'Hide taps and pointer location', 'Turns the touch overlay off.',
    manual, [sh('settings put system show_touches 0; settings put system pointer_location 0'), log('touch overlay off')]],

  [C.sys, 'Dark theme on', 'Switches the system UI to dark mode.', manual, [sh('cmd uimode night yes'), log('dark theme on')]],

  [C.sys, 'Dark theme off', 'Switches the system UI back to light mode.', manual, [sh('cmd uimode night no'), log('dark theme off')]],

  [C.sys, 'Grayscale mode on', 'Enables monochrome color correction for a calmer screen.',
    manual, [sh('settings put secure accessibility_display_daltonizer_enabled 1; settings put secure accessibility_display_daltonizer 0'), log('grayscale on')]],

  [C.sys, 'Grayscale mode off', 'Disables color correction.',
    manual, [sh('settings put secure accessibility_display_daltonizer_enabled 0'), log('grayscale off')]],

  [C.sys, 'Immersive full screen', 'Hides the status and navigation bars for kiosk-style use.',
    manual, [sh('settings put global policy_control immersive.full=*'), log('immersive on')]],

  [C.sys, 'Immersive mode off', 'Brings the system bars back.',
    manual, [sh('settings put global policy_control null'), log('immersive off')]],

  [C.sys, 'Auto-brightness on', 'Returns brightness control to the light sensor.',
    manual, [sh('settings put system screen_brightness_mode 1'), log('auto-brightness on')]],

  [C.sys, 'Auto-brightness off (fixed 120)', 'Locks brightness at 120 so automated screenshots stay consistent.',
    manual, [sh('settings put system screen_brightness_mode 0'), brightness(120)]],

  // ===== Input & Gestures =====
  [C.input, 'Wake the screen', 'Sends KEYCODE_WAKEUP.', manual, [key('KEYCODE_WAKEUP')]],

  [C.input, 'Wake and unlock by swiping up', 'Wakes the display, swipes the lock screen away and pauses.',
    manual, [key('KEYCODE_WAKEUP'), wait(600), swipe(540, 1700, 540, 500, 250)]],

  [C.input, 'Sleep the screen', 'Sends KEYCODE_SLEEP.', manual, [key('KEYCODE_SLEEP')]],

  [C.input, 'Open recent apps', 'Opens the task switcher.', manual, [key('KEYCODE_APP_SWITCH')]],

  [C.input, 'Clear all recent apps', 'Opens the switcher and taps Clear all (1080p layout).',
    manual, [key('KEYCODE_APP_SWITCH'), wait(900), tap(540, 1700)]],

  [C.input, 'Scroll down one page', 'One fast swipe up the screen.', manual, [swipe(540, 1600, 540, 500, 250)]],

  [C.input, 'Scroll up one page', 'One fast swipe down the screen.', manual, [swipe(540, 500, 540, 1600, 250)]],

  [C.input, 'Scroll to the top', 'Five long swipes down to jump back to the top of any list.', manual, [
    swipe(540, 400, 540, 1700, 200), swipe(540, 400, 540, 1700, 200), swipe(540, 400, 540, 1700, 200),
    swipe(540, 400, 540, 1700, 200), swipe(540, 400, 540, 1700, 200),
  ]],

  [C.input, 'Swipe left (next)', 'Horizontal swipe to the next page or card.', manual, [swipe(900, 1000, 180, 1000, 220)]],

  [C.input, 'Swipe right (back)', 'Horizontal swipe back to the previous page.', manual, [swipe(180, 1000, 900, 1000, 220)]],

  [C.input, 'Open quick settings', 'Pulls the shade down twice to reach the quick tiles.',
    manual, [swipe(540, 5, 540, 1200, 200), wait(500), swipe(540, 5, 540, 1200, 200)]],

  [C.input, 'Open the notification shade by gesture', 'Single swipe from the top edge.', manual, [swipe(540, 5, 540, 900, 200)]],

  [C.input, 'Close the shade', 'Sends Back to collapse the shade.', manual, [key('KEYCODE_BACK')]],

  [C.input, 'Type into the focused field', 'Enters a sentence wherever the cursor is.',
    manual, [['text', { text: 'Hello from AdbFlow' }], log('text entered')]],

  [C.input, 'Clear the focused text field', 'Sends 15 backspaces (Android 10+ accepts several keycodes per call).',
    manual, [keys(Array(15).fill('KEYCODE_DEL'))]],

  [C.input, 'Press Enter', 'Confirms a dialog, sends a search or a chat message.', manual, [key('KEYCODE_ENTER')]],

  [C.input, 'D-pad down the list', 'Moves the selection three rows, then opens the item.',
    manual, [keys(['KEYCODE_DPAD_DOWN', 'KEYCODE_DPAD_DOWN', 'KEYCODE_DPAD_DOWN', 'KEYCODE_DPAD_CENTER'])]],

  [C.input, 'Long press the center', 'A stationary 800 ms swipe emulates a long press.', manual, [swipe(540, 1000, 540, 1000, 800)]],

  [C.input, 'Screenshot with the SysRq key', 'Triggers the system screenshot shortcut the way a keyboard would.',
    manual, [key('KEYCODE_SYSRQ'), wait(1200), log('screenshot key sent')]],

  [C.input, 'Camera shutter key', 'Sends KEYCODE_CAMERA, which shoots in most camera apps.', manual, [key('KEYCODE_CAMERA')]],

  [C.input, 'Rotate to landscape', 'Locks the screen to landscape orientation.',
    manual, [sh('settings put system accelerometer_rotation 0; settings put system user_rotation 1'), log('landscape locked')]],

  // ===== Network & Connectivity =====
  [C.net, 'Wi-Fi IP address', 'Logs the IPv4 address the phone got on Wi-Fi.',
    manual, [sh('ip addr show wlan0 | grep "inet "', { output: 'ip' }), log('wlan0: {{ip}}')]],

  [C.net, 'Wi-Fi scan results', 'Lists nearby networks (Android 10+).',
    manual, [sh('cmd wifi list-scan-results', { output: 'scan', timeout: 25000 }), log('{{scan}}')]],

  [C.net, 'Wi-Fi signal strength check', 'Warns when the RSSI drops below -80 dBm.', every(15 * MIN), [
    sh('cmd wifi status | grep -oE "RSSI: -[0-9]+" | grep -oE -- "-[0-9]+"', { output: 'rssi' }),
    iff(cmp('{{rssi}}', '<', '-80'), [notify('Weak Wi-Fi', 'RSSI {{rssi}} dBm')]),
  ]],

  [C.net, 'Turn off always-on Wi-Fi scanning', 'Stops background scanning to save battery and reduce location tracking.',
    manual, [sh('settings put global wifi_scan_always_enabled 0'), log('scanning off')]],

  [C.net, 'Turn on always-on Wi-Fi scanning', 'Restores background scanning for faster auto-connect.',
    manual, [sh('settings put global wifi_scan_always_enabled 1'), log('scanning on')]],

  [C.net, 'Restart mobile data', 'Cycles cellular data to recover a stuck connection.',
    manual, [sh('svc data disable'), wait(4000), sh('svc data enable'), log('mobile data restarted')]],

  [C.net, 'Set an HTTP proxy', 'Routes app traffic through 10.0.0.1:8080.',
    manual, [sh('settings put global http_proxy 10.0.0.1:8080'), notify('Proxy', 'HTTP proxy set')]],

  [C.net, 'Clear the HTTP proxy', 'Removes the global HTTP proxy.',
    manual, [sh('settings put global http_proxy :0'), log('proxy cleared')]],

  [C.net, 'Bluetooth device name', 'Reads the name this phone advertises over Bluetooth.',
    manual, [sh('settings get secure bluetooth_name', { output: 'btName' }), log('bluetooth name: {{btName}}')]],

  [C.net, 'Connected Bluetooth devices', 'Lists the Bluetooth devices the phone knows about.',
    manual, [sh('dumpsys bluetooth_manager | grep -E "mName|state:" | head -20', { output: 'bt' }), log('{{bt}}')]],

  [C.net, 'Mobile hotspot on', 'Starts a WPA2 hotspot (Android 11+).',
    manual, [sh('cmd wifi start-softap AdbFlow wpa2 adbflow1234', { timeout: 25000 }), log('hotspot started')]],

  [C.net, 'Mobile hotspot off', 'Stops the hotspot.', manual, [sh('cmd wifi stop-softap'), log('hotspot stopped')]],

  [C.net, 'Data usage snapshot', 'Dumps the network stats table for a quick usage check.',
    manual, [sh('dumpsys netstats | head -40', { output: 'net' }), log('{{net}}')]],

  [C.net, 'VPN state check', 'Shows the VPN lines from the connectivity dump.',
    manual, [sh('dumpsys connectivity | grep -i vpn | head -5', { output: 'vpn' }), log('{{vpn}}')]],

  [C.net, 'Airplane mode quick cycle', 'Toggles airplane mode off and on again to force a radio re-register.',
    manual, [airplane(true), wait(5000), airplane(false), log('radios cycled')]],

  // ===== Media & Camera =====
  [C.media, 'Record the screen for 10 seconds', 'Records the display with screenrecord and pulls the MP4 to the PC.', manual, [
    sh('screenrecord --time-limit 10 /sdcard/adbflow-rec.mp4', { timeout: 40000 }),
    ['pull_file', { remotePath: '/sdcard/adbflow-rec.mp4', localPath: 'C:/adbflow-shots/adbflow-rec.mp4' }],
    log('recording saved to {{pulledPath}}'),
  ]],

  [C.media, 'Record the screen for 30 seconds', 'A longer screenrecord capture, pulled to the PC.', manual, [
    sh('screenrecord --time-limit 30 /sdcard/adbflow-rec30.mp4', { timeout: 60000 }),
    ['pull_file', { remotePath: '/sdcard/adbflow-rec30.mp4', localPath: 'C:/adbflow-shots/adbflow-rec30.mp4' }],
    log('saved {{pulledPath}}'),
  ]],

  [C.media, 'Media volume 8', 'Sets the music stream to 8.', manual, [volume(8, 'music')]],

  [C.media, 'Ring volume to max', 'Sets the ringer stream to 15.', manual, [volume(15, 'ring')]],

  [C.media, 'Notification volume 0', 'Mutes the notification stream while leaving calls audible.', manual, [volume(0, 'notification')]],

  [C.media, 'Open the gallery', 'Launches Google Photos.', manual, [launch('com.google.android.apps.photos')]],

  [C.media, 'Open a music app', 'Launches Spotify.', manual, [launch('com.spotify.music')]],

  [C.media, 'YouTube search intent', 'Opens YouTube search results for a query.',
    manual, [sh('am start -a android.intent.action.VIEW -d "https://www.youtube.com/results?search_query=adb+automation"'), log('youtube opened')]],

  [C.media, 'Record a video with the camera', 'Fires the video-capture intent, waits, then presses the camera key.',
    manual, [sh('am start -a android.media.action.VIDEO_CAPTURE'), wait(2500), key('KEYCODE_CAMERA')]],

  [C.media, 'Previous track', 'Sends the media previous key.', manual, [key('KEYCODE_MEDIA_PREVIOUS')]],

  [C.media, 'Pause media playback', 'Sends the pause key.', manual, [key('KEYCODE_MEDIA_PAUSE')]],

  [C.media, 'Resume media playback', 'Sends the play key.', manual, [key('KEYCODE_MEDIA_PLAY')]],

  [C.media, 'Media session dump', 'Shows which app currently owns the media session.',
    manual, [sh('dumpsys media_session | grep -E "package|state" | head -10', { output: 'session' }), log('{{session}}')]],

  // ===== Files & Storage =====
  [C.files, 'Create a folder in Download', 'Creates /sdcard/Download/AdbFlow.',
    manual, [sh('mkdir -p /sdcard/Download/AdbFlow'), log('folder ready')]],

  [C.files, 'Copy camera photos to Download', 'Copies everything in DCIM/Camera into Download/AdbFlow.',
    manual, [sh('mkdir -p /sdcard/Download/AdbFlow && cp -r /sdcard/DCIM/Camera/. /sdcard/Download/AdbFlow/'), log('photos copied')]],

  [C.files, 'Move screenshots to an archive', 'Moves the screenshot folder into Pictures/Archive.',
    manual, [sh('mkdir -p /sdcard/Pictures/Archive && mv /sdcard/Pictures/Screenshots/* /sdcard/Pictures/Archive/ 2>/dev/null; echo done', { output: 'mv' }), log('{{mv}}')]],

  [C.files, 'Delete screenshots older than 7 days', 'Keeps recent shots, clears the rest. Destructive — read before enabling.',
    manual, [sh('find /sdcard/Pictures/Screenshots -type f -mtime +7 -delete; echo cleaned', { output: 'clean' }), log('{{clean}}')]],

  [C.files, 'Delete Download files older than 30 days', 'Old downloads are usually dead weight. Destructive.',
    manual, [sh('find /sdcard/Download -type f -mtime +30 -delete; echo cleaned', { output: 'clean' }), log('{{clean}}')]],

  [C.files, 'Storage breakdown by folder', 'The twelve biggest folders under /sdcard.',
    manual, [sh('du -sh /sdcard/* 2>/dev/null | sort -rh | head -12', { output: 'du', timeout: 30000 }), log('{{du}}')]],

  [C.files, 'Count photos in DCIM', 'Counts every file in the camera folder.',
    manual, [sh('find /sdcard/DCIM -type f | wc -l', { output: 'count' }), log('photos: {{count}}')]],

  [C.files, 'Clean /data/local/tmp', 'Empties the temporary staging folder ADB installs use.',
    manual, [sh('rm -rf /data/local/tmp/*; echo clean'), log('tmp cleaned')]],

  [C.files, 'Backup an app APK to the PC', 'Resolves the APK path of an installed app and pulls it to C:/adbflow-downloads.', manual, [
    sh('pm path com.android.settings | head -1 | cut -d: -f2', { output: 'apkPath' }),
    ['pull_file', { remotePath: '{{apkPath}}', localPath: 'C:/adbflow-downloads/settings.apk' }],
    log('APK saved from {{apkPath}}'),
  ]],

  [C.files, 'Free-space alert under 1 GB', 'Checks free kilobytes on /sdcard and warns below 1 GB.', every(HOUR), [
    sh("df /sdcard | tail -1 | tr -s ' ' | cut -d' ' -f4", { output: 'freeKb' }),
    iff(cmp('{{freeKb}}', '<', '1048576'), [notify('Storage almost full', '{{freeKb}} KB free on /sdcard')]),
  ]],

  [C.files, 'SELinux mode report', 'Reports whether SELinux is enforcing.',
    daily('12:30'), [sh('getenforce', { output: 'selinux' }), log('SELinux: {{selinux}}')]],

  [C.files, 'List mounted file systems', 'Shows which partitions are mounted read-only.',
    manual, [sh('mount | grep -E " /data | /sdcard "', { output: 'mounts' }), log('{{mounts}}')]],

  // ===== Apps & Launch =====
  [C.apps, 'List every installed package', 'Stores the full package list in a global variable.',
    manual, [sh('pm list packages', { output: 'pkgs', timeout: 30000 }), setVar('allPackages', '{{pkgs}}', { global: true }), log('{{pkgs}}')]],

  [C.apps, 'List disabled packages', 'Shows which packages are disabled for user 0.',
    manual, [sh('pm list packages -d', { output: 'off' }), log('{{off}}')]],

  [C.apps, 'Disable a bloatware package', 'Disables Facebook for user 0 without uninstalling it.',
    manual, [sh('pm disable-user --user 0 com.facebook.katana', { timeout: 25000 }), notify('Package disabled', 'com.facebook.katana')]],

  [C.apps, 'Re-enable a package', 'Undoes the disable above.',
    manual, [sh('pm enable com.facebook.katana'), notify('Package enabled', 'com.facebook.katana')]],

  [C.apps, 'Clear an app data', 'Runs pm clear on Chrome, which signs it out and resets it.',
    manual, [cacheClear('com.android.chrome'), log('chrome data cleared')]],

  [C.apps, 'Grant camera permission', 'Grants CAMERA to a package without touching the UI.',
    manual, [sh('pm grant com.example.app android.permission.CAMERA'), notify('Permission granted', 'CAMERA to com.example.app')]],

  [C.apps, 'Revoke camera permission', 'Removes CAMERA from a package.',
    manual, [sh('pm revoke com.example.app android.permission.CAMERA'), notify('Permission revoked', 'CAMERA removed')]],

  [C.apps, 'Reset all runtime permissions', 'Puts every app back to asking for permissions.',
    manual, [sh('pm reset-permissions'), log('runtime permissions reset')]],

  [C.apps, 'Extract an installed APK to the PC', 'Finds the base APK of an app and pulls it to C:/adbflow-downloads.', manual, [
    sh('pm path com.example.app | head -1 | cut -d: -f2', { output: 'apkPath' }),
    iff(cmp('{{apkPath}}', 'startsWith', 'Failure'), [log('package not installed')], [
      ['pull_file', { remotePath: '{{apkPath}}', localPath: 'C:/adbflow-downloads/extracted.apk' }],
      log('saved {{pulledPath}}'),
    ]),
  ]],

  [C.apps, 'Install an APK from the builds folder', 'Installs C:/adbflow-inbox/app-debug.apk with adb install -r.',
    manual, [install('C:/adbflow-inbox/app-debug.apk'), log('install output: {{installResult}}')]],

  [C.apps, 'Uninstall a bloatware list', 'Removes three common preinstalled apps.',
    manual, [uninstall('com.facebook.appmanager'), uninstall('com.microsoft.skydrive'), uninstall('com.samsung.android.bixby.agent'), log('bloat removed')]],

  [C.apps, 'Kill every background app', 'am kill-all stops background processes without touching the foreground app.',
    manual, [sh('am kill-all'), log('background apps killed')]],

  [C.apps, 'Compile an app for speed', 'AOT-compiles a package so it starts faster.',
    manual, [sh('cmd package compile -m speed -f com.android.chrome', { timeout: 60000 }), log('compile done')]],

  [C.apps, 'Check the foreground app', 'Prints the currently resumed activity.', every(10 * MIN),
    [sh('dumpsys activity activities | grep -m1 mResumedActivity', { output: 'fg' }), log('foreground: {{fg}}')]],

  [C.apps, 'Fire a custom broadcast', 'Sends a broadcast any app can listen for.',
    manual, [sh('am broadcast -a com.example.adbflow.PING'), log('broadcast sent')]],

  // ===== Performance & Diagnostics =====
  [C.perf, 'CPU frequency snapshot', 'Reads the current and maximum frequency of core 0.',
    manual, [sh('cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq; cat /sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq', { output: 'freq' }), log('{{freq}}')]],

  [C.perf, 'Top CPU consumers', 'The first ten rows of top, sorted by CPU.',
    manual, [sh('top -n 1 -m 10 -s 3', { output: 'top', timeout: 25000 }), log('{{top}}')]],

  [C.perf, 'RAM summary', 'MemTotal, MemFree, MemAvailable and swap.',
    manual, [sh('grep -E "MemTotal|MemFree|MemAvailable|SwapTotal" /proc/meminfo', { output: 'mem' }), log('{{mem}}')]],

  [C.perf, 'Battery drain report', 'The charged-state summary from batterystats.',
    manual, [sh('dumpsys batterystats --charged | head -60', { output: 'bstats', timeout: 30000 }), log('{{bstats}}')]],

  [C.perf, 'Wake lock report', 'Active wake locks and what is holding them.',
    manual, [sh('dumpsys power | grep -A 15 "Wake Locks"', { output: 'locks' }), log('{{locks}}')]],

  [C.perf, 'Doze state', 'Shows whether the device is idling.',
    manual, [sh('dumpsys deviceidle | head -30', { output: 'doze' }), log('{{doze}}')]],

  [C.perf, 'Next scheduled alarms', 'Lists the next alarms the system will fire.',
    manual, [sh('dumpsys alarm | grep -A 30 "Next wakeup"', { output: 'alarms' }), log('{{alarms}}')]],

  [C.perf, 'Thermal zone temperatures', 'Every thermal zone, one per line (raw millidegrees on most phones).',
    manual, [sh('for z in /sys/class/thermal/thermal_zone*/temp; do echo $z $(cat $z); done', { output: 'thermals' }), log('{{thermals}}')]],

  [C.perf, 'Network interface counters', 'Bytes and packets per interface.',
    manual, [sh('cat /proc/net/dev', { output: 'netdev' }), log('{{netdev}}')]],

  [C.perf, 'Uptime and load average', 'Time since boot plus the 1/5/15 minute load.',
    manual, [sh('cat /proc/uptime; uptime', { output: 'up' }), log('{{up}}')]],

  [C.perf, 'Kernel and build fingerprint', 'Kernel version and the exact build the phone runs.',
    manual, [sh('uname -a; getprop ro.build.fingerprint', { output: 'build' }), log('{{build}}')]],

  [C.perf, 'Current window focus', 'Which window holds input focus right now.',
    manual, [sh('dumpsys window | grep -m1 mCurrentFocus', { output: 'focus' }), log('{{focus}}')]],

  [C.perf, 'Crash watch every 10 minutes', 'Polls the crash buffer and raises a notification when a FATAL shows up.', every(10 * MIN), [
    sh('logcat -b crash -d -t 40', { output: 'crash' }),
    iff(cmp('{{crash}}', 'contains', 'FATAL'), [notify('App crash detected', 'Check logcat -b crash on the phone')]),
  ]],

  [C.perf, 'Reset battery stats', 'Clears the batterystats history so counters start from now.',
    manual, [sh('dumpsys batterystats --reset'), log('battery stats reset')]],

  // ===== Security & Privacy =====
  [C.sec, 'Security patch level', 'Reads the Android security patch string and shows it on the phone.', daily('09:00'), [
    sh('getprop ro.build.version.security_patch', { output: 'patch' }),
    notify('Security patch', '{{patch}}'),
  ]],

  [C.sec, 'Encryption state', 'Whether userdata is encrypted at rest.',
    manual, [sh('getprop ro.crypto.state', { output: 'crypto' }), log('crypto state: {{crypto}}')]],

  [C.sec, 'Developer options check', 'Reports whether developer options are still enabled.', daily('12:00'), [
    sh('settings get global development_settings_enabled', { output: 'dev' }),
    log('development_settings_enabled = {{dev}}'),
  ]],

  [C.sec, 'Wireless debugging check', 'Shows the port used for ADB over TCP, if any.', daily('12:05'), [
    sh('getprop service.adb.tcp.port', { output: 'tcp' }),
    log('adb tcp port: {{tcp}}'),
  ]],

  [C.sec, 'Location off', 'Turns the location provider off.',
    manual, [sh('settings put secure location_mode 0'), notify('Location', 'Off')]],

  [C.sec, 'Location on', 'Turns location back on at high accuracy.',
    manual, [sh('settings put secure location_mode 3'), notify('Location', 'On')]],

  [C.sec, 'NFC off', 'Disables the NFC radio.', manual, [sh('svc nfc disable'), log('nfc off')]],

  [C.sec, 'NFC on', 'Enables the NFC radio.', manual, [sh('svc nfc enable'), log('nfc on')]],

  [C.sec, 'Root check', 'Tries su -c id and reports whether the shell is root.', manual, [
    sh('su -c id', { output: 'id' }),
    iff(cmp('{{id}}', 'contains', 'uid=0'), [notify('Device is rooted', 'su gives uid=0')], [log('not rooted: {{id}}')]),
  ]],

  [C.sec, 'Screen lock state', 'Reads the keyguard state from the window dump.',
    manual, [sh('dumpsys window | grep -E "mShowingLockscreen|mDreamingLockscreen" | head -3', { output: 'kg' }), log('{{kg}}')]],

  [C.sec, 'Unknown sources check', 'Reports whether sideloading is currently allowed.',
    manual, [sh('settings get global install_non_market_apps', { output: 'sideload' }), log('install_non_market_apps = {{sideload}}')]],

  // ===== Multi-device =====
  [C.multi, 'Install the APK on every device', 'Installs the same build on all connected phones.',
    manual, [install('C:/adbflow-inbox/app-debug.apk'), log('installed on {{device.serial}}')], { scope: 'all' }],

  [C.multi, 'Uninstall a package everywhere', 'Removes one package from every connected device.',
    manual, [uninstall('com.example.demo')], { scope: 'all' }],

  [C.multi, 'Open settings on every device', 'Brings the settings app to the front on the whole fleet.',
    manual, [sh('am start -a android.settings.SETTINGS'), log('settings opened on {{device.serial}}')], { scope: 'all' }],

  [C.multi, 'Mute ringers on every device', 'Sets the ring stream to 0 on all connected phones.',
    manual, [volume(0, 'ring'), log('muted {{device.serial}}')], { scope: 'all' }],

  [C.multi, 'Logcat per device', 'Collects 100 logcat lines from each connected phone.',
    manual, [sh('logcat -d -t 100', { output: 'devLog', timeout: 25000 }), log('{{device.serial}}: {{devLog}}')], { scope: 'all' }],

  // ===== Developer/Debug =====
  [C.dev, 'Clear the logcat buffer', 'Empties logcat so the next capture only has fresh lines.',
    manual, [sh('logcat -c'), log('logcat cleared')]],

  [C.dev, 'Logcat: ActivityManager only', 'Filters the buffer to the ActivityManager tag.',
    manual, [sh('logcat -d -s ActivityManager -t 200', { output: 'am' }), log('{{am}}')]],

  [C.dev, 'Logcat: Wi-Fi tag', 'Filters the buffer to the wpa_supplicant tag.',
    manual, [sh('logcat -d -s wpa_supplicant -t 200', { output: 'wifiLog' }), log('{{wifiLog}}')]],

  [C.dev, 'Dumpsys package summary', 'First 80 lines of the package service dump.',
    manual, [sh('dumpsys package | head -80', { output: 'pkg' }), log('{{pkg}}')]],

  [C.dev, 'Dumpsys telephony', 'Radio and SIM state.',
    manual, [sh('dumpsys telephony.registry | head -50', { output: 'tel' }), log('{{tel}}')]],

  [C.dev, 'Dumpsys notification', 'The notification service state.',
    manual, [sh('dumpsys notification | head -60', { output: 'notif' }), log('{{notif}}')]],

  [C.dev, 'Running processes', 'The first 40 processes.',
    manual, [sh('ps -A | head -40', { output: 'ps' }), log('{{ps}}')]],

  [C.dev, 'Window stack dump', 'Windows, their layers and focus.',
    manual, [sh('dumpsys window windows | head -60', { output: 'win' }), log('{{win}}')]],

  [C.dev, 'Collect a debug bundle', 'Battery, power, wifi and activity dumps in one run, stored globally.', manual, [
    sh('dumpsys battery', { output: 'battery' }),
    sh('dumpsys power | head -30', { output: 'power' }),
    sh('dumpsys wifi | head -30', { output: 'wifi' }),
    sh('dumpsys activity activities | head -40', { output: 'activity' }),
    setVar('debugBundle', '{{battery}} / {{wifi}} / {{activity}}', { global: true }),
    log('debug bundle stored in debugBundle'),
  ]],

  [C.dev, 'ANR trace listing', 'Lists /data/anr (needs a debuggable build or root).',
    manual, [sh('ls -la /data/anr 2>&1', { output: 'anr' }), log('{{anr}}')]],

  // ===== Alerts & Notifications =====
  [C.alerts, 'Battery temperature alert', 'Warns above 40 C (battery dumps in 0.1 C units).', every(20 * MIN), [
    sh("dumpsys battery | grep temperature | tr -d ' ' | cut -d: -f2", { output: 'temp' }),
    iff(cmp('{{temp}}', '>', '400'), [notify('Battery hot', 'Temperature {{temp}} (0.1 C units)')]),
  ]],

  [C.alerts, 'Overheating warning at 60 C', 'A thermal zone above 60000 millidegrees alerts the phone and the PC.', every(10 * MIN), [
    sh('cat /sys/class/thermal/thermal_zone0/temp', { output: 'zone' }),
    iff(cmp('{{zone}}', '>', '60000'), [notify('Overheating', 'Thermal zone {{zone}}'), toast('Phone is overheating')]),
  ]],

  [C.alerts, 'Storage above 90% alert', 'Warns when /sdcard passes 90% used.', daily('19:00'), [
    sh("df /sdcard | tail -1 | tr -s ' ' | cut -d' ' -f5 | tr -d '%'", { output: 'used' }),
    iff(cmp('{{used}}', '>', '90'), [notify('Storage critical', '{{used}}% of internal storage used')]),
  ]],

  [C.alerts, 'Connected-device battery report', 'On connect, reports charge level and temperature.', onConnect, [
    sh('dumpsys battery | grep -E "level|temperature"', { output: 'batt' }),
    notify('Device connected', '{{device.serial}} · {{batt}}'),
  ]],

  [C.alerts, 'Weekly app inventory digest', 'Every Monday at 09:00 counts installed third-party apps.', cron('0 9 * * 1'), [
    sh('pm list packages -3 | wc -l', { output: 'count', timeout: 30000 }),
    notify('Weekly inventory', '{{count}} third-party apps installed'),
  ]],

  [C.alerts, 'Screenshot saved toast', 'Takes a screenshot and confirms where it landed on the PC.',
    manual, [shot(), toast('Screenshot saved to {{screenshotPath}}')]],

  [C.alerts, 'Daily 21:00 status report', 'Battery, storage and uptime on both the phone and the PC.', daily('21:00'), [
    sh('dumpsys battery | grep level', { output: 'batt' }),
    sh("df /sdcard | tail -1 | tr -s ' ' | cut -d' ' -f5", { output: 'disk' }),
    sh('cat /proc/uptime | cut -d" " -f1', { output: 'up' }),
    notify('Daily status', '{{batt}} · {{disk}} used · up {{up}}s'),
    toast('Phone: {{batt}} · {{disk}} used'),
  ]],

  // ===== Productivity & Focus =====
  [C.focus, 'Pomodoro start', 'DND on, ringer muted and a notification to begin the 25 minute block.',
    manual, [volume(0, 'ring'), sh('settings put global zen_mode 1'), notify('Pomodoro', '25 minutes of focus, go')]],

  [C.focus, 'Meeting mode (weekdays 10:00)', 'Silences the phone for weekday meetings.', cron('0 10 * * 1-5'), [
    sh('settings put global zen_mode 1'),
    volume(0, 'ring'),
    notify('Meeting mode', 'Ringer muted, DND on'),
  ]],

  [C.focus, 'Deep work block at 09:00', 'Two hours of DND and a dimmer screen on weekdays.', cron('0 9 * * 1-5'), [
    sh('settings put global zen_mode 2'),
    brightness(90),
    notify('Deep work', 'Focus until 11:00'),
  ]],

  [C.focus, 'Find my phone', 'Rings at full volume and posts a notification so you can locate it.',
    manual, [volume(15, 'ring'), notify('Find my phone', 'I am over here'), toast('Ringer set to max')]],

  [C.focus, 'End of workday reset', 'DND off, ringer back to 8 and normal brightness.', daily('17:30'), [
    sh('settings put global zen_mode 0'),
    volume(8, 'ring'),
    brightness(140),
    notify('Work is done', 'DND off, ringer restored'),
  ]],

  // ===== Data & Web =====
  [C.data, 'Post battery to a webhook', 'Sends the charge level and temperature as JSON every hour.', every(HOUR), [
    sh("dumpsys battery | grep -E 'level|temperature' | tr -s ' ' | tr '\\n' ';'", { output: 'batt' }),
    http('https://example.com/adbflow/battery', {
      method: 'POST', headers: '{"Content-Type":"application/json"}',
      body: '{"serial":"{{device.serial}}","battery":"{{batt}}"}', output: 'hook',
    }),
    log('battery webhook HTTP {{hookStatus}}'),
  ]],

  [C.data, 'Post storage to Home Assistant', 'Reports free space to a Home Assistant webhook.', daily('09:30'), [
    sh("df /sdcard | tail -1 | tr -s ' ' | cut -d' ' -f4", { output: 'free' }),
    http('http://homeassistant.local:8123/api/webhook/adbflow_storage', {
      method: 'POST', headers: '{"Content-Type":"application/json"}',
      body: '{"freeKb":"{{free}}","serial":"{{device.serial}}"}', output: 'ha',
    }),
    log('storage webhook HTTP {{haStatus}}'),
  ]],

  [C.data, 'Open a fetched URL on the phone', 'Fetches the public IP, stores it, then opens a browser page.', manual, [
    http('https://api.ipify.org', { output: 'ip' }),
    setVar('lastIp', '{{ip}}', { global: true }),
    sh('am start -a android.intent.action.VIEW -d "https://ifconfig.me"'),
    log('ip {{ip}} stored, browser opened'),
  ]],

  [C.data, 'IP geolocation lookup', 'Resolves the public IP to a city and ISP and notifies on the phone.', daily('08:20'), [
    http('https://ipinfo.io/json', { output: 'geo' }),
    setVar('lastGeo', '{{geo}}', { global: true }),
    notify('Network location', '{{geo}}'),
  ]],

  [C.data, 'Daily device health JSON webhook', 'One JSON payload with battery, storage and time.', daily('20:30'), [
    sh("dumpsys battery | grep level | tr -s ' ' | cut -d' ' -f2", { output: 'level' }),
    sh("df /sdcard | tail -1 | tr -s ' ' | cut -d' ' -f5", { output: 'disk' }),
    http('https://example.com/adbflow/health', {
      method: 'POST', headers: '{"Content-Type":"application/json"}',
      body: '{"serial":"{{device.serial}}","battery":"{{level}}","disk":"{{disk}}","time":"{{now}}"}', output: 'health',
    }),
    log('health webhook HTTP {{healthStatus}}'),
  ]],

  // ===== Health & Routine =====
  [C.routine, 'Sunrise wake at 06:30', 'Bright screen, Wi-Fi on and a music app in the foreground.', daily('06:30'), [
    brightness(200),
    wifi(true),
    launch('com.spotify.music'),
    notify('Good morning', 'Rise and shine'),
  ]],

  [C.routine, 'Screen-free wind-down 21:30', 'Grayscale, DND and a dim screen an hour before bed.', daily('21:30'), [
    sh('settings put secure accessibility_display_daltonizer_enabled 1; settings put secure accessibility_display_daltonizer 0'),
    sh('settings put global zen_mode 1'),
    brightness(40),
    notify('Wind down', 'Grayscale and DND until morning'),
  ]],

  [C.routine, 'Medication reminder 08:00 and 20:00', 'Two cron times, one notification each.', cron('0 8,20 * * *'),
    [notify('Medication', 'Time for your dose')]],

  [C.routine, 'Screen time report 20:00', 'Dumps the usage stats header for the day.', daily('20:00'), [
    sh('dumpsys usagestats | head -30', { output: 'usage' }),
    log('{{usage}}'),
  ]],

  [C.routine, 'Weekend sleep-in', 'Keeps DND until 10:00 on Saturday and Sunday.', cron('0 10 * * 0,6'), [
    sh('settings put global zen_mode 0'),
    log('weekend DND lifted'),
  ]],
];

T.push(...T2);

// ---- graph builder ----
function slug(name) {
  return 'tpl_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48);
}

function buildFlow(entry) {
  const [category, name, description, trigger, steps, opts = {}] = entry;
  const nodes = [{ id: 't', type: 'trigger', params: { triggerType: trigger.type, ...trigger } }];
  const edges = [];
  let n = 0;
  const nid = () => 'n' + (++n);
  const link = (froms, to) => {
    for (const f of froms) edges.push(f.branch ? { from: f.id, to, branch: f.branch } : { from: f.id, to });
  };

  function seq(list, from) {
    let outs = from;
    for (const step of list || []) {
      if (step && step.if) {
        const cid = nid();
        nodes.push({ id: cid, type: 'condition', params: step.if });
        link(outs, cid);
        outs = [
          ...seq(step.then, [{ id: cid, branch: 'true' }]),
          ...seq(step.else, [{ id: cid, branch: 'false' }]),
        ];
      } else {
        const id = nid();
        nodes.push({ id, type: step[0], params: step[1] || {} });
        link(outs, id);
        outs = [{ id }];
      }
    }
    return outs;
  }

  const exits = seq(steps, [{ id: 't' }]);
  const endId = nid();
  nodes.push({ id: endId, type: 'end', params: {} });
  link(exits, endId);

  return {
    id: slug(name),
    name,
    category,
    description,
    flow: {
      name,
      description,
      enabled: false,
      deviceScope: opts.scope || 'selected',
      trigger: { ...trigger },
      variables: opts.variables || {},
      retry: opts.retry || { attempts: 1, delayMs: 2000 },
      nodes,
      edges,
    },
  };
}

const templates = T.map(buildFlow);

// de-duplicate ids
const seen = new Set();
for (const t of templates) {
  let id = t.id;
  let i = 2;
  while (seen.has(id)) id = `${t.id}_${i++}`;
  seen.add(id);
  t.id = id;
}

fs.writeFileSync(OUT, JSON.stringify(templates, null, 2) + '\n', 'utf8');
const byCat = {};
for (const t of templates) byCat[t.category] = (byCat[t.category] || 0) + 1;
console.log(`wrote ${templates.length} templates to ${path.relative(process.cwd(), OUT)}`);
for (const [c, n] of Object.entries(byCat)) console.log(`  ${c}: ${n}`);
