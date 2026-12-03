import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { loadSettings, publicSettings, saveSettings } from './config/settings.js';
import * as adb from './lib/adb.js';
import * as store from './lib/store.js';
import { validateFlow, stopRun, stopFlowRuns, activeRunIds, pauseRun, resumeRun, isPaused } from './lib/flow-engine.js';
import * as scheduler from './lib/scheduler.js';
import * as triggers from './lib/triggers.js';
import { loadPlugins, listPlugins, pluginErrors } from './lib/plugins.js';
import { createMcpHandler } from './lib/mcp.js';

const ROOT = path.dirname(path.resolve(process.env.ADBFLOW_ENTRY || process.argv[1] || 'server.js'));
const PUBLIC_DIR = path.join(ROOT, 'public');
const GUIDE_DIR = path.join(ROOT, 'guide');
const PORT = Number(process.env.PORT) || 8790;
const HOST = process.env.HOST || '127.0.0.1';
const LAN_BOUND = HOST === '0.0.0.0' || HOST === '::';
let APP_VERSION = '2.1.0';
try { APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || APP_VERSION; } catch { /* keep the build-time default */ }

const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.webmanifest':'application/manifest+json; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon', '.md':'text/markdown; charset=utf-8' };

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload), 'Cache-Control': 'no-store' });
  res.end(payload);
}
async function readJson(req, max = 200 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) throw new Error('Request body too large.'); chunks.push(chunk); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Invalid JSON body.'); }
}
function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const filePath = path.join(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: 'Forbidden' });
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': data.length });
    res.end(data);
  });
}

