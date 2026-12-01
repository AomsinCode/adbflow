import * as adb from './adb.js';
import { loadVars, setVar, appendRun, updateRun, getFlow, loadFlows } from './store.js';
import { validateCron } from './cron.js';
import { loadSettings } from '../config/settings.js';
import { getPlugin, runPlugin } from './plugins.js';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const MAX_STEPS = 2000;
const activeRuns = new Map(); // runId -> { controller, flowId }

export function stopRun(runId) {
  const entry = activeRuns.get(runId);
  if (!entry) return false;
  entry.controller.abort();
  return true;
}
export function stopFlowRuns(flowId) {
  let n = 0;
  for (const entry of activeRuns.values()) {
    if (entry.flowId === flowId) { entry.controller.abort(); n++; }
  }
  return n;
}
export function activeRunIds() { return [...activeRuns.keys()]; }
export function pauseRun(runId) {
  const entry = activeRuns.get(runId);
  if (!entry) return false;
  entry.paused = true;
  return true;
}
export function resumeRun(runId) {
  const entry = activeRuns.get(runId);
  if (!entry) return false;
  entry.paused = false;
  return true;
}
export function isPaused(runId) {
  const entry = activeRuns.get(runId);
  return !!(entry && entry.paused);
}
export function activeRunsFor(flowId) {
  return [...activeRuns.entries()].filter(([, e]) => e.flowId === flowId).map(([id]) => id);
}

// ---- interpolation ----
function builtins() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return {
    now: now.toISOString(),
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    timestamp: String(now.getTime()),
  };
}

function lookup(key, ctx) {
  if (ctx.vars && key in ctx.vars) return ctx.vars[key];
  const scope = { ...builtins(), ...ctx };
  const parts = key.split('.');
  let cur = scope;
  for (const p of parts) {
    if (cur == null) return '';
    cur = cur[p];
  }
  return cur == null ? '' : cur;
}

