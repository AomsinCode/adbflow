import { loadFlows } from './store.js';
import { runFlow } from './flow-engine.js';
import { cronMatches, validateCron } from './cron.js';

const timers = new Map(); // flowId -> interval timer
const lastDailyKey = new Map(); // flowId -> 'YYYY-MM-DD HH:MM'
const running = new Set(); // flowIds currently executing
const listeners = new Set();

export function onRun(cb) { listeners.add(cb); }
function emitRun(run) {
  for (const cb of listeners) { try { cb(run); } catch { /* listener must not break the run */ } }
}

export function scheduleFlow(flow, ctx) {
  unscheduleFlow(flow.id);
  if (!flow.enabled) return;
  const t = flow.trigger || { type: 'manual' };

  if (t.type === 'interval') {
    const ms = Math.max(5000, Number(t.everyMs) || 60000);
    const timer = setInterval(() => { execute(flow, { ...ctx, force: false }).catch(() => {}); }, ms);
    timers.set(flow.id, timer);
    return;
  }

  if (t.type === 'cron') {
    const expr = String(t.cron || '').trim();
    if (validateCron(expr)) return; // validateFlow reports the bad expression to the user
    const timer = setInterval(() => {
      const now = new Date();
      if (!cronMatches(expr, now)) return;
      const key = `${now.toDateString()} ${now.getHours()}:${now.getMinutes()}`;
      if (lastDailyKey.get(flow.id) === key) return;
      lastDailyKey.set(flow.id, key);
      execute(flow, { ...ctx, force: false }).catch(() => {});
    }, 20000);
    timers.set(flow.id, timer);
    return;
  }

  if (t.type === 'daily') {
    const timer = setInterval(() => {
      const now = new Date();
      const [h, m] = String(t.time || '00:00').split(':').map(Number);
      if (now.getHours() !== h || now.getMinutes() !== m) return;
      const key = `${now.toDateString()} ${h}:${m}`;
      if (lastDailyKey.get(flow.id) === key) return;
      lastDailyKey.set(flow.id, key);
      execute(flow, { ...ctx, force: false }).catch(() => {});
    }, 20000); // 20s tick keeps the minute catch reliable without hammering
    timers.set(flow.id, timer);
  }
  // device_connect / device_disconnect / battery_below are handled by lib/triggers.js
}

export function unscheduleFlow(id) {
  const t = timers.get(id);
  if (t) { clearInterval(t); timers.delete(id); }
  lastDailyKey.delete(id);
}

export function isRunning(flowId) { return running.has(flowId); }

/**
 * Run a flow for each target device. A flow with deviceScope 'all' fans out to
 * every connected device; otherwise it runs once for the selected serial. When
 * no device is available the flow still runs with deviceSerial = null so
 * device-free flows (HTTP, variables, PC toasts) work and device steps report
 * "No device connected" in the run history.
 */
export async function execute(flow, ctx = {}) {
  if (running.has(flow.id) && ctx.allowOverlap !== true) {
    return [];
  }
  const devices = Array.isArray(ctx.devices) ? ctx.devices : [];
  const scope = flow.deviceScope || 'selected';
  const targets = scope === 'all'
    ? (devices.length ? devices : [ctx.deviceSerial || null])
    : [ctx.deviceSerial || null];

  running.add(flow.id);
  const results = [];
  try {
    for (const serial of targets) {
      const run = await runFlow(flow, { deviceSerial: serial, devices, emit: ctx.emit });
      results.push(run);
      emitRun(run);
    }
  } finally {
    running.delete(flow.id);
  }
  return results;
}

export function scheduleAll(ctx) {
  for (const f of loadFlows()) scheduleFlow(f, ctx);
}

export function clearAll() {
  for (const id of [...timers.keys()]) unscheduleFlow(id);
}

export function scheduledIds() { return [...timers.keys()]; }
