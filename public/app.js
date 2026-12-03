const $ = (id) => document.getElementById(id);
let selectedSerial = null;
let deviceSize = { width: 0, height: 0 };
let pollTimer = null;
let logSource = null;
let eventsSource = null;

// ---- builder state ----
let builderNodes = [];
let builderEdges = [];
let selectedNodeId = null;
let selectedEdgeIdx = null;
let connectingFrom = null;
let dragNode = null;
let dragOffset = { x: 0, y: 0 };
let nodeCounter = 0;
let currentFlowId = null;
let currentFlowEnabled = false;
let runsReloadTimer = null;

// A QR link from /connect carries ?token=… — keep it, then hide it from the
// address bar so screenshots and history do not leak it.
let accessToken = (() => {
  let fromUrl = '';
  try { fromUrl = (new URLSearchParams(location.search).get('token') || '').trim(); } catch {}
  if (fromUrl) {
    try { localStorage.setItem('adbflowToken', fromUrl); sessionStorage.setItem('adbflowToken', fromUrl); } catch {}
    try {
      const u = new URL(location.href);
      u.searchParams.delete('token');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch {}
    return fromUrl;
  }
  try { return localStorage.getItem('adbflowToken') || sessionStorage.getItem('adbflowToken') || ''; } catch { return ''; }
})();
// ---- remembered UI state ----
// Android can discard a backgrounded tab or PWA, and a reload used to drop the
// active tab, the selected device and any unsaved builder work. Keep them in
// localStorage so the app opens where the user left it.
const UI_KEY = 'adbflowUi';
function uiState() {
  try { const v = JSON.parse(localStorage.getItem(UI_KEY) || '{}'); return (v && typeof v === 'object') ? v : {}; } catch { return {}; }
}
function saveUi(patch) {
  try { localStorage.setItem(UI_KEY, JSON.stringify({ ...uiState(), ...patch })); } catch { /* storage full or blocked */ }
}

function withToken(path) {
  if (!accessToken) return path;
  return path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(accessToken);
}

async function api(path, opts = {}, retried = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const signal = opts.signal || controller.signal;
  const headers = { ...(opts.headers || {}) };
  if (accessToken) headers['x-adbflow-token'] = accessToken;
  try {
    const res = await fetch(path, { ...opts, headers, signal });
    if (res.status === 401 && !retried) {
      const j = await res.json().catch(() => ({}));
      if (j.authRequired) {
        const entered = prompt('This AdbFlow server needs its access token:');
        if (entered) {
          accessToken = entered.trim();
          try { localStorage.setItem('adbflowToken', accessToken); sessionStorage.setItem('adbflowToken', accessToken); } catch {}
          return api(path, opts, true);
        }
      }
      throw new Error(j.error || 'Access token required');
    }
    if (!res.ok) { let msg = `HTTP ${res.status}`; try { const j = await res.json(); msg = j.error || msg; } catch {} throw new Error(msg); }
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) return res.json();
    return res;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('The server did not answer within 45 s. Check that adb is installed (Settings → ADB binary path) and that the phone\'s pairing screen is open.');
    throw e;
  } finally { clearTimeout(timer); }
}

function setMsg(el, text) { if (typeof el === 'string') el = $(el); if (el) el.textContent = text; }

let templatesLoaded = false;
const drawerMQ = window.matchMedia('(min-width: 900px)');
function setNav(open) { document.body.classList.toggle('nav-open', open); }
function switchTab(name) {
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.tabpane').forEach(x => x.classList.toggle('active', x.dataset.tab === name));
  if (name === 'templates' && !templatesLoaded) { templatesLoaded = true; loadTemplates(); }
  saveUi({ tab: name });
  // on phones the navigation is a drawer, so close it after picking an entry
  if (!drawerMQ.matches) setNav(false);
}

document.querySelectorAll('.tab').forEach(t => t.onclick = () => switchTab(t.dataset.tab));
$('btnMenu').onclick = () => setNav(!document.body.classList.contains('nav-open'));
$('navScrim').onclick = () => setNav(false);
drawerMQ.addEventListener('change', (e) => setNav(e.matches));
// resizing across the breakpoint (window resize or rotation) should leave the
// drawer in the state the new layout expects
window.addEventListener('resize', () => setNav(drawerMQ.matches));
if (!drawerMQ.matches) setNav(false);

async function refreshAdbStatus() {
  try {
    const h = await api('/api/health');
    const a = h.adb;
    $('adbStatus').textContent = a.available ? `adb ${a.version}` : (a.error || 'adb unavailable');
    $('pollMs').value = h.settings.pollMs;
  } catch (e) { $('adbStatus').textContent = 'server error: ' + e.message; }
}

// ---- devices ----
async function loadDevices() {
  try {
    const r = await api('/api/devices');
    const list = $('deviceList'); list.innerHTML = '';
    if (!r.ok) { list.innerHTML = `<div class="msg">${r.error || 'failed'}</div>`; return; }
    if (!r.devices.length) { list.innerHTML = '<div class="msg">No devices. Connect via USB or wireless.</div>'; return; }
    for (const d of r.devices) {
      const div = document.createElement('div');
      div.className = 'device-item' + (d.serial === selectedSerial ? ' active' : '');
      div.innerHTML = `<div><strong>${d.model || d.product || d.serial}</strong></div><div class="serial">${d.serial} — ${d.state}</div>`;
      div.onclick = () => selectDevice(d.serial);
      list.appendChild(div);
    }
  } catch (e) { $('deviceList').innerHTML = `<div class="msg">${e.message}</div>`; }
}
async function selectDevice(serial) {
  selectedSerial = serial;
  saveUi({ serial });
  $('currentDevice').textContent = serial;
  $('mirrorPlaceholder').style.display = 'none';
  await loadDevices();
  await loadDeviceInfo();
  startPolling();
}
async function loadDeviceInfo() {
  if (!selectedSerial) return;
  try {
    const info = await api('/api/device/info?serial=' + encodeURIComponent(selectedSerial));
    deviceSize = { width: info.width || 0, height: info.height || 0 };
    $('deviceInfo').textContent = JSON.stringify(info, null, 2);
  } catch (e) { $('deviceInfo').textContent = e.message; }
}
function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  const ms = Number($('pollMs').value) || 700;
  const tick = async () => {
    if (!selectedSerial) return;
    try {
      const res = await fetch('/api/screenshot?serial=' + encodeURIComponent(selectedSerial));
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const img = $('mirror');
      const old = img.src;
      img.src = url;
      if (old && old.startsWith('blob:')) URL.revokeObjectURL(old);
    } catch {}
  };
  tick();
  pollTimer = setInterval(tick, ms);
}

// mirror interactions
let dragStart = null;
const mirror = $('mirror');
mirror.addEventListener('mousedown', (e) => { dragStart = { x: e.clientX, y: e.clientY, t: Date.now() }; });
mirror.addEventListener('mouseup', async (e) => {
  if (!selectedSerial || !dragStart) return;
  const dist = Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y);
  if (dist < 8) {
    const c = imgToDeviceCoords(e);
    if (c) await api('/api/input/tap', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ serial: selectedSerial, x: c.x, y: c.y }) }).catch(()=>{});
  } else {
    const s = imgToDeviceCoords(dragStart); const en = imgToDeviceCoords(e);
    if (s && en) {
      const dur = Math.min(1000, Math.max(100, Date.now() - dragStart.t));
      await api('/api/input/swipe', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ serial: selectedSerial, x1:s.x, y1:s.y, x2:en.x, y2:en.y, duration: dur }) }).catch(()=>{});
    }
  }
  dragStart = null;
});
function imgToDeviceCoords(ev) {
  const img = $('mirror');
  const rect = img.getBoundingClientRect();
  if (!deviceSize.width || !deviceSize.height || !img.naturalWidth) return null;
  const scaleX = deviceSize.width / img.naturalWidth;
  const scaleY = deviceSize.height / img.naturalHeight;
  return { x: Math.round((ev.clientX - rect.left) * scaleX), y: Math.round((ev.clientY - rect.top) * scaleY) };
}
document.querySelectorAll('[data-key]').forEach(b => {
  b.onclick = async () => { if (!selectedSerial) return;
    await api('/api/input/key', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ serial: selectedSerial, keycode: b.dataset.key }) }).catch(()=>{}); };
});
$('btnType').onclick = async () => {
  if (!selectedSerial) return;
  const t = $('textInput').value; if (!t) return;
  await api('/api/input/text', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ serial: selectedSerial, text: t }) }).catch(e=>alert(e.message));
};
$('btnScreenshot').onclick = async () => {
  if (!selectedSerial) return;
  try {
    const res = await fetch('/api/screenshot?serial=' + encodeURIComponent(selectedSerial));
    const blob = await res.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `screenshot-${Date.now()}.png`; a.click();
  } catch (e) { alert(e.message); }
};

