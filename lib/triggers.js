import * as adb from './adb.js';
import { loadFlows } from './store.js';
import { execute } from './scheduler.js';

const POLL_MS = 5000; // device list + battery
const EVENT_MS = 10000; // screen / notifications / calls / sms / foreground / files
const REFRESH_MS = 30000;

let prevDevices = null; // null until the first poll, so we don't fire "connect" for devices that were already attached
const prevBattery = new Map(); // serial -> last known level
let timer = null;
let eventTimer = null;
let lastBatteryRead = 0;
let ctx = {};
let polling = false;
let eventPolling = false;

// per-event last state, so a trigger fires on a change rather than every poll
const lastScreen = new Map(); // serial -> true/false
const lastApp = new Map(); // serial -> package
const lastCall = new Map(); // serial -> call state
const lastSms = new Map(); // serial -> newest message id
const lastFiles = new Map(); // serial|path -> mtime seconds
const seenNotifications = new Map(); // serial -> Map(fingerprint -> timestamp)
const bootFired = new Set(); // serials whose boot trigger already ran

const EVENT_TRIGGERS = [
  'screen_on', 'screen_off', 'app_foreground', 'notification',
  'sms', 'call', 'file_change', 'boot',
];

export function start(ctxArg) {
  ctx = ctxArg || {};
  if (timer) clearInterval(timer);
  if (eventTimer) clearInterval(eventTimer);
  timer = setInterval(poll, POLL_MS);
  eventTimer = setInterval(pollEvents, EVENT_MS);
  poll();
  setTimeout(pollEvents, 3000);
}

export function stop() {
  if (timer) { clearInterval(timer); timer = null; }
  if (eventTimer) { clearInterval(eventTimer); eventTimer = null; }
}

function enabledFlows(type) {
  return loadFlows().filter((f) => f.enabled && f.trigger && f.trigger.type === type);
}

function anyEnabled(types) {
  return types.some((t) => enabledFlows(t).length > 0);
}

/** Match a trigger's optional package/address filter. Empty means "any". */
function matches(value, filter) {
  if (!filter || filter === 'any' || filter === '*') return true;
  return String(value || '').toLowerCase().includes(String(filter).toLowerCase());
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const r = await adb.listDevices();
    const devices = (r.devices || []).filter((d) => d.state === 'device').map((d) => d.serial);
    ctx.devices = devices;

    if (prevDevices === null) {
      prevDevices = devices; // baseline only
    } else {
      const connected = devices.filter((d) => !prevDevices.includes(d));
      const disconnected = prevDevices.filter((d) => !devices.includes(d));
      for (const serial of connected) {
        await fire('device_connect', serial, devices);
        await checkBoot(serial, devices);
      }
      for (const serial of disconnected) {
        await fire('device_disconnect', serial, devices);
        bootFired.delete(serial);
      }
      prevDevices = devices;
    }

    // Battery checks are the expensive part; once per REFRESH_MS is plenty.
    const now = Date.now();
    if (now - lastBatteryRead >= REFRESH_MS) {
      lastBatteryRead = now;
      await checkBatteries(devices);
    }
  } catch {
    // adb missing / transient failure: keep polling quietly
  } finally {
    polling = false;
  }
}

async function checkBoot(serial, devices) {
  const flows = enabledFlows('boot');
  if (!flows.length || bootFired.has(serial)) return;
  try {
    const r = await adb.shellCommand(serial, 'getprop sys.boot_completed', 8000);
    if (String(r.stdout || '').trim() !== '1') return;
  } catch { return; }
  bootFired.add(serial);
  for (const f of flows) {
    if (f.trigger.device && f.trigger.device !== serial && f.trigger.device !== 'any') continue;
    await execute(f, { ...ctx, devices, deviceSerial: serial });
  }
}

