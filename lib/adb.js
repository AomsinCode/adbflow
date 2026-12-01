import { spawn, execFile } from 'node:child_process';
import { loadSettings } from '../config/settings.js';
import path from 'node:path';

function adbBin() {
  const s = loadSettings();
  if (s.adbPath) return s.adbPath;
  if (process.env.ADB_PATH) return process.env.ADB_PATH;
  return 'adb';
}

function run(args, { serial, timeout = 30000, input } = {}) {
  return new Promise((resolve) => {
    const full = [];
    if (serial) full.push('-s', serial);
    full.push(...args);
    const bin = adbBin();
    const child = spawn(bin, full, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = Buffer.alloc(0);
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeout);
    child.stdout.on('data', (d) => { stdout = Buffer.concat([stdout, d]); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: err.message || String(err), notFound: err.code === 'ENOENT' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (input !== undefined) { try { child.stdin.end(); } catch {} }
      resolve({ code: code ?? 0, stdout, stderr });
    });
    if (input !== undefined) {
      try { child.stdin.write(input); child.stdin.end(); } catch {}
    } else {
      try { child.stdin.end(); } catch {}
    }
  });
}

export async function adbVersion() {
  const r = await run(['version'], { timeout: 10000 });
  if (r.notFound) return { available: false, version: null, error: 'adb not found. Install Android Platform Tools and set the path in Settings.' };
  const text = (r.stdout.toString('utf8') + r.stderr).trim();
  const m = text.match(/Version\s+([\d.]+)/i) || text.match(/Android Debug Bridge version ([\d.]+)/i);
  return { available: r.code === 0, version: m ? m[1] : text.split('\n')[0], error: r.code !== 0 ? (r.stderr || 'adb failed') : null };
}

export async function listDevices() {
  const r = await run(['devices', '-l'], { timeout: 15000 });
  if (r.notFound) return { ok: false, error: r.stderr, devices: [] };
  const lines = r.stdout.toString('utf8').split(/\r?\n/);
  const devices = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('List of devices')) continue;
    const parts = t.split(/\s+/);
    const serial = parts[0];
    const state = parts[1] || 'unknown';
    const info = {};
    for (const p of parts.slice(2)) {
      const eq = p.indexOf(':');
      if (eq > 0) info[p.slice(0, eq)] = p.slice(eq + 1);
    }
    devices.push({ serial, state, ...info });
  }
  return { ok: r.code === 0, error: r.code !== 0 ? r.stderr : null, devices };
}

async function shell(serial, cmd, timeout = 15000) {
  return run(['shell', cmd], { serial, timeout });
}

export async function deviceInfo(serial) {
  const getprop = async (key) => {
    const r = await shell(serial, `getprop ${key}`);
    return r.stdout.toString('utf8').trim();
  };
  const info = {};
  try {
    info.model = await getprop('ro.product.model');
    info.brand = await getprop('ro.product.brand');
    info.android = await getprop('ro.build.version.release');
    info.sdk = await getprop('ro.build.version.sdk');
  } catch {}
  // size
  try {
    const r = await shell(serial, 'wm size');
    const m = r.stdout.toString('utf8').match(/(\d+)x(\d+)/);
    if (m) { info.width = Number(m[1]); info.height = Number(m[2]); }
  } catch {}
  // battery
  try {
    const r = await shell(serial, 'dumpsys battery');
    const txt = r.stdout.toString('utf8');
    const level = txt.match(/level:\s*(\d+)/);
    const status = txt.match(/status:\s*(\d+)/);
    const temp = txt.match(/temperature:\s*(\d+)/);
    if (level) info.battery = Number(level[1]);
    if (status) info.batteryStatus = Number(status[1]);
    if (temp) info.batteryTemp = (Number(temp[1]) / 10).toFixed(1);
  } catch {}
  // storage
  try {
    const r = await shell(serial, 'df /sdcard');
    const lines = r.stdout.toString('utf8').trim().split(/\r?\n/);
    if (lines.length >= 2) {
      const cols = lines[lines.length - 1].trim().split(/\s+/);
      // filesystem size used avail use% mounted
      info.storage = { size: cols[1], used: cols[2], avail: cols[3], use: cols[4] };
    }
  } catch {}
  // screen + network state (used by flow conditions)
  try {
    const r = await shell(serial, 'dumpsys power');
    const txt = r.stdout.toString('utf8');
    const wake = txt.match(/mWakefulness=(\w+)/);
    if (wake) info.screenOn = wake[1] === 'Awake';
  } catch {}
  try {
    const [air, wifi, data] = await Promise.all([
      shell(serial, 'settings get global airplane_mode_on'),
      shell(serial, 'settings get global wifi_on'),
      shell(serial, 'settings get global mobile_data'),
    ]);
    const v = (r) => r.stdout.toString('utf8').trim();
    if (v(air) === '1') info.network = 'airplane';
    else if (v(wifi) === '1') info.network = 'wifi';
    else if (v(data) === '1') info.network = 'mobile';
    else info.network = 'none';
  } catch {}
  return info;
}