// ---- tabs actions ----
$('btnLoadApps').onclick = async () => {
  if (!selectedSerial) return;
  $('appsMsg').textContent = 'Loading…';
  try {
    const r = await api('/api/apps?serial=' + encodeURIComponent(selectedSerial));
    const ul = $('appsList'); ul.innerHTML = '';
    for (const p of r.packages) { const li = document.createElement('li'); li.textContent = p; ul.appendChild(li); }
    $('appsMsg').textContent = `${r.packages.length} apps`;
  } catch (e) { $('appsMsg').textContent = e.message; }
};
$('btnInstallApk').onclick = async () => {
  if (!selectedSerial) return;
  const f = $('apkFile').files[0]; if (!f) { $('appsMsg').textContent = 'Choose APK.'; return; }
  $('appsMsg').textContent = 'Installing…';
  const reader = new FileReader();
  reader.onload = async () => {
    const b64 = reader.result.split(',')[1];
    try { const r = await api('/api/apps/install', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ serial: selectedSerial, data: b64 }) });
      $('appsMsg').textContent = r.output || (r.ok ? 'Installed' : 'Failed'); } catch (e) { $('appsMsg').textContent = e.message; }
  };
  reader.readAsDataURL(f);
};
$('btnUninstall').onclick = async () => {
  if (!selectedSerial) return;
  const pkg = $('uninstallPkg').value.trim(); if (!pkg) return;
  $('appsMsg').textContent = 'Uninstalling…';
  try { const r = await api('/api/apps/uninstall', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ serial: selectedSerial, pkg }) });
    $('appsMsg').textContent = r.output || (r.ok ? 'Done' : 'Failed'); } catch (e) { $('appsMsg').textContent = e.message; }
};
$('btnListFiles').onclick = async () => {
  if (!selectedSerial) return;
  try {
    const r = await api('/api/files/list?serial=' + encodeURIComponent(selectedSerial) + '&path=' + encodeURIComponent($('remotePath').value));
    $('filesOut').textContent = r.output || r.error || '';
    $('filesMsg').textContent = r.ok ? 'OK' : 'Failed';
  } catch (e) { $('filesMsg').textContent = e.message; }
};
$('btnPush').onclick = async () => {
  if (!selectedSerial) return;
  const f = $('pushFile').files[0]; if (!f) { $('filesMsg').textContent = 'Choose file.'; return; }
  const remote = $('pushRemote').value.trim(); if (!remote) { $('filesMsg').textContent = 'Remote path required.'; return; }
  const reader = new FileReader();
  reader.onload = async () => {
    const b64 = reader.result.split(',')[1];
    try { const r = await api('/api/files/push', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ serial: selectedSerial, remotePath: remote, data: b64 }) });
      $('filesMsg').textContent = r.output || (r.ok ? 'Pushed' : 'Failed'); } catch (e) { $('filesMsg').textContent = e.message; }
  };
  reader.readAsDataURL(f);
};
$('btnPull').onclick = async () => {
  if (!selectedSerial) return;
  const p = $('pullRemote').value.trim(); if (!p) return;
  try {
    const res = await fetch('/api/files/pull?serial=' + encodeURIComponent(selectedSerial) + '&path=' + encodeURIComponent(p));
    if (!res.ok) throw new Error('Pull failed');
    const blob = await res.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = p.split('/').pop() || 'file'; a.click();
    $('filesMsg').textContent = 'Pulled';
  } catch (e) { $('filesMsg').textContent = e.message; }
};
$('btnStartLog').onclick = () => {
  if (!selectedSerial) return;
  if (logSource) logSource.close();
  const filter = $('logFilter').value.trim();
  const url = '/api/logcat?serial=' + encodeURIComponent(selectedSerial) + '&filter=' + encodeURIComponent(filter);
  const es = new EventSource(url); logSource = es;
  es.onmessage = (ev) => { try { const line = JSON.parse(ev.data); $('logcatOut').textContent += line + '\n'; } catch { $('logcatOut').textContent += ev.data + '\n'; } $('logcatOut').scrollTop = $('logcatOut').scrollHeight; };
  es.addEventListener('end', () => { $('logcatOut').textContent += '[ended]\n'; });
};
$('btnStopLog').onclick = () => { if (logSource) { logSource.close(); logSource = null; } };
$('btnClearLog').onclick = () => { $('logcatOut').textContent = ''; };
$('btnRunShell').onclick = async () => {
  if (!selectedSerial) return;
  const cmd = $('shellCmd').value.trim(); if (!cmd) return;
  $('shellOut').textContent = 'Running…';
  try {
    const r = await api('/api/shell', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ serial: selectedSerial, command: cmd }) });
    $('shellOut').textContent = `exit ${r.code}\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`;
  } catch (e) { $('shellOut').textContent = e.message; }
};

// ---- wireless pairing (QR or code, in a dialog) ----
const PAIR_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIR_SERVICE_PREFIX = 'adbflow-';
const QR_POLL_MS = 2000;
const QR_TIMEOUT_MS = 120000;
let qrSession = null;

function pairRandom(n) {
  let s = '';
  for (let i = 0; i < n; i++) s += PAIR_CHARS[Math.floor(Math.random() * PAIR_CHARS.length)];
  return s;
}

function stopQrSession() {
  if (qrSession && qrSession.timer) clearInterval(qrSession.timer);
  qrSession = null;
}

function setPairMode(mode) {
  document.querySelectorAll('.pair-tab').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  $('pairQrPane').classList.toggle('hidden', mode !== 'qr');
  $('pairCodePane').classList.toggle('hidden', mode !== 'code');
  if (mode === 'qr') { if (!qrSession) startQrSession(); } else { stopQrSession(); }
}

function renderQr(payload) {
  const box = $('pairQr');
  if (typeof qrcode !== 'function') { box.textContent = 'QR library missing — use the pairing code.'; return; }
  try {
    const qr = qrcode(0, 'M');
    qr.addData(payload, 'Byte');
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 3 });
  } catch (e) { box.textContent = 'Could not draw the QR code — use the pairing code.'; }
}

function startQrSession() {
  stopQrSession();
  const session = {
    service: PAIR_SERVICE_PREFIX + pairRandom(8),
    password: pairRandom(8),
    started: Date.now(), pairing: false, done: false, timer: null,
  };
  qrSession = session;
  renderQr(`WIFI:T:ADB;S:${session.service};P:${session.password};;`);
  setMsg('pairQrMsg', 'Waiting for the phone to scan the code…');
  session.timer = setInterval(() => pollPairing(session), QR_POLL_MS);
}

async function pollPairing(session) {
  if (!qrSession || qrSession !== session || session.done || session.pairing) return;
  if (Date.now() - session.started > QR_TIMEOUT_MS) {
    stopQrSession();
    setMsg('pairQrMsg', 'No phone scanned the code. Press “New code” and try again.');
    return;
  }
  let res;
  try { res = await api('/api/wireless/mdns'); } catch (e) { setMsg('pairQrMsg', e.message); return; }
  if (!res.ok) {
    if (res.error && /adb not found/i.test(res.error)) {
      stopQrSession();
      setMsg('pairQrMsg', res.error);
      checkAdbForPair();
      return;
    }
    setMsg('pairQrMsg', res.error || 'mDNS discovery is unavailable — use the pairing code instead.');
    return;
  }
  const pairing = res.services.filter(s => s.type.indexOf('_adb-tls-pairing') === 0);
  const match = pairing.find(s => s.name === session.service) || (pairing.length === 1 ? pairing[0] : null);
  if (!match) return;
  session.pairing = true;
  if (session.timer) clearInterval(session.timer);
  setMsg('pairQrMsg', `Found ${match.host}:${match.port} — pairing…`);
  await finishQrPairing(session, match);
}