function interp(value, ctx) {
  if (typeof value !== 'string') return value;
  return value.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, key) => {
    const v = lookup(key, ctx);
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

function coerce(val, type) {
  if (type === 'number') { const n = Number(val); return Number.isFinite(n) ? n : 0; }
  if (type === 'boolean') return val === true || val === 'true';
  if (type === 'json') { try { return JSON.parse(val); } catch { return val; } }
  return val;
}

function resolveDevice(sel, ctx) {
  if (!sel || sel === 'selected') return ctx.deviceSerial || null;
  if (sel === 'all') return ctx.deviceSerial || null;
  if (typeof sel === 'string' && sel.startsWith('$')) {
    const v = ctx.vars[sel.slice(1)];
    if (v) return String(v);
  }
  return interp(sel, ctx) || ctx.deviceSerial || null;
}

function noDevice(nodeType) {
  return { ok: false, error: `No device connected (${nodeType} needs a device)`, next: 'error' };
}

// ---- node execution ----
async function execNode(node, ctx) {
  const t = node.type;
  const p = node.params || {};

  switch (t) {
    case 'start':
      return { ok: true, next: 'default' };

    case 'log':
      ctx.log('info', interp(p.message || '', ctx));
      return { ok: true, next: 'default' };

    case 'delay': {
      const ms = Math.min(Math.max(0, Number(interp(p.ms, ctx)) || 1000), 60000);
      await sleep(ms, ctx);
      ctx.log('info', `waited ${ms}ms`);
      return { ok: true, next: 'default' };
    }

    case 'set_var': {
      const key = interp(p.key || '', ctx);
      if (!key) return { ok: false, error: 'set_var needs a key', next: 'error' };
      const value = coerce(interp(p.value, ctx), p.valueType);
      ctx.vars[key] = value;
      if (p.global === true || p.global === 'true') setVar(key, value);
      ctx.log('info', `set ${key} = ${typeof value === 'object' ? JSON.stringify(value) : value}`);
      return { ok: true, next: 'default' };
    }

    case 'http_request': {
      const url = interp(p.url || '', ctx);
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: `invalid URL: ${url}`, next: 'error' };
      const method = (p.method || 'GET').toUpperCase();
      const headers = {};
      if (p.headers) { try { Object.assign(headers, JSON.parse(interp(p.headers, ctx))); } catch { /* ignore bad headers */ } }
      const body = p.body ? interp(p.body, ctx) : undefined;
      ctx.log('info', `${method} ${url}`);
      const outKey = p.output || 'httpResult';
      try {
        const res = await fetchUrl(url, method, headers, body, Number(p.timeout) || 15000);
        ctx.vars[outKey] = res.body;
        ctx.vars[outKey + 'Status'] = res.status;
        ctx.log('info', `HTTP ${res.status}`);
        const ok = res.status >= 200 && res.status < 300;
        return { ok, next: ok ? 'default' : 'error', error: ok ? undefined : `HTTP ${res.status}` };
      } catch (e) {
        ctx.vars[outKey] = '';
        return { ok: false, error: e.message, next: 'error' };
      }
    }

    case 'condition': {
      // location is the only condition that needs the device, so it reads here
      if ((p.kind || '') === 'location') {
        const serial = resolveDevice(p.device, ctx);
        if (!serial) return noDevice('location');
        const r = await adb.shellCommand(serial, 'dumpsys wifi', 10000);
        const m = /SSID:\s*"?([^",]+)"?/.exec(r.stdout || '');
        const ssid = m ? m[1].trim() : '';
        const want = String(interp(p.ssid ?? p.value ?? '', ctx)).trim();
        const found = !!ssid && ssid.toLowerCase() === want.toLowerCase();
        ctx.vars.wifiSsid = ssid;
        ctx.log('info', `location SSID "${ssid}" ${found ? '==' : '!='} "${want}" → ${found}`);
        return { ok: true, next: found ? 'true' : 'false' };
      }
      const { result, detail, next } = evaluateCondition(p, ctx);
      ctx.log('info', `condition ${detail} → ${result}`);
      return { ok: true, next: next || (result ? 'true' : 'false') };
    }

    case 'shell': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('shell');
      const cmd = interp(p.command || '', ctx);
      ctx.log('info', `[${serial}] $ ${cmd}`);
      const r = await adb.shellCommand(serial, cmd, Number(p.timeout) || 20000);
      ctx.vars[p.output || 'shellResult'] = r.stdout.trim();
      ctx.vars[(p.output || 'shellResult') + 'Code'] = r.code;
      const ok = r.code === 0;
      if (!ok) ctx.log('warn', (r.stderr || '').trim() || `exit code ${r.code}`);
      return { ok, next: ok ? 'default' : 'error', error: ok ? undefined : (r.stderr || `exit ${r.code}`) };
    }

    case 'tap': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('tap');
      const x = Number(interp(p.x, ctx)); const y = Number(interp(p.y, ctx));
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, error: 'tap needs numeric x/y', next: 'error' };
      const r = await adb.tap(serial, x, y);
      return { ok: r.ok, next: r.ok ? 'default' : 'error', error: r.error };
    }

    case 'swipe': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('swipe');
      const n = (v) => Number(interp(v, ctx));
      const r = await adb.swipe(serial, n(p.x1), n(p.y1), n(p.x2), n(p.y2), Number(p.duration) || 300);
      return { ok: r.ok, next: r.ok ? 'default' : 'error', error: r.error };
    }

    case 'text': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('text');
      const r = await adb.inputText(serial, interp(p.text ?? '', ctx));
      return { ok: r.ok, next: r.ok ? 'default' : 'error', error: r.error };
    }

    case 'key': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('key');
      const r = await adb.keyevent(serial, p.keycode || 'KEYCODE_BACK');
      return { ok: r.ok, next: r.ok ? 'default' : 'error', error: r.error };
    }

    case 'launch_app': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('launch_app');
      const pkg = interp(p.package || '', ctx);
      const r = await adb.shellCommand(serial, `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`, 15000);
      const ok = r.code === 0 && !/No activities found|monkey aborted/i.test(r.stdout + r.stderr);
      if (ok) ctx.log('info', `launched ${pkg}`);
      return { ok, next: ok ? 'default' : 'error', error: ok ? undefined : (r.stderr || r.stdout).trim() };
    }

    case 'stop_app': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('stop_app');
      const pkg = interp(p.package || '', ctx);
      const r = await adb.shellCommand(serial, `am force-stop ${pkg}`, 15000);
      return { ok: r.code === 0, next: r.code === 0 ? 'default' : 'error', error: r.stderr };
    }

    case 'install_apk': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('install_apk');
      const apk = interp(p.apkPath || '', ctx);
      if (!apk) return { ok: false, error: 'install_apk needs apkPath', next: 'error' };
      if (!fs.existsSync(apk)) return { ok: false, error: `APK not found: ${apk}`, next: 'error' };
      ctx.log('info', `installing ${path.basename(apk)}`);
      const r = await adb.installApkPath(serial, apk);
      const ok = r.ok && !/^Failure|Failure \[/im.test(r.output);
      ctx.vars[p.output || 'installResult'] = r.output;
      ctx.log(ok ? 'info' : 'error', r.output || (ok ? 'installed' : 'install failed'));
      return { ok, next: ok ? 'default' : 'error', error: ok ? undefined : r.output };
    }

    case 'uninstall_app': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('uninstall_app');
      const pkg = interp(p.package || '', ctx);
      if (!pkg) return { ok: false, error: 'uninstall_app needs a package', next: 'error' };
      const keep = truthy(interp(p.keepData ?? 'false', ctx));
      const r = await adb.shellCommand(serial, `pm uninstall ${keep ? '-k ' : ''}${pkg}`, 60000);
      const out = (r.stdout || '').trim();
      const ok = r.code === 0 && /Success/i.test(out);
      ctx.log(ok ? 'info' : 'error', out || r.stderr || 'uninstall failed');
      return { ok, next: ok ? 'default' : 'error', error: ok ? undefined : (r.stderr || out) };
    }

    case 'screenshot': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('screenshot');
      const r = await adb.screenshot(serial);
      if (!r.ok) return { ok: false, error: r.error, next: 'error' };
      const dir = p.dir ? interp(p.dir, ctx) : path.join(os.tmpdir(), 'adbflow-shots');
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
      const file = path.join(dir, `shot-${Date.now()}.png`);
      fs.writeFileSync(file, r.data);
      ctx.vars[p.output || 'screenshotPath'] = file;
      ctx.log('info', `screenshot saved ${file}`);
      return { ok: true, next: 'default' };
    }

    case 'push_file': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('push_file');
      const local = interp(p.localPath || '', ctx);
      let buf;
      try { buf = fs.readFileSync(local); } catch (e) { return { ok: false, error: e.message, next: 'error' }; }
      const r = await adb.pushFile(serial, interp(p.remotePath || '', ctx), buf);
      ctx.log('info', r.output);
      return { ok: r.ok, next: r.ok ? 'default' : 'error', error: r.ok ? undefined : r.output };
    }

    case 'pull_file': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('pull_file');
      const remote = interp(p.remotePath || '', ctx);
      const r = await adb.pullFile(serial, remote);
      if (!r.ok) return { ok: false, error: r.error, next: 'error' };
      const out = interp(p.localPath, ctx) || path.join(os.tmpdir(), r.name);
      try { fs.writeFileSync(out, r.data); } catch (e) { return { ok: false, error: e.message, next: 'error' }; }
      ctx.vars[p.output || 'pulledPath'] = out;
      ctx.log('info', `pulled ${remote} → ${out}`);
      return { ok: true, next: 'default' };
    }

    case 'wifi_toggle': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('wifi_toggle');
      const on = truthy(interp(p.on, ctx));
      const r = await adb.shellCommand(serial, `svc wifi ${on ? 'enable' : 'disable'}`, 15000);
      ctx.log('info', `wifi ${on ? 'on' : 'off'}`);
      return { ok: r.code === 0, next: r.code === 0 ? 'default' : 'error', error: r.stderr };
    }

    case 'airplane_toggle': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('airplane_toggle');
      const on = truthy(interp(p.on, ctx));
      const a = await adb.shellCommand(serial, `settings put global airplane_mode_on ${on ? 1 : 0}`, 15000);
      await adb.shellCommand(serial, `am broadcast -a android.intent.action.AIRPLANE_MODE --ez state ${on}`, 15000);
      return { ok: a.code === 0, next: a.code === 0 ? 'default' : 'error', error: a.stderr };
    }

    case 'volume': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('volume');
      const level = Math.max(0, Math.min(15, Number(interp(p.level, ctx)) || 0));
      const stream = p.stream || 'music';
      // `cmd media_session` / `media volume` differs per Android version; try both quietly.
      const r = await adb.shellCommand(serial, `media volume --show --stream ${stream} --set ${level}`, 15000);
      if (r.code !== 0) await adb.shellCommand(serial, `cmd media_session volume --stream ${stream} --set ${level}`, 15000);
      ctx.log('info', `${stream} volume → ${level}`);
      return { ok: true, next: 'default' };
    }

    case 'brightness': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('brightness');
      const level = Math.max(0, Math.min(255, Number(interp(p.level, ctx)) || 0));
      const a = await adb.shellCommand(serial, 'settings put system screen_brightness_mode 0', 15000);
      const r = await adb.shellCommand(serial, `settings put system screen_brightness ${level}`, 15000);
      return { ok: a.code === 0 && r.code === 0, next: r.code === 0 ? 'default' : 'error', error: r.stderr };
    }

    case 'notify': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('notify');
      const title = interp(p.title || 'AdbFlow', ctx);
      const text = interp(p.text || '', ctx);
      const cmd = `cmd notification post -S bigtext -t ${JSON.stringify(title)} adbflow_${Date.now()} ${JSON.stringify(text)}`;
      const r = await adb.shellCommand(serial, cmd, 15000);
      ctx.log('info', `notify: ${title} — ${text}`);
      return { ok: r.code === 0, next: r.code === 0 ? 'default' : 'error', error: r.stderr };
    }

    case 'toast_pc':
      ctx.emit('toast', { message: interp(p.message || '', ctx) });
      return { ok: true, next: 'default' };

    case 'reboot': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('reboot');
      ctx.log('warn', `rebooting ${serial}`);
      const r = await adb.shellCommand(serial, 'reboot', 15000);
      return { ok: r.code === 0, next: r.code === 0 ? 'default' : 'error', error: r.stderr };
    }

    case 'clear_cache': {
      const serial = resolveDevice(p.device, ctx);
      if (!serial) return noDevice('clear_cache');
      const pkg = interp(p.package || 'all', ctx);
      if (pkg === 'all') {
        const r = await adb.shellCommand(serial, 'pm list packages -3', 30000);
        const pkgs = r.stdout.split(/\r?\n/).map((l) => l.replace(/^package:/, '').trim()).filter(Boolean);
        let done = 0;
        for (const p2 of pkgs) {
          const c = await adb.shellCommand(serial, `pm clear ${p2}`, 15000);
          if (c.code === 0) done++;
        }
        ctx.log('info', `cleared ${done}/${pkgs.length} apps`);
        return { ok: true, next: 'default' };
      }
      const r = await adb.shellCommand(serial, `pm clear ${pkg}`, 15000);
      return { ok: r.code === 0, next: r.code === 0 ? 'default' : 'error', error: r.stderr };
    }

    // ---- loops ----
    case 'loop': {
      let state = ctx.loops.get(node.id);
      if (!state) {
        const mode = p.mode === 'items' ? 'items' : 'count';
        let items = [];
        if (mode === 'items') {
          const raw = String(interp(p.items ?? '', ctx));
          let parsed = null;
          try { parsed = JSON.parse(raw); } catch { /* plain list below */ }
          items = Array.isArray(parsed)
            ? parsed
            : raw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
        } else {
          const count = Math.min(500, Math.max(0, Number(interp(p.count ?? '1', ctx)) || 0));
          items = Array.from({ length: count }, (_, i) => i);
        }
        if (!items.length) {
          ctx.log('warn', `loop ${node.id} has nothing to iterate`);
          return { ok: true, next: 'after' };
        }
        const cap = Math.min(1000, Math.max(1, Number(p.max) || items.length));
        state = {
          items: items.slice(0, cap),
          index: -1,
          varName: interp(p.itemVar || 'item', ctx) || 'item',
        };
        ctx.loops.set(node.id, state);
      }
      state.index++;
      if (state.index >= state.items.length) {
        ctx.loops.delete(node.id);
        ctx.log('info', `loop ${node.id} finished (${state.items.length} iterations)`);
        return { ok: true, next: 'after' };
      }
      ctx.vars[state.varName] = state.items[state.index];
      ctx.vars[state.varName + 'Index'] = state.index;
      ctx.loopStack.push(node.id);
      ctx.log('info', `loop ${node.id} iteration ${state.index + 1}/${state.items.length}`);
      return { ok: true, next: 'body' };
    }

    case 'loop_end': {
      const loopId = ctx.loopStack.pop();
      if (!loopId) return { ok: true, next: 'default' }; // not inside a loop: just continue
      return { ok: true, next: null, goto: loopId };
    }

    // ---- sub-flows ----
    case 'run_flow': {
      const wanted = interp(p.flowId || '', ctx).trim();
      if (!wanted) return { ok: false, error: 'run_flow needs a flow id or name', next: 'error' };
      const target = getFlow(wanted) || loadFlows().find((f) => f.name === wanted);
      if (!target) return { ok: false, error: `flow not found: ${wanted}`, next: 'error' };
      if (target.id === ctx.flow.id || ctx.chain.includes(target.id)) {
        return { ok: false, error: `recursive sub-flow: ${target.name}`, next: 'error' };
      }
      if (ctx.chain.length >= 5) return { ok: false, error: 'sub-flow nesting limit (5) reached', next: 'error' };
      ctx.log('info', `running sub-flow ${target.name}`);
      const subRun = await runFlow(target, {
        deviceSerial: resolveDevice(p.device, ctx),
        devices: ctx.devices,
        emit: ctx._emit,
        chain: [...ctx.chain, ctx.flow.id],
      });
      const outKey = interp(p.output || 'subflowResult', ctx) || 'subflowResult';
      ctx.vars[outKey] = subRun.variables || {};
      ctx.vars[outKey + 'Status'] = subRun.status;
      const ok = subRun.status === 'success';
      if (!ok) ctx.log('error', `sub-flow ${target.name} finished ${subRun.status}`);
      return { ok, next: ok ? 'default' : 'error', error: ok ? undefined : `sub-flow ${target.name}: ${subRun.status}` };
    }

    // ---- AI step (server-side key from Settings; never stored in the flow) ----
    case 'ai_prompt': {
      const s = loadSettings();
      if (!s.aiApiKey) return { ok: false, error: 'AI step needs an API key in Settings → AI', next: 'error' };
      const prompt = interp(p.prompt || '', ctx);
      if (!prompt.trim()) return { ok: false, error: 'ai_prompt needs a prompt', next: 'error' };
      const system = p.system ? interp(p.system, ctx) : '';
      const messages = [];
      if (system.trim()) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: prompt });
      const body = JSON.stringify({
        model: p.model ? interp(p.model, ctx) : s.aiModel,
        messages,
        temperature: Number(p.temperature ?? 0.4),
      });
      ctx.log('info', `ai: ${prompt.slice(0, 120)}`);
      try {
        const res = await fetchUrl(s.aiEndpoint, 'POST', {
          Authorization: `Bearer ${s.aiApiKey}`,
          'Content-Type': 'application/json',
        }, body, Number(p.timeout) || 60000);
        if (res.status < 200 || res.status >= 300) {
          return { ok: false, error: `AI HTTP ${res.status}: ${String(res.body).slice(0, 200)}`, next: 'error' };
        }
        let parsed;
        try { parsed = JSON.parse(res.body); } catch { parsed = null; }
        const text = parsed?.choices?.[0]?.message?.content ?? parsed?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
        if (!text) return { ok: false, error: 'AI returned no text', next: 'error' };
        const outKey = interp(p.output || 'aiResult', ctx) || 'aiResult';
        ctx.vars[outKey] = text;
        ctx.log('info', `ai → ${String(text).slice(0, 300)}`);
        return { ok: true, next: 'default' };
      } catch (e) {
        return { ok: false, error: e.message, next: 'error' };
      }
    }

    case 'end':
      return { ok: true, next: null };

    default:
      if (getPlugin(t)) {
        return runPlugin(t, {
          serial: resolveDevice(p.device, ctx),
          flow: ctx.flow,
          vars: ctx.vars,
          devices: ctx.devices,
          log: ctx.log,
          emit: (type, data) => ctx.emit(type, data),
          interp: (v) => interp(v, ctx),
        }, p);
      }
      return { ok: false, error: `unknown node type: ${t}`, next: 'error' };
  }
}

