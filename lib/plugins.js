// Plugin system: drop a .mjs file into plugins/ that default-exports one action
// (or an array of actions) and it becomes a flow node.
//
//   export default {
//     type: 'my_action',        // node type used in flow JSON
//     label: 'My action',       // shown in the builder palette
//     description: '...',
//     params: [{ key: 'text', label: 'Text', type: 'text' }],
//     async run({ serial, vars, log, interp, flow }, params) {
//       return { ok: true, next: 'default' };
//     },
//   };
//
// Plugins run inside the server process, so only install ones you trust.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_ROOT } from '../config/paths.js';

const registry = new Map();
const loadErrors = [];

export async function loadPlugins() {
  registry.clear();
  loadErrors.length = 0;
  const dir = path.join(APP_ROOT, 'plugins');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort();
  } catch {
    return { actions: [], errors: [] };
  }
  for (const file of files) {
    try {
      const url = pathToFileURL(path.join(dir, file)).href + '?v=' + Date.now();
      const mod = await import(url);
      const list = Array.isArray(mod.default) ? mod.default : [mod.default];
      for (const def of list) {
        if (!def || typeof def.type !== 'string' || typeof def.run !== 'function') {
          loadErrors.push(`${file}: plugin must export { type, run() }`);
          continue;
        }
        if (registry.has(def.type)) {
          loadErrors.push(`${file}: duplicate action type "${def.type}"`);
          continue;
        }
        registry.set(def.type, { ...def, file });
      }
    } catch (e) {
      loadErrors.push(`${file}: ${e.message}`);
    }
  }
  return { actions: listPlugins(), errors: loadErrors };
}

export function listPlugins() {
  return [...registry.values()].map((p) => ({
    type: p.type,
    label: p.label || p.type,
    description: p.description || '',
    params: Array.isArray(p.params) ? p.params : [],
    file: p.file,
  }));
}

export function pluginErrors() {
  return [...loadErrors];
}

export function getPlugin(type) {
  return registry.get(type) || null;
}

export async function runPlugin(type, ctx, params) {
  const plugin = registry.get(type);
  if (!plugin) return { ok: false, error: `plugin action "${type}" is not loaded`, next: 'error' };
  const res = await plugin.run(ctx, params || {});
  if (!res || typeof res !== 'object') return { ok: true, next: 'default' };
  return { ok: res.ok !== false, next: res.next || (res.ok === false ? 'error' : 'default'), error: res.error };
}