async function finishQrPairing(session, svc) {
  try {
    const r = await api('/api/wireless/pair', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ host: svc.host, port: svc.port, code: session.password }) });
    if (!r.ok) {
      session.pairing = false;
      setMsg('pairQrMsg', 'Pairing failed: ' + (r.output || 'unknown error'));
      session.timer = setInterval(() => pollPairing(session), QR_POLL_MS);
      return;
    }
    session.done = true;
    setMsg('pairQrMsg', 'Paired. Looking for the debugging port…');
    await loadDevices();
    const port = await waitForConnectPort(svc.host, 10000);
    if (port) {
      try {
        await api('/api/wireless/connect', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ host: svc.host, port }) });
      } catch (e) { /* adb may already have auto-connected */ }
      await loadDevices();
      setMsg('pairQrMsg', `Paired and connected to ${svc.host}:${port}.`);
    } else {
      setMsg('pairQrMsg', 'Paired. Open Wireless debugging on the phone and use Connect with the port it shows.');
    }
    setMsg('wirelessMsg', `Paired ${svc.host}`);
  } catch (e) {
    session.pairing = false;
    setMsg('pairQrMsg', 'Pairing failed: ' + e.message);
    session.timer = setInterval(() => pollPairing(session), QR_POLL_MS);
  }
}

async function waitForConnectPort(host, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await api('/api/wireless/mdns');
      if (r.ok) {
        const c = r.services.find(s => s.type.indexOf('_adb-tls-connect') === 0 && s.host === host);
        if (c) return c.port;
      }
    } catch (e) { /* keep waiting */ }
    await new Promise(r => setTimeout(r, 1500));
  }
  return null;
}

async function checkAdbForPair() {
  const warn = $('pairAdbWarn');
  if (!warn) return;
  try {
    const h = await api('/api/health');
    if (h.adb && h.adb.available) {
      warn.classList.add('hidden');
      warn.innerHTML = '';
      return true;
    }
    warn.classList.remove('hidden');
    warn.innerHTML = `<strong>ADB not found.</strong> Pairing and every device step need Android Platform Tools.\n` +
      `<div class="msg">Install platform-tools, then set the binary path in ⚙ Settings (or add it to PATH) and reopen this dialog.</div>` +
      `<div class="row adb-warn-btn"><button id="pairOpenSettings">Open Settings</button><button id="pairRecheckAdb">Re-check</button></div>`;
    const os = $('pairOpenSettings'); if (os) os.onclick = () => { closePairModal(); $('btnSettings').click(); };
    const rc = $('pairRecheckAdb'); if (rc) rc.onclick = checkAdbForPair;
    return false;
  } catch (e) {
    warn.classList.remove('hidden');
    warn.innerHTML = `<strong>Server error:</strong> ${e.message}`;
    return false;
  }
}

function openPairModal() {
  $('pairModal').classList.remove('hidden');
  if (!drawerMQ.matches) setNav(false);
  checkAdbForPair();
  setPairMode('qr');
}

function closePairModal() {
  stopQrSession();
  $('pairModal').classList.add('hidden');
}

$('btnPair').onclick = openPairModal;
$('btnClosePair').onclick = closePairModal;
if ($('btnPairDone')) $('btnPairDone').onclick = closePairModal;
// three more ways out of the pairing dialog, so a phone with the keyboard open
// (or a card taller than the screen) can never trap the user in it
$('pairModal').addEventListener('click', (e) => { if (e.target === $('pairModal')) closePairModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('pairModal').classList.contains('hidden')) closePairModal();
});
$('btnQrRetry').onclick = startQrSession;
document.querySelectorAll('.pair-tab').forEach(b => { b.onclick = () => setPairMode(b.dataset.mode); });

$('btnPairSubmit').onclick = async () => {
  const ok = await checkAdbForPair();
  if (!ok) { setMsg('pairCodeMsg', 'ADB is not available — see the warning above.'); return; }
  const host = $('pairHost').value.trim(); const port = $('pairPort').value.trim(); const code = $('pairCode').value.trim();
  if (!host || !port || !code) { setMsg('pairCodeMsg', 'Host, port and code are all required.'); return; }
  setMsg('pairCodeMsg', 'Pairing… (this can take up to ~30 s)');
  try {
    const r = await api('/api/wireless/pair', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ host, port, code }) });
    setMsg('pairCodeMsg', r.output || (r.ok ? 'Paired.' : 'Pairing failed.'));
    if (r.ok) { setMsg('wirelessMsg', `Paired ${host}`); await loadDevices(); }
  } catch (e) { setMsg('pairCodeMsg', e.message); }
};

$('btnConnect').onclick = async () => {
  const ok = await checkAdbForPair();
  if (!ok) { setMsg('pairCodeMsg', 'ADB is not available — see the warning above.'); return; }
  const host = $('connHost').value.trim(); const port = $('connPort').value.trim();
  if (!host || !port) { setMsg('pairCodeMsg', 'Host and port are required.'); return; }
  setMsg('pairCodeMsg', 'Connecting…');
  try {
    const r = await api('/api/wireless/connect', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ host, port }) });
    setMsg('pairCodeMsg', r.output || (r.ok ? 'Connected.' : 'Connection failed.'));
    if (r.ok) { setMsg('wirelessMsg', `Connected ${host}`); await loadDevices(); }
  } catch (e) { setMsg('pairCodeMsg', e.message); }
};

// settings
$('btnSettings').onclick = async () => {
  const s = await api('/api/settings');
  $('setAdbPath').value = s.adbPath || '';
  $('setPollMs').value = s.pollMs;
  $('setAiEndpoint').value = s.aiEndpoint || '';
  $('setAiModel').value = s.aiModel || '';
  $('setAiKey').value = '';
  $('setAiClear').checked = false;
  $('aiKeyState').textContent = s.aiConfigured ? '(a key is saved)' : '(no key saved)';
  $('settingsModal').classList.remove('hidden');
};
$('btnCloseSettings').onclick = () => $('settingsModal').classList.add('hidden');
$('btnSaveSettings').onclick = async () => {
  try {
    await api('/api/settings', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({
    adbPath: $('setAdbPath').value,
    pollMs: Number($('setPollMs').value),
    aiEndpoint: $('setAiEndpoint').value,
    aiModel: $('setAiModel').value,
    aiApiKey: $('setAiKey').value,
    clearAiKey: $('setAiClear').checked,
  }) });
    $('settingsMsg').textContent = 'Saved';
    await refreshAdbStatus();
  } catch (e) { $('settingsMsg').textContent = e.message; }
};

$('btnRefreshDevices').onclick = loadDevices;
$('pollMs').addEventListener('change', () => { if (selectedSerial) startPolling(); });

// ---- Flows list ----
async function loadFlows() {
  try {
    const flows = await api('/api/flows');
    const container = $('flowsList'); container.innerHTML = '';
    if (!flows.length) { container.innerHTML = '<div class="msg">No flows yet. Create one or apply a template.</div>'; return; }
    for (const f of flows) {
      const card = document.createElement('div');
      card.className = 'flow-card';
      card.innerHTML = `
        <div class="avatar">${TRIGGER_ICONS[f.trigger?.type] || '⚙'}</div>
        <div class="body">
          <div class="name">${escapeHtml(f.name)}</div>
          <div class="meta">${f.trigger?.type || 'manual'} · ${f.deviceScope || 'selected'} · ${f.enabled ? 'enabled' : 'disabled'} · ${f.nodes?.length || 0} nodes</div>
          <div class="actions">
            <button data-act="edit" data-id="${f.id}">Edit</button>
            <button data-act="run" data-id="${f.id}">Run</button>
            <button data-act="export" data-id="${f.id}">Export</button>
            <button data-act="toggle" data-id="${f.id}">${f.enabled ? 'Disable' : 'Enable'}</button>
            <button data-act="delete" data-id="${f.id}" class="danger">Delete</button>
          </div>
        </div>`;
      container.appendChild(card);
    }
    container.querySelectorAll('button').forEach(b => {
      b.onclick = async () => {
        const id = b.dataset.id; const act = b.dataset.act;
        if (act === 'edit') { await loadFlowIntoBuilder(id); switchTab('builder'); }
        else if (act === 'export') { await exportFlowJson(id); }
        else if (act === 'run') {
          try {
            await api('/api/flows/run', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ flowId: id, deviceSerial: selectedSerial }) });
            switchTab('runs'); setTimeout(loadRuns, 250);
          } catch (e) { alert(e.message); }
        }
        else if (act === 'toggle') {
          const f = await api('/api/flows/' + id);
          await api('/api/flows/toggle', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ flowId: id, enabled: !f.enabled }) });
          loadFlows();
        }
        else if (act === 'delete') {
          if (!confirm('Delete flow?')) return;
          await api('/api/flows/' + id, { method:'DELETE' });
          loadFlows();
        }
      };
    });
  } catch (e) { $('flowsList').innerHTML = `<div class="msg">${e.message}</div>`; }
}
$('btnRefreshFlows').onclick = loadFlows;
$('btnNewFlow').onclick = () => { resetBuilder(true); switchTab('builder'); };
$('btnFabNew').onclick = () => { resetBuilder(true); switchTab('builder'); };