function truthy(v) {
  return v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
}

function sleep(ms, ctx) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    const tick = setInterval(() => {
      if (ctx && ctx.aborted) { clearTimeout(t); clearInterval(tick); resolve(); }
    }, 200);
    setTimeout(() => clearInterval(tick), ms + 300);
  });
}

// ---- conditions ----
function evaluateCondition(p, ctx) {
  const kind = p.kind || 'compare';

  if (kind === 'switch') {
    const value = String(interp(p.left ?? p.value ?? '', ctx)).trim();
    const cases = String(p.cases || '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    for (const entry of cases) {
      const eq = entry.indexOf('=');
      if (eq < 0) continue;
      const key = entry.slice(0, eq).trim();
      const branch = entry.slice(eq + 1).trim() || 'default';
      if (key === value) return { result: true, next: branch, detail: `switch "${value}" → ${branch}` };
    }
    return { result: false, next: p.fallback || 'default', detail: `switch "${value}" → fallback` };
  }

  if (kind === 'compare') {
    const left = interp(p.left ?? '', ctx);
    const right = interp(p.right ?? '', ctx);
    const op = p.op || '==';
    const ln = Number(left); const rn = Number(right);
    const numeric = left.trim() !== '' && right.trim() !== '' && Number.isFinite(ln) && Number.isFinite(rn);
    let result = false;
    switch (op) {
      case '==': result = numeric ? ln === rn : left === right; break;
      case '!=': result = numeric ? ln !== rn : left !== right; break;
      case '>': result = numeric && ln > rn; break;
      case '>=': result = numeric && ln >= rn; break;
      case '<': result = numeric && ln < rn; break;
      case '<=': result = numeric && ln <= rn; break;
      case 'contains': result = String(left).includes(String(right)); break;
      case 'startsWith': result = String(left).startsWith(String(right)); break;
      case 'regex': try { result = new RegExp(right).test(String(left)); } catch { result = false; } break;
      default: result = false;
    }
    return { result, detail: `"${left}" ${op} "${right}"` };
  }

  if (kind === 'device_state') {
    const field = p.field || 'battery';
    const info = ctx.deviceInfo || {};
    const compare = (actual, expect, op) => {
      const a = Number(actual); const e = Number(expect);
      switch (op) {
        case '>': return a > e;
        case '>=': return a >= e;
        case '<': return a < e;
        case '<=': return a <= e;
        case '!=': return a !== e;
        default: return a === e;
      }
    };
    if (field === 'battery') {
      const thr = Number(interp(p.threshold, ctx));
      const val = Number(info.battery);
      const op = p.op || '<';
      if (!Number.isFinite(val)) return { result: false, detail: 'battery unknown (no device)' };
      return { result: compare(val, Number.isFinite(thr) ? thr : 20, op), detail: `battery ${val}% ${op} ${thr}%` };
    }
    if (field === 'charging') {
      const charging = info.batteryStatus === 2 || info.batteryStatus === 5;
      const want = truthy(interp(p.value ?? 'true', ctx));
      return { result: charging === want, detail: `charging=${charging}` };
    }
    if (field === 'screen_on') {
      const val = info.screenOn;
      const want = truthy(interp(p.value ?? 'true', ctx));
      if (typeof val !== 'boolean') return { result: false, detail: 'screen state unknown' };
      return { result: val === want, detail: `screen_on=${val}` };
    }
    if (field === 'network') {
      const want = String(interp(p.value ?? 'wifi', ctx)).toLowerCase();
      const net = String(info.network || '').toLowerCase();
      if (!net) return { result: false, detail: 'network unknown' };
      return { result: net === want, detail: `network=${net}` };
    }
    return { result: false, detail: `unknown field ${field}` };
  }

  if (kind === 'time_window') {
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    const days = Array.isArray(p.days)
      ? p.days.map(Number)
      : String(p.days || '').split(/[,\s]+/).filter(Boolean).map(Number);
    if (days.length && !days.includes(now.getDay())) {
      return { result: false, detail: `weekday ${now.getDay()} not in [${days}]` };
    }
    const parse = (s, fallback) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
      if (!m) return fallback;
      return Number(m[1]) * 60 + Number(m[2]);
    };
    const s = parse(p.start, 0);
    const e = parse(p.end, 23 * 60 + 59);
    const inWindow = s <= e ? (mins >= s && mins <= e) : (mins >= s || mins <= e);
    const pad = (n) => String(n).padStart(2, '0');
    return { result: inWindow, detail: `${pad(now.getHours())}:${pad(now.getMinutes())} in ${p.start}–${p.end} = ${inWindow}` };
  }

  return { result: false, detail: `unknown condition kind ${kind}` };
}

