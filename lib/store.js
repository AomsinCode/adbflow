import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from '../config/paths.js';

const FLOWS = path.join(APP_ROOT, 'flows.json');
const RUNS = path.join(APP_ROOT, 'runs.json');
const VARS = path.join(APP_ROOT, 'variables.json');

function read(file, fallback) {
  try { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); return raw; } catch { return fallback; }
}
function write(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export function loadFlows() { const d = read(FLOWS, []); return Array.isArray(d) ? d : (d.flows || []); }
export function saveFlows(flows) { write(FLOWS, flows); }
export function getFlow(id) { return loadFlows().find(f => f.id === id) || null; }
export function upsertFlow(flow) {
  const flows = loadFlows();
  const i = flows.findIndex(f => f.id === flow.id);
  if (i >= 0) flows[i] = flow; else flows.push(flow);
  saveFlows(flows);
  return flow;
}
export function deleteFlow(id) {
  saveFlows(loadFlows().filter(f => f.id !== id));
}

const MAX_RUNS = 300;
export function loadRuns() { const d = read(RUNS, []); return Array.isArray(d) ? d : []; }
export function appendRun(run) {
  const runs = loadRuns();
  runs.unshift(run);
  if (runs.length > MAX_RUNS) runs.length = MAX_RUNS;
  write(RUNS, runs);
}
export function updateRun(id, patch) {
  const runs = loadRuns();
  const i = runs.findIndex(r => r.id === id);
  if (i >= 0) { runs[i] = { ...runs[i], ...patch }; write(RUNS, runs); return runs[i]; }
  return null;
}
export function getRun(id) { return loadRuns().find(r => r.id === id) || null; }
export function clearRuns() { write(RUNS, []); }

export function loadVars() { const d = read(VARS, {}); return (d && typeof d === 'object') ? d : {}; }
export function saveVars(v) { write(VARS, v); }
export function setVar(key, value) { const v = loadVars(); v[key] = value; saveVars(v); return v; }
export function deleteVar(key) { const v = loadVars(); delete v[key]; saveVars(v); return v; }