const TRIGGER_ICONS = { manual: '▶', interval: '⏱', daily: '☀', cron: '⏱', device_connect: '⇄', device_disconnect: '⇥', battery_below: '▮', boot: '⏻', screen_on: '☀', screen_off: '☾', app_foreground: '◉', notification: '🔔', sms: '✉', call: '☎', file_change: '△' };
const TYPE_LABELS = { shell: 'Shell', tap: 'Tap', swipe: 'Swipe', text: 'Text input', key: 'Key event', launch_app: 'Launch app', stop_app: 'Stop app', install_apk: 'Install app', uninstall_app: 'Uninstall app', screenshot: 'Screenshot', push_file: 'Push file', pull_file: 'Pull file', wifi_toggle: 'Wi-Fi toggle', airplane_toggle: 'Airplane toggle', volume: 'Volume', brightness: 'Brightness', notify: 'Notify', toast_pc: 'Toast', http_request: 'HTTP request', set_var: 'Set variable', delay: 'Delay', log: 'Log', reboot: 'Reboot', clear_cache: 'Clear cache', condition: 'Condition', loop: 'Loop', loop_end: 'Loop end', run_flow: 'Run flow', ai_prompt: 'AI prompt', end: 'End' };

// ---- flow JSON files (save / load workflows) ----
async function exportFlowJson(id) {
  try {
    const res = await fetch('/api/flows/' + encodeURIComponent(id) + '/export');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename="?([^";]+)"?/.exec(cd);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = m ? m[1] : 'flow.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast('Saved workflow JSON: ' + a.download);
  } catch (e) { showToast('Export failed: ' + e.message); }
}
$('btnExportFlow').onclick = () => {
  if (!currentFlowId) { $('builderConsole').textContent = 'Save the flow first, then export it.'; return; }
  exportFlowJson(currentFlowId);
};
$('importFlowFile').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    let payload;
    try { payload = JSON.parse(text); } catch { throw new Error('that file is not valid JSON'); }
    const r = await api('/api/flows/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    showToast(`Imported ${r.imported} flow${r.imported === 1 ? '' : 's'} from ${file.name}`);
    loadFlows();
  } catch (err) { showToast('Import failed: ' + err.message); }
  e.target.value = '';
});

// ---- Builder ----
function resetBuilder(seed = true) {
  builderNodes = []; builderEdges = []; selectedNodeId = null; selectedEdgeIdx = null;
  currentFlowId = null; currentFlowEnabled = false;
  $('builderName').value = '';
  $('builderConsole').textContent = '';
  if (seed) {
    const t = newNode('trigger', 120, 60, { triggerType: 'manual' });
    const e = newNode('end', 120, 260);
    builderNodes = [t, e];
    builderEdges = [{ from: t.id, to: e.id, branch: 'default' }];
  }
  $('builderShotOnError').checked = false;
  syncTriggerToolbar();
  renderBuilder();
}

// Toolbar <-> trigger node params
function triggerNode() { return builderNodes.find(n => n.type === 'trigger') || null; }
function syncTriggerToolbar() {
  const t = triggerNode();
  const p = (t && t.params) || {};
  $('builderTriggerType').value = p.triggerType || 'manual';
  $('builderTriggerEvery').value = p.everyMs != null ? p.everyMs : '';
  $('builderTriggerTime').value = p.time || '';
  $('builderTriggerCron').value = p.cron || '';
  $('builderTriggerThreshold').value = p.threshold != null ? p.threshold : '';
}
function applyTriggerToolbar() {
  const t = triggerNode();
  if (!t) return;
  t.params = t.params || {};
  t.params.triggerType = $('builderTriggerType').value;
  const every = Number($('builderTriggerEvery').value);
  if (Number.isFinite(every) && every > 0) t.params.everyMs = every; else delete t.params.everyMs;
  const time = $('builderTriggerTime').value.trim();
  if (time) t.params.time = time; else delete t.params.time;
  const cron = $('builderTriggerCron').value.trim();
  if (cron) t.params.cron = cron; else delete t.params.cron;
  const thr = Number($('builderTriggerThreshold').value);
  if (Number.isFinite(thr) && $('builderTriggerThreshold').value !== '') t.params.threshold = thr; else delete t.params.threshold;
}
['builderTriggerType','builderTriggerEvery','builderTriggerTime','builderTriggerCron','builderTriggerThreshold'].forEach(id => {
  $(id).addEventListener('change', () => { applyTriggerToolbar(); renderBuilder(); });
});
['builderName','builderScope','builderShotOnError'].forEach(id => {
  const el = $(id); if (!el) return;
  el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', saveDraft);
});
function newNode(type, x, y, params = {}) {
  nodeCounter++;
  const id = 'n' + nodeCounter;
  // trigger subtype handling
  if (type === 'trigger') {
    return { id, type: 'trigger', x, y, params: { triggerType: params.triggerType || 'manual', ...params } };
  }
  return { id, type, x, y, params };
}
function renderBuilder() {
  const canvas = $('canvas');
  // remove nodes
  canvas.querySelectorAll('.node').forEach(n => n.remove());
  // render nodes
  for (const n of builderNodes) {
    const el = document.createElement('div');
    el.className = 'node' + (n.id === selectedNodeId ? ' selected' : '');
    el.style.left = n.x + 'px';
    el.style.top = n.y + 'px';
    el.dataset.id = n.id;
    const title = n.type === 'trigger' ? `Trigger: ${n.params.triggerType}` : (TYPE_LABELS[n.type] || n.type);
    el.className = 'node type-' + n.type + (n.id === selectedNodeId ? ' selected' : '');
    el.innerHTML = `<div class="title">${title}</div><div class="sub">${n.id}</div><div class="handle" data-handle="${n.id}"></div><button class="del" data-del="${n.id}">×</button>`;
    el.onmousedown = (e) => {
      if (e.target.classList.contains('handle') || e.target.classList.contains('del')) return;
      if (connectingFrom && connectingFrom !== n.id) { e.preventDefault(); e.stopPropagation(); finishConnect(n.id); return; }
      selectNode(n.id);
      dragNode = n;
      dragOffset = { x: e.clientX - n.x, y: e.clientY - n.y };
      e.preventDefault();
    };
    canvas.appendChild(el);
  }
  // delete buttons
  canvas.querySelectorAll('.del').forEach(b => {
    b.onclick = (e) => { e.stopPropagation(); deleteNode(b.dataset.del); };
  });
  // handles
  canvas.querySelectorAll('.handle').forEach(h => {
    h.onclick = (e) => { e.stopPropagation(); startConnect(h.dataset.handle); };
  });
  renderEdges();
  // node click for connect target
  canvas.querySelectorAll('.node').forEach(el => {
    el.onclick = (e) => {
      if (connectingFrom && el.dataset.id !== connectingFrom) {
        finishConnect(el.dataset.id);
        e.stopPropagation();
      }
    };
  });
  saveDraft();
}

// Persist the builder canvas (and the flow it belongs to) so a reload — or a
// phone dropping the tab while it was in the background — does not lose work.
function saveDraft() {
  saveUi({
    draft: {
      flowId: currentFlowId || null,
      enabled: !!currentFlowEnabled,
      name: $('builderName').value,
      scope: $('builderScope').value,
      shot: $('builderShotOnError').checked,
      nodes: builderNodes.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, params: n.params || {} })),
      edges: builderEdges.map(e => ({ from: e.from, to: e.to, branch: e.branch || 'default' })),
      savedAt: new Date().toISOString(),
    },
  });
}
function restoreDraft(d) {
  if (!d || !Array.isArray(d.nodes) || !d.nodes.length) return false;
  builderNodes = d.nodes.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, params: n.params || {} }));
  builderEdges = Array.isArray(d.edges) ? d.edges.map(e => ({ from: e.from, to: e.to, branch: e.branch || 'default' })) : [];
  currentFlowId = d.flowId || null;
  currentFlowEnabled = !!d.enabled;
  $('builderName').value = d.name || '';
  $('builderScope').value = d.scope || 'selected';
  $('builderShotOnError').checked = !!d.shot;
  const maxN = builderNodes.map(n => parseInt(String(n.id).replace(/\D/g, '')) || 0);
  nodeCounter = Math.max(nodeCounter, ...maxN, 0);
  syncTriggerToolbar();
  renderBuilder();
  return true;
}