async function checkBatteries(devices) {
  const flows = enabledFlows('battery_below');
  if (!flows.length) return;

  for (const serial of devices) {
    let reading;
    try { reading = await adb.batteryLevel(serial); } catch { continue; }
    if (!reading.ok || reading.level == null) continue;
    const level = reading.level;
    const prev = prevBattery.get(serial);
    for (const f of flows) {
      if (f.trigger.device && f.trigger.device !== serial && f.trigger.device !== 'any') continue;
      const thr = Number(f.trigger.threshold);
      if (!Number.isFinite(thr)) continue;
      const crossed = level < thr && (prev == null || prev >= thr);
      if (crossed) await execute(f, { ...ctx, devices, deviceSerial: serial });
    }
    prevBattery.set(serial, level);
  }
  // forget devices that went away so reconnecting re-reads them
  for (const serial of [...prevBattery.keys()]) if (!devices.includes(serial)) prevBattery.delete(serial);
}

async function fire(type, serial, devices, extra = {}) {
  const flows = loadFlows().filter((f) => f.enabled && f.trigger && f.trigger.type === type);
  for (const f of flows) {
    if (f.trigger.device && f.trigger.device !== serial && f.trigger.device !== 'any') continue;
    const t = f.trigger;
    if (t.package && !matches(extra.package, t.package)) continue;
    if (t.contains && !matches(`${extra.title || ''} ${extra.text || ''}`, t.contains)) continue;
    if (t.address && !matches(extra.address, t.address)) continue;
    await execute(f, { ...ctx, devices, deviceSerial: serial });
  }
}

// ---- event polling ----
async function pollEvents() {
  if (eventPolling) return;
  eventPolling = true;
  try {
    const devices = Array.isArray(ctx.devices) ? ctx.devices : [];
    if (!devices.length) return;

    const wantScreen = anyEnabled(['screen_on', 'screen_off']);
    const wantApp = anyEnabled(['app_foreground']);
    const wantNotif = anyEnabled(['notification']);
    const wantSms = anyEnabled(['sms']);
    const wantCall = anyEnabled(['call']);
    const fileFlows = enabledFlows('file_change');

    for (const serial of devices) {
      if (wantScreen) await pollScreen(devices, serial);
      if (wantApp) await pollForeground(devices, serial);
      if (wantNotif) await pollNotifications(devices, serial);
      if (wantSms) await pollSms(devices, serial);
      if (wantCall) await pollCall(devices, serial);
      if (fileFlows.length) await pollFiles(devices, serial, fileFlows);
    }

    // drop state for devices that are gone
    for (const map of [lastScreen, lastApp, lastCall, lastSms, seenNotifications]) {
      for (const serial of [...map.keys()]) if (!devices.includes(serial)) map.delete(serial);
    }
  } catch {
    // adb missing: stay quiet, the next tick retries
  } finally {
    eventPolling = false;
  }
}

async function pollScreen(devices, serial) {
  let on;
  try {
    const r = await adb.shellCommand(serial, 'dumpsys power', 8000);
    if (r.code !== 0) return;
    const m = /mWakefulness=(\w+)/.exec(r.stdout || '');
    if (!m) return;
    on = m[1] === 'Awake';
  } catch { return; }
  const prev = lastScreen.get(serial);
  lastScreen.set(serial, on);
  if (prev === undefined || prev === on) return;
  await fire(on ? 'screen_on' : 'screen_off', serial, devices);
}

async function pollForeground(devices, serial) {
  let pkg = '';
  try {
    let r = await adb.shellCommand(serial, 'dumpsys window displays', 8000);
    let text = r.stdout || '';
    let m = /mCurrentFocus=.*?\s([\w.]+)\/[\w.$]+/.exec(text);
    if (!m) {
      r = await adb.shellCommand(serial, 'dumpsys activity activities', 8000);
      text = r.stdout || '';
      m = /(?:topResumedActivity|mResumedActivity|mFocusedApp).*?\s([\w.]+)\/[\w.$]+/.exec(text);
    }
    if (!m) return;
    pkg = m[1];
  } catch { return; }
  const prev = lastApp.get(serial);
  lastApp.set(serial, pkg);
  if (!prev || prev === pkg) return;
  await fire('app_foreground', serial, devices, { package: pkg });
}