/** Cheap battery-only read for the event poller (one adb call instead of eight). */
export async function batteryLevel(serial) {
  const r = await shell(serial, 'dumpsys battery');
  const txt = r.stdout.toString('utf8');
  const level = txt.match(/level:\s*(\d+)/);
  const charging = /(?:status|powered):\s*(?:2|5|true)/.test(txt);
  return {
    ok: r.code === 0 && !!level,
    level: level ? Number(level[1]) : null,
    charging,
    error: r.code !== 0 ? r.stderr : null,
  };
}

export async function screenshot(serial) {
  const r = await run(['exec-out', 'screencap', '-p'], { serial, timeout: 20000 });
  if (r.code !== 0 && r.stdout.length < 100) {
    return { ok: false, error: r.stderr || 'screenshot failed', data: null };
  }
  // validate png magic
  if (r.stdout.length < 8 || r.stdout[0] !== 0x89) {
    return { ok: false, error: r.stderr || 'not a png', data: null };
  }
  return { ok: true, data: r.stdout };
}

export async function tap(serial, x, y) {
  const r = await shell(serial, `input tap ${Math.round(x)} ${Math.round(y)}`);
  return { ok: r.code === 0, error: r.stderr || null };
}

export async function swipe(serial, x1, y1, x2, y2, duration = 300) {
  const r = await shell(serial, `input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${Math.round(duration)}`);
  return { ok: r.code === 0, error: r.stderr || null };
}

export async function inputText(serial, text) {
  // adb input text uses %s for spaces; quote to protect shell metacharacters
  const escaped = String(text).replace(/ /g, '%s').replace(/'/g, "\\'");
  const r = await shell(serial, `input text '${escaped}'`, 15000);
  if (r.code !== 0) {
    // retry unquoted
    const r2 = await shell(serial, `input text ${escaped}`);
    return { ok: r2.code === 0, error: r2.stderr || r.stderr || null };
  }
  return { ok: true, error: null };
}

export async function keyevent(serial, keycode) {
  const r = await shell(serial, `input keyevent ${keycode}`);
  return { ok: r.code === 0, error: r.stderr || null };
}

export async function shellCommand(serial, cmd, timeout = 20000) {
  const r = await shell(serial, cmd, timeout);
  return { code: r.code, stdout: r.stdout.toString('utf8'), stderr: r.stderr };
}

export async function listPackages(serial) {
  const r = await shell(serial, 'pm list packages -3');
  const lines = r.stdout.toString('utf8').split(/\r?\n/);
  const pkgs = lines.map((l) => l.trim().replace(/^package:/, '')).filter(Boolean);
  return { ok: r.code === 0, packages: pkgs, error: r.stderr || null };
}

export async function installApk(serial, buffer) {
  // write to temp file then adb install
  const fs = await import('node:fs');
  const os = await import('node:os');
  const pathMod = await import('node:path');
  const tmp = pathMod.join(os.tmpdir(), `adbflow-${Date.now()}.apk`);
  fs.writeFileSync(tmp, buffer);
  const r = await run(['install', '-r', tmp], { serial, timeout: 120000 });
  try { fs.unlinkSync(tmp); } catch {}
  return { ok: r.code === 0, output: (r.stdout.toString('utf8') + r.stderr).trim() };
}

export async function installApkPath(serial, filePath) {
  const r = await run(['install', '-r', filePath], { serial, timeout: 180000 });
  return { ok: r.code === 0, output: (r.stdout.toString('utf8') + r.stderr).trim() };
}

export async function uninstallPkg(serial, pkg) {
  const r = await run(['uninstall', pkg], { serial, timeout: 60000 });
  return { ok: r.code === 0, output: (r.stdout.toString('utf8') + r.stderr).trim() };
}

export async function pushFile(serial, remotePath, buffer) {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const pathMod = await import('node:path');
  const tmp = pathMod.join(os.tmpdir(), `adbflow-push-${Date.now()}`);
  fs.writeFileSync(tmp, buffer);
  const r = await run(['push', tmp, remotePath], { serial, timeout: 120000 });
  try { fs.unlinkSync(tmp); } catch {}
  return { ok: r.code === 0, output: (r.stdout.toString('utf8') + r.stderr).trim() };
}

export async function pullFile(serial, remotePath) {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const pathMod = await import('node:path');
  const tmp = pathMod.join(os.tmpdir(), `adbflow-pull-${Date.now()}`);
  const r = await run(['pull', remotePath, tmp], { serial, timeout: 120000 });
  if (r.code !== 0) return { ok: false, error: (r.stdout.toString('utf8') + r.stderr).trim(), data: null };
  let data = null;
  try { data = fs.readFileSync(tmp); } catch (e) { return { ok: false, error: e.message, data: null }; }
  try { fs.unlinkSync(tmp); } catch {}
  return { ok: true, data, name: pathMod.basename(remotePath) };
}

export async function listFiles(serial, remotePath) {
  const r = await shell(serial, `ls -la ${JSON.stringify(remotePath)}`, 15000);
  return { ok: r.code === 0, output: r.stdout.toString('utf8'), error: r.stderr || null };
}

export async function wirelessPair(host, port, code) {
  const r = await run(['pair', `${host}:${port}`, code], { timeout: 30000 });
  if (r.notFound) return { ok: false, output: 'adb not found. Install Android Platform Tools and set the path in Settings (or add it to PATH), then try again.', notFound: true };
  return { ok: r.code === 0, output: (r.stdout.toString('utf8') + r.stderr).trim() };
}

export function parseMdnsServices(text) {
  const services = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const t = raw.trim();
    if (!t || /^List of/i.test(t)) continue;
    const parts = t.split(/\s+/);
    if (parts.length < 3) continue;
    const addr = parts[parts.length - 1];
    const i = addr.lastIndexOf(':');
    const port = Number(addr.slice(i + 1));
    if (i < 1 || !Number.isFinite(port) || port <= 0) continue;
    services.push({ name: parts[0], type: parts[1], host: addr.slice(0, i), port });
  }
  return services;
}