// ---- http ----
function fetchUrl(url, method, headers, body, timeout) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { reject(new Error('invalid URL')); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const opts = { method, headers: { ...headers }, timeout };
    if (body) {
      opts.headers['Content-Length'] = Buffer.byteLength(body);
      if (!opts.headers['Content-Type'] && !opts.headers['content-type']) opts.headers['Content-Type'] = 'application/json';
    }
    const req = lib.request(url, opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`timeout after ${timeout}ms`)));
    if (body) req.write(body);
    req.end();
  });
}

// ---- graph helpers ----
function normalizeBranch(b) { return !b || b === 'default' ? 'default' : b; }

function nextNode(edges, fromId, branch) {
  const outs = edges.filter((e) => e.from === fromId);
  if (!outs.length) return null;
  const want = normalizeBranch(branch);
  const exact = outs.find((e) => normalizeBranch(e.branch) === want);
  if (exact) return exact.to;
  if (want !== 'default') {
    const def = outs.find((e) => normalizeBranch(e.branch) === 'default');
    if (def) return def.to;
  }
  return null;
}

function hasBranch(edges, fromId, branch) {
  return edges.some((e) => e.from === fromId && normalizeBranch(e.branch) === branch);
}

// ---- runner ----
export async function runFlow(flow, { deviceSerial = null, devices = [], emit, signal, chain = [] } = {}) {
  const runId = 'run_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const controller = new AbortController();
  const entry = { controller, flowId: flow.id, paused: false, runId };
  activeRuns.set(runId, entry);
  if (signal) signal.addEventListener('abort', () => controller.abort());

  const run = {
    id: runId,
    flowId: flow.id,
    flowName: flow.name,
    deviceSerial: deviceSerial || null,
    startedAt: new Date().toISOString(),
    status: 'running',
    steps: [],
    variables: {},
  };

  const ctx = {
    flow,
    vars: { ...(flow.variables || {}), ...loadVars() },
    deviceSerial: deviceSerial || null,
    device: { serial: deviceSerial || null },
    devices: devices || [],
    deviceInfo: null,
    loops: new Map(),
    loopStack: [],
    chain: Array.isArray(chain) ? chain : [],
    _emit: emit,
    get paused() { return entry.paused; },
    get aborted() { return controller.signal.aborted; },
    log(level, message) {
      const step = { time: new Date().toISOString(), level, message: String(message) };
      run.steps.push(step);
      if (emit) { try { emit({ type: 'step', runId, flowId: flow.id, step }); } catch { /* ignore */ } }
    },
    emit(type, data) { if (emit) { try { emit({ type, runId, flowId: flow.id, ...data }); } catch { /* ignore */ } } },
  };

  // a paused run waits here before every step instead of burning CPU
  async function waitWhilePaused() {
    let logged = false;
    while (entry.paused && !controller.signal.aborted) {
      if (!logged) { ctx.log('info', 'run paused'); logged = true; }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (logged && !controller.signal.aborted) ctx.log('info', 'run resumed');
  }

  appendRun(run); // visible as "running" in history while it executes

  if (deviceSerial) {
    try { ctx.deviceInfo = await adb.deviceInfo(deviceSerial); } catch { /* device info is optional */ }
  }

  const nodes = flow.nodes || [];
  const edges = flow.edges || [];
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));

  const startId = nodes.find((n) => n.type === 'start')?.id
    || nodes.find((n) => n.type === 'trigger')?.id
    || nodes[0]?.id;

  let current = startId;
  let stepCount = 0;
  let failed = false;

  try {
    while (current && stepCount < MAX_STEPS && !ctx.aborted) {
      await waitWhilePaused();
      if (ctx.aborted) break;
      stepCount++;
      const node = byId[current];
      if (!node) { ctx.log('error', `missing node "${current}"`); failed = true; break; }

      if (node.type === 'trigger') { current = nextNode(edges, current, 'default'); continue; }
      if (node.type === 'end') break;

      let res;
      try { res = await execNode(node, ctx); }
      catch (e) { res = { ok: false, error: e.message, next: 'error' }; }

      // retry policy on failure
      const retry = flow.retry || {};
      if (!res.ok && !ctx.aborted) {
        const attempts = Math.max(0, Number(retry.attempts) || 0);
        for (let i = 0; i < attempts && !ctx.aborted; i++) {
          ctx.log('warn', `retry ${i + 1}/${attempts} ${node.type}`);
          await sleep(Number(retry.delayMs) || 1000, ctx);
          if (ctx.aborted) break;
          try { res = await execNode(node, ctx); } catch (e) { res = { ok: false, error: e.message, next: 'error' }; }
          if (res.ok) break;
        }
      }

      if (!res.ok && res.error) ctx.log('error', `${node.type}: ${res.error}`);

      if (ctx.aborted) break;

      if (!res.ok) {
        failed = true;
        if (hasBranch(edges, current, 'error')) {
          current = nextNode(edges, current, 'error');
          continue;
        }
        ctx.log('error', `stopped at node ${node.id} (${node.type}) — no error branch`);
        break;
      }

      if (res.goto) { current = res.goto; continue; } // loop_end jumps back to its loop
      const named = typeof res.next === 'string' && res.next !== '';
      const branch = named ? res.next : 'default';
      current = nextNode(edges, current, branch);
      if (named && !current) {
        ctx.log('warn', `node has no "${res.next}" branch — flow ends`);
      }
    }

    if (stepCount >= MAX_STEPS) {
      ctx.log('error', `step limit ${MAX_STEPS} reached`);
      failed = true;
    }
    run.status = ctx.aborted ? 'aborted' : (failed ? 'error' : 'success');
  } catch (e) {
    run.status = 'error';
    ctx.log('error', e.message);
  } finally {
    // optional failure screenshot: evidence of the phone's last state
    if (run.status !== 'success' && flow.screenshotOnError === true && deviceSerial && !ctx.aborted) {
      try {
        const shot = await adb.screenshot(deviceSerial);
        if (shot.ok) {
          const dir = path.join(os.tmpdir(), 'adbflow-shots');
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, `fail-${runId}.png`);
          fs.writeFileSync(file, shot.data);
          ctx.log('info', `failure screenshot: ${file}`);
        }
      } catch { /* a missing screenshot must not hide the real error */ }
    }
    run.finishedAt = new Date().toISOString();
    run.durationMs = new Date(run.finishedAt) - new Date(run.startedAt);
    run.variables = ctx.vars;
    updateRun(runId, {
      status: run.status, finishedAt: run.finishedAt, durationMs: run.durationMs,
      steps: run.steps, variables: run.variables,
    });
    activeRuns.delete(runId);
    if (emit) { try { emit({ type: 'done', runId, flowId: flow.id, status: run.status, run }); } catch { /* ignore */ } }
  }

  return run;
}