async function pollNotifications(devices, serial) {
  let text = '';
  try {
    const r = await adb.shellCommand(serial, 'dumpsys notification --noredact', 12000);
    if (r.code !== 0) return;
    text = r.stdout || '';
  } catch { return; }
  if (!text) return;

  const seen = seenNotifications.get(serial) || new Map();
  const now = Date.now();
  const fresh = [];
  const blocks = text.split(/NotificationRecord\{/).slice(1);
  for (const block of blocks) {
    const pkgM = /pkg=([\w.]+)/.exec(block);
    if (!pkgM) continue;
    const pkg = pkgM[1];
    const title = /android\.title=(?:String\s*\()?([^)\n]*)/.exec(block)?.[1]?.trim() || '';
    const body = /android\.text=(?:String\s*\()?([^)\n]*)/.exec(block)?.[1]?.trim() || '';
    const fingerprint = `${pkg}|${title}|${body}`;
    if (!seen.has(fingerprint)) fresh.push({ pkg, title, text: body, fingerprint });
  }
  for (const n of fresh) seen.set(n.fingerprint, now);
  // keep the map small: forget fingerprints older than a minute and cap the size
  for (const [fp, at] of seen) if (now - at > 60000) seen.delete(fp);
  while (seen.size > 200) seen.delete(seen.keys().next().value);
  seenNotifications.set(serial, seen);

  // the first read is a baseline, otherwise every notification already on screen would fire
  if (!seen.has('__baseline__')) {
    seen.set('__baseline__', now);
    return;
  }
  for (const n of fresh) {
    await fire('notification', serial, devices, { package: n.pkg, title: n.title, text: n.text });
  }
}

async function pollSms(devices, serial) {
  let row = '';
  try {
    const cmd = 'content query --uri content://sms/inbox --projection _id,address,body --sort "_id DESC"';
    const r = await adb.shellCommand(serial, cmd, 12000);
    if (r.code !== 0) return;
    row = (r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('Row:')) || '';
  } catch { return; }
  if (!row) return;
  const id = /_id=(\d+)/.exec(row)?.[1];
  const address = /address=([^,]*)/.exec(row)?.[1] || '';
  if (!id) return;
  const prev = lastSms.get(serial);
  lastSms.set(serial, id);
  if (!prev || prev === id) return; // baseline / no new message
  await fire('sms', serial, devices, { address, text: row });
}

async function pollCall(devices, serial) {
  let state = null;
  let number = '';
  try {
    const r = await adb.shellCommand(serial, 'dumpsys telephony.registry', 10000);
    if (r.code !== 0) return;
    const text = r.stdout || '';
    const m = /mCallState=(\d+)/.exec(text);
    if (m) state = Number(m[1]);
    number = /mCallIncomingNumber=([^\s,]*)/.exec(text)?.[1] || '';
  } catch { return; }
  if (state == null) return;
  const prev = lastCall.get(serial);
  lastCall.set(serial, state);
  if (prev === undefined) return; // baseline
  if (prev !== 1 && state === 1) {
    // 1 = RINGING; fire once per incoming call (and again after a missed/answered call resets)
    await fire('call', serial, devices, { address: number, text: number });
  }
}

async function pollFiles(devices, serial, flows) {
  for (const f of flows) {
    const p = f.trigger && f.trigger.path;
    if (!p) continue;
    if (f.trigger.device && f.trigger.device !== serial && f.trigger.device !== 'any') continue;
    const key = `${serial}|${p}`;
    let mtime = null;
    try {
      const r = await adb.shellCommand(serial, `stat -c %Y ${JSON.stringify(p)}`, 8000);
      const v = Number(String(r.stdout || '').trim());
      if (r.code === 0 && Number.isFinite(v)) mtime = v;
    } catch { continue; }
    if (mtime == null) continue;
    const prev = lastFiles.get(key);
    lastFiles.set(key, mtime);
    if (prev === undefined || prev === mtime) continue;
    await fire('file_change', serial, devices, { text: p });
  }
  for (const key of [...lastFiles.keys()]) {
    if (!key.startsWith(serial + '|') && !devices.includes(key.split('|')[0])) lastFiles.delete(key);
  }
}

export const EVENT_TRIGGER_TYPES = EVENT_TRIGGERS;