export async function mdnsServices() {
  const r = await run(['mdns', 'services'], { timeout: 8000 });
  if (r.notFound) return { ok: false, error: 'adb not found. Install Android Platform Tools and set the path in Settings.', services: [] };
  const text = (r.stdout.toString('utf8') + r.stderr).trim();
  if (r.code !== 0) return { ok: false, error: text || 'adb mdns services failed', services: [] };
  const services = parseMdnsServices(text);
  if (!services.length && /mdns daemon unavailable|unknown command|not supported/i.test(text)) {
    return { ok: false, error: text.split(/\r?\n/)[0], services: [] };
  }
  return { ok: true, services, output: text };
}

export async function wirelessConnect(host, port) {
  const r = await run(['connect', `${host}:${port}`], { timeout: 30000 });
  if (r.notFound) return { ok: false, output: 'adb not found. Install Android Platform Tools and set the path in Settings (or add it to PATH), then try again.', notFound: true };
  return { ok: r.code === 0, output: (r.stdout.toString('utf8') + r.stderr).trim() };
}

export async function wirelessDisconnect(serial) {
  const r = await run(['disconnect', serial], { timeout: 15000 });
  if (r.notFound) return { ok: false, output: 'adb not found. Install Android Platform Tools and set the path in Settings (or add it to PATH), then try again.', notFound: true };
  return { ok: r.code === 0, output: (r.stdout.toString('utf8') + r.stderr).trim() };
}

export function spawnLogcat(serial, filter, onLine, onClose) {
  const full = serial ? ['-s', serial] : [];
  full.push('logcat');
  if (filter) full.unshift(...filter.split(/\s+/).filter(Boolean));
  // put filter args after logcat? adb logcat supports filters as trailing; easier append
  const bin = adbBin();
  const args = serial ? ['-s', serial, 'logcat'] : ['logcat'];
  if (filter) args.push(...filter.split(/\s+/).filter(Boolean));
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const l of lines) if (l.length) onLine(l);
  });
  child.stderr.on('data', (d) => { onLine('[stderr] ' + d.toString('utf8').trim()); });
  child.on('close', (code) => { if (buf.length) onLine(buf); onClose(code); });
  child.on('error', (err) => { onLine('[error] ' + (err.message || err)); onClose(-1); });
  return child;
}