function renderEdges() {
  const svg = $('edges');
  svg.innerHTML = '';
  const canvas = $('canvas');
  builderEdges.forEach((edge, idx) => {
    const from = builderNodes.find(n => n.id === edge.from);
    const to = builderNodes.find(n => n.id === edge.to);
    if (!from || !to) return;
    const x1 = from.x + 120, y1 = from.y + 16;
    const x2 = to.x, y2 = to.y + 16;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const mx = (x1 + x2) / 2;
    path.setAttribute('d', `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`);
    path.setAttribute('stroke', idx === selectedEdgeIdx ? '#4f8cff' : '#555');
    path.setAttribute('stroke-width', idx === selectedEdgeIdx ? '3' : '2');
    path.setAttribute('fill', 'none');
    path.style.cursor = 'pointer';
    path.style.pointerEvents = 'stroke';
    path.onclick = (e) => { e.stopPropagation(); selectEdge(idx); };
    svg.appendChild(path);
    // wide invisible hit area so thin edges are easy to click
    const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    hit.setAttribute('d', path.getAttribute('d'));
    hit.setAttribute('stroke', 'transparent');
    hit.setAttribute('stroke-width', '14');
    hit.setAttribute('fill', 'none');
    hit.setAttribute('pointer-events', 'stroke');
    hit.style.cursor = 'pointer';
    hit.onclick = (e) => { e.stopPropagation(); selectEdge(idx); };
    svg.appendChild(hit);
    // label
    if (edge.branch && edge.branch !== 'default') {
      const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      text.setAttribute('x', mx); text.setAttribute('y', (y1 + y2) / 2);
      text.setAttribute('fill', '#9aa3b2'); text.setAttribute('font-size', '11');
      text.textContent = edge.branch;
      svg.appendChild(text);
    }
  });
}

function selectNode(id) {
  selectedNodeId = id; selectedEdgeIdx = null;
  renderBuilder();
  renderInspector();
}
function selectEdge(idx) {
  selectedEdgeIdx = idx; selectedNodeId = null;
  renderBuilder();
  renderInspector();
}
function deleteNode(id) {
  builderNodes = builderNodes.filter(n => n.id !== id);
  builderEdges = builderEdges.filter(e => e.from !== id && e.to !== id);
  if (selectedNodeId === id) selectedNodeId = null;
  renderBuilder();
  renderInspector();
}
function startConnect(fromId) {
  connectingFrom = fromId;
  $('builderConsole').textContent = 'Click a target node to connect… (Esc to cancel)';
}
function finishConnect(toId) {
  if (!connectingFrom || connectingFrom === toId) { connectingFrom = null; return; }
  const src = builderNodes.find(n => n.id === connectingFrom);
  // condition and loop nodes have two named outputs; fill the free one first
  const branches = src && src.type === 'condition' ? ['true', 'false']
    : src && src.type === 'loop' ? ['body', 'after']
    : ['default'];
  const used = new Set(builderEdges.filter(e => e.from === connectingFrom).map(e => e.branch || 'default'));
  const branch = branches.find(b => !used.has(b)) || branches[0];
  // one main output per node: a new connection replaces the old default edge
  // (otherwise the seeded trigger → end edge would keep short-circuiting the flow)
  if (branches.length === 1) {
    builderEdges = builderEdges.filter(e => !(e.from === connectingFrom && (e.branch || 'default') === 'default'));
  } else {
    // reconnect an already-used branch instead of stacking duplicate edges
    builderEdges = builderEdges.filter(e => !(e.from === connectingFrom && (e.branch || 'default') === branch));
  }
  if (!builderEdges.some(e => e.from === connectingFrom && e.to === toId && (e.branch || 'default') === branch)) {
    builderEdges.push({ from: connectingFrom, to: toId, branch });
  }
  connectingFrom = null;
  $('builderConsole').textContent = '';
  renderBuilder();
}
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { connectingFrom = null; $('builderConsole').textContent = ''; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedNodeId) {
    // avoid deleting while typing in inputs
    if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) return;
    deleteNode(selectedNodeId);
  }
});

// canvas drag
const canvas = $('canvas');
canvas.addEventListener('dragover', (e) => e.preventDefault());
canvas.addEventListener('drop', (e) => {
  e.preventDefault();
  let payload;
  try { payload = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return; }
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left + canvas.scrollLeft;
  const y = e.clientY - rect.top + canvas.scrollTop;
  if (payload.kind === 'node') {
    const type = payload.nodeType;
    const params = {};
    if (type === 'trigger') params.triggerType = payload.triggerSubtype || 'manual';
    const n = newNode(type, Math.max(0, x - 60), Math.max(0, y - 20), params);
    builderNodes.push(n);
    renderBuilder();
    selectNode(n.id);
  }
});
// dragging nodes
canvas.addEventListener('mousemove', (e) => {
  if (!dragNode) return;
  const rect = canvas.getBoundingClientRect();
  dragNode.x = e.clientX - rect.left + canvas.scrollLeft - dragOffset.x;
  dragNode.y = e.clientY - rect.top + canvas.scrollTop - dragOffset.y;
  dragNode.x = Math.max(0, dragNode.x); dragNode.y = Math.max(0, dragNode.y);
  const el = canvas.querySelector(`.node[data-id="${dragNode.id}"]`);
  if (el) { el.style.left = dragNode.x + 'px'; el.style.top = dragNode.y + 'px'; }
  renderEdges();
});
canvas.addEventListener('mouseup', () => { if (dragNode) { dragNode = null; saveDraft(); } });

// palette: drag a node onto the canvas, or click a palette item to add one
function freeSpot() {
  const stepX = 175, stepY = 95;
  for (let row = 0; row < 12; row++) {
    for (let col = 0; col < 5; col++) {
      const x = 30 + col * stepX, y = 40 + row * stepY;
      const taken = builderNodes.some(n => Math.abs(n.x - x) < 150 && Math.abs(n.y - y) < 80);
      if (!taken) return { x, y };
    }
  }
  return { x: 30, y: 40 + builderNodes.length * 95 };
}
function addPaletteNode(item) {
  const isTrigger = item.dataset.type === 'trigger';
  const type = isTrigger ? 'trigger' : item.dataset.node;
  const params = {};
  if (isTrigger) params.triggerType = item.dataset.subtype || 'manual';
  const spot = freeSpot();
  const n = newNode(type, spot.x, spot.y, params);
  builderNodes.push(n);
  renderBuilder();
  selectNode(n.id);
}
function wirePaletteItem(item) {
  item.addEventListener('dragstart', (e) => {
    const payload = item.dataset.type === 'trigger'
      ? { kind: 'node', nodeType: 'trigger', triggerSubtype: item.dataset.subtype }
      : { kind: 'node', nodeType: item.dataset.node };
    e.dataTransfer.setData('text/plain', JSON.stringify(payload));
  });
  item.addEventListener('click', () => addPaletteNode(item));
}
document.querySelectorAll('.palette-item').forEach(wirePaletteItem);