// Network token. When ADBFLOW_TOKEN is set, every /api request except
// /api/health needs the same value in x-adbflow-token (or ?token= for tools).
// Static files stay public so the page can load and ask for the token.
// On a LAN bind the token is generated once and kept in .adbflow-token, so the
// phone QR link in /connect can log in without typing anything.
const TOKEN_FILE = path.join(ROOT, '.adbflow-token');
let ACCESS_TOKEN = String(process.env.ADBFLOW_TOKEN || '').trim();
if (!ACCESS_TOKEN && LAN_BOUND) {
  try { ACCESS_TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
  if (!ACCESS_TOKEN) {
    ACCESS_TOKEN = crypto.randomBytes(16).toString('hex');
    try { fs.writeFileSync(TOKEN_FILE, ACCESS_TOKEN + '\n', { encoding: 'utf8', mode: 0o600 }); } catch {}
  }
}
function tokenOk(req, url) {
  if (!ACCESS_TOKEN) return true;
  const header = String(req.headers['x-adbflow-token'] || '');
  const query = String(url.searchParams.get('token') || '');
  return header === ACCESS_TOKEN || query === ACCESS_TOKEN;
}
// MCP clients pass the token as a Bearer header, a custom header, or ?token=.
function mcpAuthed(req, url) {
  if (!ACCESS_TOKEN) return true;
  if (tokenOk(req, url)) return true;
  const auth = String(req.headers.authorization || '');
  return auth.toLowerCase().startsWith('bearer ') && auth.slice(7).trim() === ACCESS_TOKEN;
}

// ---- phone hand-off page (QR + auto-login link) ----
// Only served to this computer: the page contains the access token, and a
// phone must never be able to read it from http://<pc>:8790/connect.
function isLoopback(req) {
  const a = String(req.socket.remoteAddress || '');
  return a === '::1' || a.startsWith('127.') || a === '::ffff:127.0.0.1';
}
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ name, address: a.address });
    }
  }
  // prefer ordinary home/office ranges over VPN adapters
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return out.sort((x, y) => rank(x.address) - rank(y.address)).map((x) => x.address);
}
// HOST=0.0.0.0 does not guarantee a reachable bind: a Node --require preload or
// an OS firewall can still leave the socket on loopback. Trust server.address().
let LAN_LISTENING = false;
function connectPage() {
  const ips = LAN_LISTENING ? lanAddresses() : [];
  const base = `http://${ips[0] || '127.0.0.1'}:${PORT}`;
  const url = ACCESS_TOKEN ? `${base}/?token=${encodeURIComponent(ACCESS_TOKEN)}` : `${base}/`;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const alts = ips.slice(1).map((ip) => `<li><code>http://${esc(ip)}:${PORT}/</code> — same password, other adapter</li>`).join('');
  const bindNote = LAN_BOUND && !LAN_LISTENING
    ? `<p class="note"><code>HOST=0.0.0.0</code> was set, but Node only bound to 127.0.0.1 — something on this computer (a Node preload such as <code>NODE_OPTIONS</code>, or Windows Firewall) restricted the socket.</p>`
    : '';
  const blocked = `<div class="warn"><b>Phone access is off.</b> This AdbFlow is bound to 127.0.0.1, so only this computer can reach it.
      Close it and run <code>start-phone.bat</code> (Windows) or <code>./start-phone.sh</code> (macOS/Linux), then open this page again.</div>${bindNote}`;
  const body = LAN_LISTENING
    ? `<p class="lead">Scan this code with the phone camera. The phone opens AdbFlow on this computer, already unlocked.</p>
    <div id="qr" class="qr"></div>
    <p class="url"><a href="${esc(url)}">${esc(base)}</a></p>
    <ol class="steps">
      <li>Phone and computer on the <b>same Wi-Fi</b> (allow Node.js on private networks if Windows asks).</li>
      <li>Camera app → point at the code → tap the link. AdbFlow opens in the phone browser, logged in.</li>
      <li>Browser menu → <b>Add to Home screen</b> (iPhone Safari: Share → Add to Home Screen). It now opens like an app.</li>
    </ol>
    <details><summary>Link and token (if the camera will not scan)</summary>
      <p>Open <code>${esc(url)}</code></p>
      <p>Access token: <code id="tok">${esc(ACCESS_TOKEN || 'not required')}</code></p>
    </details>
    ${alts ? `<p class="note">Other network adapters:</p><ul class="alt">${alts}</ul>` : ''}
    <p class="note">The token is saved in <code>.adbflow-token</code> next to the app. Keep this page private — anyone with the link can control the phone.</p>`
    : blocked;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>AdbFlow — open on phone</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font: 16px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; background: #0f1216; color: #e8edf3; }
  main { max-width: 560px; margin: 0 auto; padding: 32px 20px 56px; text-align: center; }
  h1 { font-size: 26px; margin: 0 0 6px; }
  .lead { color: #aab6c4; margin: 0 0 22px; }
  .qr { display: inline-block; padding: 14px; background: #fff; border-radius: 14px; }
  .qr svg, .qr img { display: block; width: 260px; height: 260px; }
  .url { margin: 18px 0 6px; font-size: 20px; }
  a { color: #7cc4ff; }
  .steps { text-align: left; color: #c7d2df; padding-left: 22px; margin: 24px 0 18px; }
  .steps li { margin: 10px 0; }
  code { background: #1b222b; padding: 2px 6px; border-radius: 5px; word-break: break-all; }
  details { text-align: left; color: #9fadbd; margin: 18px 0; }
  .note { color: #8593a3; font-size: 13px; text-align: left; }
  .alt { text-align: left; color: #9fadbd; font-size: 13px; }
  .warn { text-align: left; border: 1px solid #7a5b1e; background: #241d0d; color: #f0d9a4; padding: 14px 16px; border-radius: 10px; }
  summary { cursor: pointer; }
</style></head>
<body><main>
  <h1>AdbFlow on your phone</h1>
  ${body}
</main>
<script src="/vendor/qrcode.js"></script>
<script>
  try {
    var qr = qrcode(0, 'M');
    qr.addData(${JSON.stringify(url)}, 'Byte');
    qr.make();
    document.getElementById('qr').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2 });
  } catch (e) {
    document.getElementById('qr').textContent = 'QR could not be drawn — use the link below.';
  }
</script>
</body></html>`;
}

await loadPlugins();

const logcatProcs = new Map();
const sseClients = new Set();

function broadcast(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const c of sseClients) { try { c.write(data); } catch {} }
}

scheduler.onRun((run) => broadcast({ type: 'run', run }));

// Shared context: lib/triggers.js keeps ctx.devices fresh, every run reads it.
const ctx = { devices: [], emit: (e) => broadcast(e) };

triggers.start(ctx);

// MCP server: an AI app adds http://127.0.0.1:8790/mcp as a remote MCP server and
// can then read guide/SKILL.md, browse templates and create validated flows.
const handleMcp = createMcpHandler({
  version: APP_VERSION,
  guideDir: GUIDE_DIR,
  store,
  validateFlow,
  scheduler,
  ctx,
  adb,
  loadTemplates,
  authorize: mcpAuthed,
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;
  if (pathname === '/mcp' || pathname === '/mcp/') {
    return handleMcp(req, res, url);
  }
  if (pathname.startsWith('/api/')) {
    try {
      if (pathname !== '/api/health' && !tokenOk(req, url)) {
        return sendJson(res, 401, { error: 'Access token required', authRequired: true });
      }
      // health
      if (pathname === '/api/health') {
        const v = await adb.adbVersion();
        return sendJson(res, 200, {
          ok: true, version: APP_VERSION, pid: process.pid, adb: v,
          settings: publicSettings(),
          devices: ctx.devices,
          flows: { total: store.loadFlows().length, activeRuns: activeRunIds().length, scheduled: scheduler.scheduledIds().length },
          plugins: { actions: listPlugins(), errors: pluginErrors() },
        });
      }
      if (pathname === '/api/settings') {
        if (req.method === 'GET') return sendJson(res, 200, publicSettings());
        if (req.method === 'POST') { const patch = await readJson(req); return sendJson(res, 200, saveSettings(patch)); }
        return sendJson(res, 405, { error: 'Method not allowed' });
      }
      if (pathname === '/api/devices') {
        const r = await adb.listDevices();
        ctx.devices = (r.devices || []).filter(d => d.state === 'device').map(d => d.serial);
        return sendJson(res, 200, r);
      }
      if (pathname === '/api/device/info') {
        const serial = url.searchParams.get('serial');
        if (!serial) return sendJson(res, 400, { error: 'serial required' });
        return sendJson(res, 200, await adb.deviceInfo(serial));
      }
      if (pathname === '/api/screenshot') {
        const serial = url.searchParams.get('serial');
        if (!serial) return sendJson(res, 400, { error: 'serial required' });
        const r = await adb.screenshot(serial);
        if (!r.ok) return sendJson(res, 500, { error: r.error });
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'Content-Length': r.data.length });
        return res.end(r.data);
      }
      // input
      if (pathname === '/api/input/tap' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.tap(b.serial, b.x, b.y)); }
      if (pathname === '/api/input/swipe' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.swipe(b.serial, b.x1, b.y1, b.x2, b.y2, b.duration)); }
      if (pathname === '/api/input/text' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.inputText(b.serial, b.text)); }
      if (pathname === '/api/input/key' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.keyevent(b.serial, b.keycode)); }
      if (pathname === '/api/shell' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.shellCommand(b.serial, b.command, b.timeout)); }
      if (pathname === '/api/apps') { const serial = url.searchParams.get('serial'); return sendJson(res, 200, await adb.listPackages(serial)); }
      if (pathname === '/api/apps/install' && req.method === 'POST') {
        const b = await readJson(req, 200 * 1024 * 1024);
        if (!b.serial || !b.data) return sendJson(res, 400, { error: 'serial and data required' });
        return sendJson(res, 200, await adb.installApk(b.serial, Buffer.from(b.data, 'base64')));
      }
      if (pathname === '/api/apps/uninstall' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.uninstallPkg(b.serial, b.pkg)); }
      if (pathname === '/api/files/list') { const serial = url.searchParams.get('serial'); const p = url.searchParams.get('path') || '/sdcard'; return sendJson(res, 200, await adb.listFiles(serial, p)); }
      if (pathname === '/api/files/push' && req.method === 'POST') {
        const b = await readJson(req, 200 * 1024 * 1024);
        return sendJson(res, 200, await adb.pushFile(b.serial, b.remotePath, Buffer.from(b.data, 'base64')));
      }
      if (pathname === '/api/files/pull') {
        const serial = url.searchParams.get('serial'); const p = url.searchParams.get('path');
        const r = await adb.pullFile(serial, p);
        if (!r.ok) return sendJson(res, 500, { error: r.error });
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${r.name}"`, 'Content-Length': r.data.length, 'Cache-Control': 'no-store' });
        return res.end(r.data);
      }
      if (pathname === '/api/wireless/pair' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.wirelessPair(b.host, b.port, b.code)); }
      if (pathname === '/api/wireless/mdns' && req.method === 'GET') return sendJson(res, 200, await adb.mdnsServices());
      if (pathname === '/api/wireless/connect' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.wirelessConnect(b.host, b.port)); }
      if (pathname === '/api/wireless/disconnect' && req.method === 'POST') { const b = await readJson(req); return sendJson(res, 200, await adb.wirelessDisconnect(b.serial)); }
      if (pathname === '/api/logcat') {
        const serial = url.searchParams.get('serial'); const filter = url.searchParams.get('filter') || '';
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        const send = (line) => { try { res.write(`data: ${JSON.stringify(line)}\n\n`); } catch {} };
        const proc = adb.spawnLogcat(serial, filter, send, (code) => { try { res.write(`event: end\ndata: ${JSON.stringify({ code })}\n\n`); } catch {} try { res.end(); } catch {} });
        const key = `${serial}-${Date.now()}`;
        logcatProcs.set(key, proc);
        req.on('close', () => { try { proc.kill(); } catch {} logcatProcs.delete(key); });
        return;
      }
      // SSE global events
      if (pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // ---- Flow actions (must be matched before /api/flows/:id) ----
      if (pathname === '/api/flows/run' && req.method === 'POST') {
        const b = await readJson(req);
        const flow = store.getFlow(b.flowId);
        if (!flow) return sendJson(res, 404, { error: 'flow not found' });
        // fire and forget: the run appears in history immediately and streams over SSE
        scheduler.execute(flow, { ...ctx, devices: ctx.devices, deviceSerial: b.deviceSerial || null })
          .catch((e) => broadcast({ type: 'error', message: e.message }));
        return sendJson(res, 202, { started: true, flowId: flow.id });
      }
      if (pathname === '/api/flows/toggle' && req.method === 'POST') {
        const b = await readJson(req);
        const f = store.getFlow(b.flowId);
        if (!f) return sendJson(res, 404, { error: 'not found' });
        f.enabled = !!b.enabled;
        f.updatedAt = new Date().toISOString();
        store.upsertFlow(f);
        if (f.enabled) scheduler.scheduleFlow(f, ctx); else scheduler.unscheduleFlow(f.id);
        return sendJson(res, 200, f);
      }
      if (pathname === '/api/flows/stop' && req.method === 'POST') {
        const b = await readJson(req);
        return sendJson(res, 200, { stopped: stopFlowRuns(b.flowId) });
      }
      if (pathname === '/api/flows/active' && req.method === 'GET') {
        return sendJson(res, 200, { runs: activeRunIds(), scheduled: scheduler.scheduledIds() });
      }
      // import one flow, or a list of flows, from a saved workflow JSON file
      if (pathname === '/api/flows/import' && req.method === 'POST') {
        const b = await readJson(req);
        const raw = b.flow || b.flows || b;
        const list = Array.isArray(raw) ? raw : [raw];
        if (!list.length || !list[0] || typeof list[0] !== 'object') {
          return sendJson(res, 400, { error: 'file has no flow definition' });
        }
        const imported = [];
        for (const item of list) {
          const flow = {
            ...item,
            id: 'flow_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            enabled: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          const errs = validateFlow(flow);
          if (errs.length) return sendJson(res, 400, { error: `${item.name || 'imported flow'}: ${errs.join('; ')}` });
          store.upsertFlow(flow);
          imported.push(flow);
        }
        return sendJson(res, 200, { imported: imported.length, flows: imported });
      }

      // ---- Flows CRUD ----
      if (pathname === '/api/flows') {
        if (req.method === 'GET') return sendJson(res, 200, store.loadFlows());
        if (req.method === 'POST') {
          const b = await readJson(req);
          const flow = { id: b.id || ('flow_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)), ...b, updatedAt: new Date().toISOString() };
          if (!flow.createdAt) flow.createdAt = flow.updatedAt;
          if (typeof flow.enabled !== 'boolean') flow.enabled = false;
          const errs = validateFlow(flow);
          if (errs.length) return sendJson(res, 400, { error: errs.join('; ') });
          store.upsertFlow(flow);
          scheduler.scheduleFlow(flow, ctx);
          return sendJson(res, 200, flow);
        }
        return sendJson(res, 405, { error: 'Method not allowed' });
      }
      const flowSeg = pathname.startsWith('/api/flows/') ? pathname.slice('/api/flows/'.length) : '';
      // download a flow as a workflow JSON file
      if (flowSeg.endsWith('/export') && req.method === 'GET') {
        const id = decodeURIComponent(flowSeg.slice(0, -'/export'.length));
        const f = store.getFlow(id);
        if (!f) return sendJson(res, 404, { error: 'not found' });
        const payload = JSON.stringify({ format: 'adbflow-flow', version: 2, flow: f }, null, 2);
        const slug = String(f.name || 'flow').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'flow';
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${slug}.adbflow.json"`,
          'Content-Length': Buffer.byteLength(payload),
          'Cache-Control': 'no-store',
        });
        return res.end(payload);
      }
      if (flowSeg && !flowSeg.includes('/')) {
        const id = decodeURIComponent(flowSeg);
        if (req.method === 'GET') {
          const f = store.getFlow(id);
          if (!f) return sendJson(res, 404, { error: 'not found' });
          return sendJson(res, 200, f);
        }
        if (req.method === 'PUT') {
          const b = await readJson(req);
          const existing = store.getFlow(id);
          if (!existing) return sendJson(res, 404, { error: 'not found' });
          const flow = { ...existing, ...b, id, updatedAt: new Date().toISOString() };
          const errs = validateFlow(flow);
          if (errs.length) return sendJson(res, 400, { error: errs.join('; ') });
          store.upsertFlow(flow);
          scheduler.scheduleFlow(flow, ctx);
          return sendJson(res, 200, flow);
        }
        if (req.method === 'DELETE') {
          stopFlowRuns(id);
          scheduler.unscheduleFlow(id);
          store.deleteFlow(id);
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 405, { error: 'Method not allowed' });
      }

      // ---- Runs ----
      if (pathname === '/api/runs') {
        if (req.method === 'GET') {
          const flowId = url.searchParams.get('flowId');
          const limit = Math.min(500, Number(url.searchParams.get('limit')) || 100);
          let runs = store.loadRuns();
          if (flowId) runs = runs.filter(r => r.flowId === flowId);
          return sendJson(res, 200, runs.slice(0, limit));
        }
        if (req.method === 'DELETE') { store.clearRuns(); return sendJson(res, 200, { ok: true }); }
        return sendJson(res, 405, { error: 'Method not allowed' });
      }
      const runSeg = pathname.startsWith("/api/runs/") ? pathname.slice("/api/runs/".length) : "";
      if (runSeg.endsWith("/stop") && req.method === "POST") {
        const id = decodeURIComponent(runSeg.slice(0, -"/stop".length));
        return sendJson(res, 200, { stopped: stopRun(id) });
      }
      if (runSeg.endsWith("/pause") && req.method === "POST") {
        const id = decodeURIComponent(runSeg.slice(0, -"/pause".length));
        return sendJson(res, 200, { paused: pauseRun(id), isPaused: isPaused(id) });
      }
      if (runSeg.endsWith("/resume") && req.method === "POST") {
        const id = decodeURIComponent(runSeg.slice(0, -"/resume".length));
        return sendJson(res, 200, { resumed: resumeRun(id), isPaused: isPaused(id) });
      }
      if (runSeg && !runSeg.includes("/")) {
        const r = store.getRun(decodeURIComponent(runSeg));
        if (!r) return sendJson(res, 404, { error: "not found" });
        return sendJson(res, 200, r);
      }

      // ---- Variables ----
      if (pathname === '/api/variables') {
        if (req.method === 'GET') return sendJson(res, 200, store.loadVars());
        if (req.method === 'POST') {
          const b = await readJson(req);
          if (b.delete) { store.deleteVar(b.key); } else { store.setVar(b.key, b.value); }
          return sendJson(res, 200, store.loadVars());
        }
        return sendJson(res, 405, { error: 'Method not allowed' });
      }

      // ---- Triggers (read-only overview of what can start a flow) ----
      if (pathname === '/api/triggers' && req.method === 'GET') {
        return sendJson(res, 200, {
          types: [
            { type: 'manual', fields: [] },
            { type: 'interval', fields: ['everyMs'] },
            { type: 'daily', fields: ['time'] },
            { type: 'cron', fields: ['cron'] },
            { type: 'device_connect', fields: ['device'] },
            { type: 'device_disconnect', fields: ['device'] },
            { type: 'battery_below', fields: ['threshold', 'device'] },
            { type: 'boot', fields: ['device'] },
            { type: 'screen_on', fields: ['device'] },
            { type: 'screen_off', fields: ['device'] },
            { type: 'app_foreground', fields: ['package', 'device'] },
            { type: 'notification', fields: ['package', 'contains', 'device'] },
            { type: 'sms', fields: ['address', 'device'] },
            { type: 'call', fields: ['address', 'device'] },
            { type: 'file_change', fields: ['path', 'device'] },
          ],
          active: store.loadFlows()
            .filter((f) => f.enabled)
            .map((f) => ({ flowId: f.id, name: f.name, trigger: f.trigger, deviceScope: f.deviceScope || 'selected' })),
        });
      }
      if (pathname === '/api/triggers') return sendJson(res, 405, { error: 'Method not allowed' });

      // ---- Plugins (custom actions from plugins/*.mjs) ----
      if (pathname === '/api/plugins' && req.method === 'GET') {
        return sendJson(res, 200, { actions: listPlugins(), errors: pluginErrors() });
      }
      if (pathname === '/api/plugins/reload' && req.method === 'POST') {
        const r = await loadPlugins();
        return sendJson(res, 200, r);
      }

      // ---- Templates (seed flows) ----
      if (pathname === '/api/templates' && req.method === 'GET') {
        return sendJson(res, 200, loadTemplates());
      }
      if (pathname === '/api/templates/apply' && req.method === 'POST') {
        const b = await readJson(req);
        const tpl = loadTemplates().find(t => t.id === b.id);
        if (!tpl) return sendJson(res, 404, { error: 'template not found' });
        const flow = {
          ...tpl.flow,
          id: 'flow_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          enabled: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        const errs = validateFlow(flow);
        if (errs.length) return sendJson(res, 400, { error: 'template invalid: ' + errs.join('; ') });
        store.upsertFlow(flow);
        scheduler.scheduleFlow(flow, ctx);
        return sendJson(res, 200, flow);
      }

      return sendJson(res, 404, { error: 'Unknown endpoint' });
    } catch (err) {
      return sendJson(res, 500, { error: err?.message || 'Server error' });
    }
  }
  // ---- guide/ (SKILL.md for AI assistants, plus any docs kept there) ----
  if (pathname === '/guide' || pathname === '/guide/') {
    res.writeHead(302, { Location: '/guide/SKILL.md', 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (pathname.startsWith('/guide/')) {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
    const rel = decodeURIComponent(pathname.slice('/guide/'.length));
    const filePath = path.join(GUIDE_DIR, rel);
    if (!filePath.startsWith(GUIDE_DIR + path.sep)) return sendJson(res, 403, { error: 'Forbidden' });
    return fs.readFile(filePath, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': data.length,
      });
      res.end(data);
    });
  }
  if (pathname === '/connect') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
    if (!isLoopback(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Open /connect on the computer that runs AdbFlow. Scan the QR code from that page with your phone.');
    }
    const html = connectPage();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(html) });
    return res.end(html);
  }
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  return serveStatic(req, res, pathname);
});

