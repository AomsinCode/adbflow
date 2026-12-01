import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './paths.js';

const FILE = path.join(APP_ROOT, 'settings.json');

export const DEFAULTS = {
  adbPath: '',
  pollMs: 700,
  savedDevices: [],
  aiEndpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  aiModel: 'gemini-2.0-flash',
  aiApiKey: '',
};

function readStored() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export function loadSettings() {
  const stored = readStored();
  const s = { ...DEFAULTS, ...stored };
  if (!Array.isArray(s.savedDevices)) s.savedDevices = [];
  s.pollMs = Math.min(5000, Math.max(200, Number(s.pollMs) || DEFAULTS.pollMs));
  return s;
}

export function publicSettings() {
  const s = loadSettings();
  return {
    adbPath: s.adbPath,
    pollMs: s.pollMs,
    savedDevices: s.savedDevices,
    aiEndpoint: s.aiEndpoint,
    aiModel: s.aiModel,
    // the key itself never leaves the server; the UI only needs to know one exists
    aiConfigured: !!s.aiApiKey,
  };
}

export function saveSettings(patch = {}) {
  const stored = readStored();
  const next = { ...stored };
  if (typeof patch.adbPath === 'string') next.adbPath = patch.adbPath.trim();
  if (patch.pollMs !== undefined) {
    const n = Number(patch.pollMs);
    if (Number.isFinite(n)) next.pollMs = Math.min(5000, Math.max(200, n));
  }
  if (Array.isArray(patch.savedDevices)) next.savedDevices = patch.savedDevices;
  if (typeof patch.aiEndpoint === 'string' && patch.aiEndpoint.trim()) next.aiEndpoint = patch.aiEndpoint.trim();
  if (typeof patch.aiModel === 'string' && patch.aiModel.trim()) next.aiModel = patch.aiModel.trim();
  // an empty string keeps the saved key so the UI can leave the field untouched
  if (typeof patch.aiApiKey === 'string' && patch.aiApiKey.trim()) next.aiApiKey = patch.aiApiKey.trim();
  if (patch.clearAiKey === true) next.aiApiKey = '';
  if (patch.addDevice && typeof patch.addDevice === 'object') {
    const list = Array.isArray(next.savedDevices) ? next.savedDevices : [];
    if (!list.some((d) => d.serial === patch.addDevice.serial)) list.push(patch.addDevice);
    next.savedDevices = list;
  }
  if (patch.removeDevice) {
    const list = Array.isArray(next.savedDevices) ? next.savedDevices : [];
    next.savedDevices = list.filter((d) => d.serial !== patch.removeDevice);
  }
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  return publicSettings();
}