async function loadPluginPalette(reload = false) {
  const host = $('pluginPalette');
  if (!host) return;
  host.innerHTML = '<div class="msg">Loading…</div>';
  try {
    const r = reload
      ? await api('/api/plugins/reload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      : await api('/api/plugins');
    const list = r.actions || [];
    host.innerHTML = '';
    if (!list.length) { host.innerHTML = '<div class="msg">No plugin actions. Add a .mjs file to plugins/ and reload.</div>'; }
    for (const p of list) {
      const el = document.createElement('div');
      el.className = 'palette-item';
      el.draggable = true;
      el.dataset.node = p.type;
      el.textContent = p.label;
      el.title = p.description || p.file;
      wirePaletteItem(el);
      host.appendChild(el);
    }
    if (r.errors && r.errors.length) showToast('Plugin errors: ' + r.errors.join('; '));
  } catch (e) {
    host.innerHTML = `<div class="msg">${escapeHtml(e.message)}</div>`;
  }
}
if ($('btnReloadPlugins')) $('btnReloadPlugins').onclick = () => loadPluginPalette(true);

function renderInspector() {
  const body = $('inspectorBody');
  if (selectedNodeId) {
    const n = builderNodes.find(x => x.id === selectedNodeId);
    if (!n) { body.innerHTML = 'Select a node.'; return; }
    body.innerHTML = '';
    const title = document.createElement('div');
    title.innerHTML = `<strong>${n.type}</strong> (${n.id})`;
    body.appendChild(title);
    // params editor based on type
    const params = n.params || {};
    const fields = paramFields(n.type);
    for (const f of fields) {
      const label = document.createElement('label');
      label.textContent = f.label;
      let input;
      if (f.type === 'textarea') input = document.createElement('textarea');
      else if (f.type === 'select') { input = document.createElement('select'); for (const o of f.options) { const opt = document.createElement('option'); opt.value = o; opt.textContent = o; input.appendChild(opt); } }
      else input = document.createElement('input');
      if (f.type !== 'select') input.type = f.type || 'text';
      input.value = params[f.key] != null ? params[f.key] : (f.default != null ? f.default : '');
      const commit = () => {
        if (!n.params) n.params = {};
        let v = input.value;
        if (f.type === 'number') v = Number(v);
        if (f.type === 'checkbox') v = input.checked;
        n.params[f.key] = v;
        if (n.type === 'trigger') syncTriggerToolbar();
      };
      // commit as the user types: clicking another node re-renders the inspector
      // and would otherwise drop a value that never fired 'change'
      input.addEventListener('input', commit);
      input.addEventListener('change', commit);
      if (f.type === 'checkbox') { input.type = 'checkbox'; input.checked = !!params[f.key]; }
      label.appendChild(input);
      body.appendChild(label);
    }
    // condition and loop nodes: pick the branch for each outgoing edge
    if (n.type === 'condition' || n.type === 'loop') {
      const heading = document.createElement('div');
      heading.innerHTML = '<strong>Branches</strong>';
      heading.style.marginTop = '10px';
      body.appendChild(heading);
      const outs = builderEdges.map((e, i) => ({ e, i })).filter(x => x.e.from === n.id);
      if (!outs.length) {
        const hint = document.createElement('div');
        hint.className = 'msg';
        hint.textContent = 'Connect this node to both targets first, then assign true/false here.';
        body.appendChild(hint);
      }
      for (const { e, i } of outs) {
        const label = document.createElement('label');
        const target = builderNodes.find(x => x.id === e.to);
        label.textContent = 'To ' + e.to + (target ? ' (' + target.type + ')' : '');
        const sel = document.createElement('select');
        sel.dataset.edgeIndex = String(i);
        const branches = n.type === 'loop' ? ['body', 'after', 'error', 'default'] : ['true', 'false', 'default', 'error'];
        for (const b of branches) {
          const o = document.createElement('option');
          o.value = b; o.textContent = b; sel.appendChild(o);
        }
        sel.value = e.branch || 'default';
        sel.onchange = () => { e.branch = sel.value; renderEdges(); };
        label.appendChild(sel);
        body.appendChild(label);
      }
    }
    // generic JSON params editor
    const adv = document.createElement('label');
    adv.textContent = 'Advanced params (JSON)';
    const ta = document.createElement('textarea');
    ta.value = JSON.stringify(params, null, 2);
    ta.addEventListener('change', () => {
      try { n.params = JSON.parse(ta.value); renderInspector(); } catch (e) { alert('Invalid JSON'); }
    });
    adv.appendChild(ta);
    body.appendChild(adv);
    const delBtn = document.createElement('button');
    delBtn.textContent = 'Delete node';
    delBtn.onclick = () => deleteNode(n.id);
    body.appendChild(delBtn);
  } else if (selectedEdgeIdx != null) {
    const edge = builderEdges[selectedEdgeIdx];
    body.innerHTML = '';
    const title = document.createElement('div'); title.innerHTML = `<strong>Edge</strong> ${edge.from} → ${edge.to}`; body.appendChild(title);
    const label = document.createElement('label'); label.textContent = 'Branch';
    const sel = document.createElement('select');
    for (const b of ['default','true','false','error']) { const o = document.createElement('option'); o.value = b; o.textContent = b; sel.appendChild(o); }
    sel.value = edge.branch || 'default';
    sel.onchange = () => { edge.branch = sel.value; renderEdges(); };
    label.appendChild(sel); body.appendChild(label);
    const delBtn = document.createElement('button'); delBtn.textContent = 'Delete edge';
    delBtn.onclick = () => { builderEdges.splice(selectedEdgeIdx, 1); selectedEdgeIdx = null; renderBuilder(); renderInspector(); };
    body.appendChild(delBtn);
  } else {
    body.innerHTML = 'Select a node or edge.';
  }
}

function paramFields(type) {
  switch (type) {
    case 'trigger': return [
      { key: 'triggerType', label: 'Trigger type', type: 'select', options: ['manual','interval','daily','cron','device_connect','device_disconnect','battery_below','boot','screen_on','screen_off','app_foreground','notification','sms','call','file_change'] },
      { key: 'cron', label: 'Cron (for cron trigger)', type: 'text', default: '' },
      { key: 'everyMs', label: 'Every (ms) for interval', type: 'number', default: 60000 },
      { key: 'time', label: 'Time HH:MM for daily', type: 'text', default: '09:00' },
      { key: 'threshold', label: 'Battery threshold %', type: 'number', default: 20 },
      { key: 'package', label: 'Package filter (foreground/notification)', type: 'text', default: '' },
      { key: 'contains', label: 'Notification text filter', type: 'text', default: '' },
      { key: 'address', label: 'SMS/call number filter', type: 'text', default: '' },
      { key: 'path', label: 'File path (for file changed)', type: 'text', default: '' },
      { key: 'device', label: 'Device serial (blank = any)', type: 'text', default: '' },
    ];
    case 'loop': return [
      { key: 'mode', label: 'Mode (count/items)', type: 'text', default: 'count' },
      { key: 'count', label: 'Repeat count', type: 'number', default: 3 },
      { key: 'items', label: 'Items (JSON array or comma list)', type: 'textarea', default: '' },
      { key: 'itemVar', label: 'Item variable', type: 'text', default: 'item' },
      { key: 'max', label: 'Max iterations cap', type: 'number', default: 100 },
    ];
    case 'loop_end': return [];
    case 'run_flow': return [
      { key: 'flowId', label: 'Flow id or name', type: 'text' },
      { key: 'device', label: 'Device', type: 'text', default: 'selected' },
      { key: 'output', label: 'Output var', type: 'text', default: 'subflowResult' },
    ];
    case 'ai_prompt': return [
      { key: 'prompt', label: 'Prompt', type: 'textarea' },
      { key: 'system', label: 'System instruction', type: 'textarea' },
      { key: 'output', label: 'Output var', type: 'text', default: 'aiResult' },
      { key: 'temperature', label: 'Temperature', type: 'number', default: 0.4 },
      { key: 'timeout', label: 'Timeout ms', type: 'number', default: 60000 },
    ];
    case 'shell': return [{ key: 'command', label: 'Command', type: 'textarea' }, { key: 'device', label: 'Device (selected/all/serial)', type: 'text', default: 'selected' }, { key: 'timeout', label: 'Timeout ms', type: 'number', default: 20000 }, { key: 'output', label: 'Output var', type: 'text', default: 'shellResult' }];
    case 'tap': return [{ key: 'x', label: 'X', type: 'text' }, { key: 'y', label: 'Y', type: 'text' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'swipe': return [{ key: 'x1', label: 'X1', type: 'text' }, { key: 'y1', label: 'Y1', type: 'text' }, { key: 'x2', label: 'X2', type: 'text' }, { key: 'y2', label: 'Y2', type: 'text' }, { key: 'duration', label: 'Duration ms', type: 'number', default: 300 }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'text': return [{ key: 'text', label: 'Text', type: 'text' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'key': return [{ key: 'keycode', label: 'Keycode', type: 'text', default: 'KEYCODE_BACK' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'launch_app': return [{ key: 'package', label: 'Package', type: 'text' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'stop_app': return [{ key: 'package', label: 'Package', type: 'text' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'install_apk': return [{ key: 'apkPath', label: 'APK path on this PC', type: 'text' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }, { key: 'output', label: 'Output var', type: 'text', default: 'installResult' }];
    case 'uninstall_app': return [{ key: 'package', label: 'Package', type: 'text' }, { key: 'keepData', label: 'Keep data (true/false)', type: 'text', default: 'false' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'screenshot': return [{ key: 'dir', label: 'Output dir', type: 'text', default: 'C:/adbflow-shots' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }, { key: 'output', label: 'Output var', type: 'text', default: 'screenshotPath' }];
    case 'push_file': return [{ key: 'localPath', label: 'Local path', type: 'text' }, { key: 'remotePath', label: 'Remote path', type: 'text' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'pull_file': return [{ key: 'remotePath', label: 'Remote path', type: 'text' }, { key: 'localPath', label: 'Local path', type: 'text' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }, { key: 'output', label: 'Output var', type: 'text', default: 'pulledPath' }];
    case 'wifi_toggle': return [{ key: 'on', label: 'On (true/false)', type: 'text', default: 'true' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'airplane_toggle': return [{ key: 'on', label: 'On (true/false)', type: 'text', default: 'true' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'volume': return [{ key: 'level', label: 'Level', type: 'text', default: '10' }, { key: 'stream', label: 'Stream (ring/music/alarm)', type: 'text', default: 'music' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'brightness': return [{ key: 'level', label: 'Level (0-255)', type: 'text', default: '128' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'notify': return [{ key: 'title', label: 'Title', type: 'text' }, { key: 'text', label: 'Text', type: 'text' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'toast_pc': return [{ key: 'message', label: 'Message', type: 'text' }];
    case 'http_request': return [{ key: 'url', label: 'URL', type: 'text' }, { key: 'method', label: 'Method', type: 'text', default: 'GET' }, { key: 'headers', label: 'Headers JSON', type: 'textarea' }, { key: 'body', label: 'Body', type: 'textarea' }, { key: 'timeout', label: 'Timeout ms', type: 'number', default: 15000 }, { key: 'output', label: 'Output var', type: 'text', default: 'httpResult' }];
    case 'set_var': return [{ key: 'key', label: 'Key', type: 'text' }, { key: 'value', label: 'Value', type: 'text' }, { key: 'valueType', label: 'Type (string/number/boolean/json)', type: 'text', default: 'string' }, { key: 'global', label: 'Global (true/false)', type: 'text', default: 'false' }];
    case 'delay': return [{ key: 'ms', label: 'Milliseconds', type: 'number', default: 1000 }];
    case 'log': return [{ key: 'message', label: 'Message', type: 'text' }];
    case 'reboot': return [{ key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'clear_cache': return [{ key: 'package', label: 'Package (or all)', type: 'text', default: 'all' }, { key: 'device', label: 'Device', type: 'text', default: 'selected' }];
    case 'condition': return [
      { key: 'kind', label: 'Kind (compare/switch/device_state/time_window/location)', type: 'text', default: 'compare' },
      { key: 'cases', label: 'Switch cases (value=branch, comma list)', type: 'text', default: '' },
      { key: 'ssid', label: 'Wi-Fi SSID (location kind)', type: 'text', default: '' },
      { key: 'left', label: 'Left', type: 'text' },
      { key: 'op', label: 'Op (== != > >= < <= contains regex)', type: 'text', default: '==' },
      { key: 'right', label: 'Right', type: 'text' },
      { key: 'field', label: 'Device field (battery/network/screen_on)', type: 'text', default: 'battery' },
      { key: 'threshold', label: 'Threshold', type: 'text', default: '20' },
      { key: 'start', label: 'Window start HH:MM', type: 'text', default: '00:00' },
      { key: 'end', label: 'Window end HH:MM', type: 'text', default: '23:59' },
      { key: 'days', label: 'Days (0=Sun..6=Sat, blank=any)', type: 'text', default: '' },
    ];
    default: return [];
  }
}

// builder trigger type sync
function syncTriggerParams() {
  // no-op; handled via node params
}

$('btnSaveFlow').onclick = async () => {
  applyTriggerToolbar();
  const name = $('builderName').value.trim() || 'Untitled flow';
  const trigNode = triggerNode();
  const trigger = trigNode ? {
    type: trigNode.params.triggerType || 'manual',
    everyMs: Number(trigNode.params.everyMs) || undefined,
    time: trigNode.params.time,
    cron: trigNode.params.cron,
    threshold: trigNode.params.threshold,
    package: trigNode.params.package || undefined,
    contains: trigNode.params.contains || undefined,
    address: trigNode.params.address || undefined,
    path: trigNode.params.path || undefined,
    device: trigNode.params.device || undefined,
  } : { type: 'manual' };
  // clean undefined
  Object.keys(trigger).forEach(k => trigger[k] === undefined && delete trigger[k]);
  const flow = {
    id: currentFlowId || undefined,
    name,
    description: '',
    enabled: currentFlowEnabled,
    deviceScope: $('builderScope').value,
    trigger,
    variables: {},
    retry: { attempts: 1, delayMs: 2000 },
    screenshotOnError: $('builderShotOnError').checked,
    nodes: builderNodes.map(n => ({ id: n.id, type: n.type, params: n.params || {} })),
    edges: builderEdges.map(e => ({ from: e.from, to: e.to, branch: e.branch || 'default' })),
  };
  try {
    const saved = currentFlowId
      ? await api('/api/flows/' + currentFlowId, { method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify(flow) })
      : await api('/api/flows', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(flow) });
    currentFlowId = saved.id;
    currentFlowEnabled = !!saved.enabled;
    $('builderConsole').textContent = 'Saved: ' + saved.name + (saved.enabled ? ' (enabled)' : ' (disabled)');
    loadFlows();
  } catch (e) { $('builderConsole').textContent = 'Save failed: ' + e.message; }
};

$('btnRunFlow').onclick = async () => {
  if (!currentFlowId) { $('builderConsole').textContent = 'Save the flow first.'; return; }
  try {
    await api('/api/flows/run', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ flowId: currentFlowId, deviceSerial: selectedSerial }) });
    $('builderConsole').textContent = 'Started on ' + (selectedSerial || 'no device') + ' — see Runs for progress.';
    switchTab('runs'); loadRuns();
  } catch (e) { $('builderConsole').textContent = 'Run failed: ' + e.message; }
};

$('btnStopFlow').onclick = async () => {
  if (!currentFlowId) return;
  try {
    const r = await api('/api/flows/stop', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ flowId: currentFlowId }) });
    $('builderConsole').textContent = r.stopped ? `Stopped ${r.stopped} run(s).` : 'No active run for this flow.';
    loadRuns();
  } catch (e) { $('builderConsole').textContent = e.message; }
};

$('btnClearCanvas').onclick = () => { if (confirm('Start a new empty flow? Unsaved changes are lost.')) resetBuilder(true); };

async function loadFlowIntoBuilder(id) {
  try {
    const f = await api('/api/flows/' + id);
    resetBuilder(false);
    currentFlowId = f.id;
    currentFlowEnabled = !!f.enabled;
    $('builderName').value = f.name || '';
    $('builderScope').value = f.deviceScope || 'selected';
    $('builderShotOnError').checked = f.screenshotOnError === true;
    // trigger node params
    builderNodes = (f.nodes || []).map(n => ({ id: n.id, type: n.type, x: 80, y: 80, params: n.params || {} }));
    // layout: simple vertical
    builderNodes.forEach((n, i) => { n.x = 100 + (i % 4) * 160; n.y = 60 + Math.floor(i / 4) * 90; });
    builderEdges = (f.edges || []).map(e => ({ from: e.from, to: e.to, branch: e.branch || 'default' }));
    // sync nodeCounter
    const maxN = builderNodes.map(n => parseInt(n.id.replace(/\D/g,'')) || 0);
    nodeCounter = Math.max(nodeCounter, ...maxN, 0);
    syncTriggerToolbar();
    renderBuilder();
  } catch (e) { alert(e.message); }
}

// ---- Runs ----
async function loadRuns() {
  try {
    const runs = await api('/api/runs');
    const container = $('runsList'); container.innerHTML = '';
    if (!runs.length) { container.innerHTML = '<div class="msg">No runs yet.</div>'; return; }
    for (const r of runs) {
      const card = document.createElement('div');
      card.className = 'run-card';
      const steps = (r.steps || []).map(s => `[${s.level}] ${s.message}`).join('\n');
      const dur = r.durationMs != null ? `${r.durationMs}ms` : '';
      card.innerHTML = `
        <div><strong>${escapeHtml(r.flowName || r.flowId)}</strong> <span class="status ${r.status}">${r.status}</span>
          <button data-pause="${r.id}" ${r.status === 'running' ? '' : 'hidden'}>Pause</button>
          <button data-resume="${r.id}" ${r.status === 'running' ? '' : 'hidden'}>Resume</button>
          <button data-stop="${r.id}" ${r.status === 'running' ? '' : 'hidden'}>Stop</button></div>
        <div class="meta">${escapeHtml(r.deviceSerial || 'no device')} · ${r.startedAt} → ${r.finishedAt || 'running'} ${dur}</div>
        <pre style="max-height:140px">${escapeHtml(steps)}</pre>`;
      container.appendChild(card);
    }
    const control = async (id, action) => {
      try { await api('/api/runs/' + encodeURIComponent(id) + '/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); setTimeout(loadRuns, 300); }
      catch (e) { alert(e.message); }
    };
    container.querySelectorAll('button[data-stop]').forEach(b => { b.onclick = () => control(b.dataset.stop, 'stop'); });
    container.querySelectorAll('button[data-pause]').forEach(b => { b.onclick = () => control(b.dataset.pause, 'pause'); });
    container.querySelectorAll('button[data-resume]').forEach(b => { b.onclick = () => control(b.dataset.resume, 'resume'); });
  } catch (e) { $('runsList').innerHTML = `<div class="msg">${e.message}</div>`; }
}
function scheduleRunsReload() {
  if (runsReloadTimer) return;
  runsReloadTimer = setTimeout(() => { runsReloadTimer = null; loadRuns(); }, 400);
}
$('btnRefreshRuns').onclick = loadRuns;
$('btnClearRuns').onclick = async () => { if (!confirm('Clear all runs?')) return; await api('/api/runs', { method:'DELETE' }); loadRuns(); };

// ---- Variables ----
async function loadVars() {
  try {
    const v = await api('/api/variables');
    $('varsOut').textContent = JSON.stringify(v, null, 2);
  } catch (e) { $('varsOut').textContent = e.message; }
}
$('btnSetVar').onclick = async () => {
  const key = $('varKey').value.trim(); if (!key) return;
  await api('/api/variables', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ key, value: $('varValue').value }) });
  loadVars();
};
$('btnRefreshVars').onclick = loadVars;

// ---- Templates ----
let allTemplates = [];

function renderTemplates() {
  const container = $('templatesList');
  const q = ($('tplSearch').value || '').trim().toLowerCase();
  const cat = $('tplCategory').value || '';
  const list = allTemplates.filter(t => {
    if (cat && t.category !== cat) return false;
    if (!q) return true;
    return (t.name + ' ' + t.description + ' ' + t.category).toLowerCase().includes(q);
  });
  $('tplCount').textContent = `${list.length} of ${allTemplates.length} templates`;
  container.innerHTML = '';
  if (!list.length) { container.innerHTML = '<div class="msg">No template matches that search.</div>'; return; }
  const sorted = [...list].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  let group = null;
  for (const t of sorted) {
    if (!q && t.category !== group) {
      group = t.category;
      const h = document.createElement('div');
      h.className = 'tpl-group';
      h.textContent = group;
      container.appendChild(h);
    }
    const card = document.createElement('div');
    card.className = 'template-card';
    card.innerHTML = `<div class="name">${escapeHtml(t.name)}</div><div class="meta">${escapeHtml(t.category)} · ${escapeHtml(t.description)}</div><div class="row" style="margin-top:6px"><button data-id="${t.id}">Apply</button></div>`;
    container.appendChild(card);
  }
}

async function loadTemplates() {
  try {
    allTemplates = await api('/api/templates');
    const cats = [...new Set(allTemplates.map(t => t.category))].sort();
    const sel = $('tplCategory');
    const keep = sel.value;
    sel.innerHTML = '<option value="">All categories</option>' + cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    sel.value = cats.includes(keep) ? keep : '';
    renderTemplates();
  } catch (e) { $('templatesList').innerHTML = `<div class="msg">${e.message}</div>`; }
}

$('btnLoadTemplates').onclick = loadTemplates;
$('tplSearch').addEventListener('input', renderTemplates);
$('tplCategory').addEventListener('change', renderTemplates);
$('templatesList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-id]');
  if (!b) return;
  try {
    const flow = await api('/api/templates/apply', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id: b.dataset.id }) });
    alert('Applied: ' + flow.name);
    loadFlows();
  } catch (err) { alert(err.message); }
});

// ---- events SSE ----
function startEvents() {
  if (eventsSource) eventsSource.close();
  eventsSource = new EventSource(withToken('/api/events'));
  eventsSource.onmessage = (ev) => {
    try {
      const d = JSON.parse(ev.data);
      if (d.type === 'run' || d.type === 'step' || d.type === 'done') scheduleRunsReload();
      if (d.type === 'step' && d.step) {
        $('builderConsole').textContent += `\n[${d.step.level}] ${d.step.message}`;
        $('builderConsole').scrollTop = $('builderConsole').scrollHeight;
      }
      if (d.type === 'done') $('builderConsole').textContent += `\n— run ${d.status}`;
      if (d.type === 'toast') showToast(d.message);
      if (d.type === 'error') showToast('Flow error: ' + d.message);
    } catch {}
  };
}

function showToast(message) {
  let host = $('toastHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toastHost';
    host.className = 'toast-host';
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

function escapeHtml(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

// ---- install (no app store, no Termux, no APK) ----
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  const btn = $('btnInstall');
  if (btn) btn.classList.remove('hidden');
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  const btn = $('btnInstall');
  if (btn) btn.classList.add('hidden');
  showToast('AdbFlow installed — open it from your apps.');
});
async function promptInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice.catch(() => null);
    if (choice && choice.outcome === 'accepted') showToast('Installing AdbFlow…');
    deferredInstallPrompt = null;
    $('btnInstall').classList.add('hidden');
    return;
  }
  showToast('Use the browser menu → “Install app” / “Add to Home screen”. The phone needs the PC\'s http:// address.');
}
if ($('btnInstall')) $('btnInstall').onclick = promptInstall;
if ($('btnInstallHint')) $('btnInstallHint').onclick = promptInstall;

// ---- phone hand-off: QR page with an auto-login link ----
// /connect refuses non-loopback callers, so hide the button on the phone itself.
const onThisComputer = ['127.0.0.1', 'localhost', '::1'].includes(location.hostname);
if ($('btnPhone')) {
  if (onThisComputer) $('btnPhone').onclick = () => window.open('/connect', '_blank');
  else $('btnPhone').classList.add('hidden');
}

// Offline shell for the installed window. Service workers are allowed on
// localhost and HTTPS only, so a LAN http:// view still works, just without
// the install prompt (the browser's Add to Home screen shortcut still does).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// ---- AI skill (guide/SKILL.md) ----
// The file is long, so it is fetched on demand and copied as plain text.
async function fetchSkillMd() {
  const res = await fetch('/guide/SKILL.md', { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return await res.text();
}
// Clipboard with a fallback for phone/LAN pages: they are not a secure
// context, so navigator.clipboard does not exist there. iOS also needs a
// focused, selected field; keep it on-screen (transparent) so the selection is
// real, and 16px+ so Safari does not zoom the page.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.width = '1px';
  ta.style.height = '1px';
  ta.style.padding = '0';
  ta.style.border = '0';
  ta.style.opacity = '0';
  ta.style.fontSize = '16px';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try { ta.setSelectionRange(0, text.length); } catch { /* not fatal */ }
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { copied = false; }
  ta.remove();
  return copied;
}
if ($('btnCopySkill')) $('btnCopySkill').onclick = async () => {
  const btn = $('btnCopySkill');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Copying…';
  try {
    const text = await fetchSkillMd();
    const copied = await copyText(text);
    showToast(copied
      ? `SKILL.md copied (${text.length.toLocaleString()} characters)`
      : 'Copy blocked by the browser — use Download SKILL.md instead');
  } catch (e) {
    showToast('Could not load SKILL.md: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
};

// ---- MCP server URL (for AI apps) ----
if ($('mcpUrl')) {
  const mcp = new URL('/mcp', location.origin);
  const token = new URLSearchParams(location.search).get('token');
  if (token) mcp.searchParams.set('token', token);
  const mcpUrl = mcp.href;
  $('mcpUrl').textContent = mcpUrl;
  if ($('btnCopyMcp')) $('btnCopyMcp').onclick = async () => {
    const btn = $('btnCopyMcp');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Copying…';
    const copied = await copyText(mcpUrl);
    btn.disabled = false;
    btn.textContent = label;
    showToast(copied ? 'MCP URL copied' : 'Copy blocked — select the URL above');
  };
}

// ---- init ----
const bootUi = uiState();
if (bootUi.draft) restoreDraft(bootUi.draft);
if (bootUi.tab) switchTab(bootUi.tab);
if (bootUi.serial) selectedSerial = bootUi.serial;
refreshAdbStatus();
loadDevices();
loadFlows();
loadVars();
loadPluginPalette();
startEvents();
setInterval(loadDevices, 5000);
setInterval(loadRuns, 8000);