function loadTemplates() {
  try {
    const p = path.join(ROOT, 'templates', 'flows.json');
    const raw = fs.readFileSync(p, 'utf8');
    return JSON.parse(raw);
  } catch { return []; }
}

// seed scheduling on boot
setTimeout(() => {
  scheduler.scheduleAll(ctx);
}, 1000);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the other AdbFlow instance or start with PORT=8791 node server.js`);
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});

function openInBrowser(url) {
  try {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  } catch {}
}

server.listen(PORT, HOST, () => {
  const shown = LAN_BOUND ? 'localhost' : HOST;
  const bound = server.address();
  const onlyLoopback = !bound || bound.address === '127.0.0.1' || bound.address === '::1';
  LAN_LISTENING = LAN_BOUND && !onlyLoopback;
  console.log(`AdbFlow v${APP_VERSION} running at http://${shown}:${PORT} (listening on ${bound.address}:${bound.port})`);
  if (LAN_BOUND && onlyLoopback) {
    console.warn('WARNING: HOST=0.0.0.0 was requested but Node bound loopback only, so your phone cannot reach this server.');
    console.warn('Check NODE_OPTIONS preloads and Windows Firewall, or start it from a plain terminal with start-phone.bat.');
  }
  console.log(`data: ${path.join(ROOT, 'flows.json')} / runs.json / variables.json`);
  if (LAN_BOUND) {
    const ips = lanAddresses();
    console.log(`phone: open http://127.0.0.1:${PORT}/connect on this computer and scan the QR code`);
    if (ips.length) console.log(`phone URL: http://${ips[0]}:${PORT}/  (token auto-fills from the QR link)`);
    if (process.env.ADBFLOW_NO_OPEN !== '1') setTimeout(() => openInBrowser(`http://127.0.0.1:${PORT}/connect`), 500);
  }
  try { fs.writeFileSync(path.join(ROOT, 'server.pid'), String(process.pid)); } catch {}
  // Windows lets a 0.0.0.0 bind and a 127.0.0.1 bind share a port, and the more
  // specific one wins. An older AdbFlow left on loopback would then answer the
  // browser (and /connect) instead of this instance, so say so plainly.
  setTimeout(async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
      const other = await r.json();
      if (other && other.pid && other.pid !== process.pid) {
        console.warn(`WARNING: another AdbFlow (pid ${other.pid}, v${other.version || '?'}) is already answering 127.0.0.1:${PORT}.`);
        console.warn('Close that instance (or start with another PORT), or the browser and /connect will reach the old build.');
      }
    } catch { /* no other instance answering loopback */ }
  }, 800).unref?.();
});