export function validateFlow(flow) {
  const errs = [];
  if (!flow || typeof flow !== 'object') return ['flow must be an object'];
  if (!flow.name || !String(flow.name).trim()) errs.push('name is required');
  if (!Array.isArray(flow.nodes) || flow.nodes.length === 0) errs.push('at least one node is required');
  if (Array.isArray(flow.nodes)) {
    const ids = new Set();
    for (const n of flow.nodes) {
      if (!n || !n.id) { errs.push('every node needs an id'); continue; }
      if (ids.has(n.id)) errs.push(`duplicate node id ${n.id}`);
      ids.add(n.id);
    }
    for (const e of flow.edges || []) {
      if (!ids.has(e.from)) errs.push(`edge from unknown node ${e.from}`);
      if (!ids.has(e.to)) errs.push(`edge to unknown node ${e.to}`);
    }
    if (!flow.nodes.some((n) => n.type === 'trigger' || n.type === 'start')) {
      errs.push('flow needs a trigger node');
    }
  }
  if (flow.trigger && flow.trigger.type === 'cron') {
    const cronErr = validateCron(flow.trigger.cron);
    if (cronErr) errs.push(cronErr);
  }
  if (flow.trigger && flow.trigger.type === 'file_change' && !String(flow.trigger.path || '').trim()) {
    errs.push('file change trigger needs a device path');
  }
  if (Array.isArray(flow.nodes)) {
    for (const n of flow.nodes) {
      if (!n || (n.type !== 'loop' && n.type !== 'loop_end')) continue;
      if (n.type === 'loop_end' && !flow.nodes.some((x) => x && x.type === 'loop')) {
        errs.push('loop end needs a loop node');
      }
    }
  }
  return errs;
}
