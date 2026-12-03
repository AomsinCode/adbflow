// MCP (Model Context Protocol) server for AdbFlow.
//
// Transport: Streamable HTTP, stateless, at POST /mcp. No dependencies — the
// JSON-RPC layer below is the whole protocol surface a client needs.
//
// Tools let an AI assistant read the flow-authoring skill, browse the template
// library and create validated flows on this AdbFlow instance. Flows are saved
// disabled unless the client explicitly asks for enabled:true.
import fs from 'node:fs';
import path from 'node:path';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 4 * 1024 * 1024;
const MAX_SKILL_BYTES = 1024 * 1024;

const INSTRUCTIONS = [
  'AdbFlow turns JSON graphs (trigger → conditions → actions) into Android automation run over ADB on the user\'s computer.',
  'Before writing a flow, call adbflow_get_skill and follow it exactly: it lists every node type, parameter, trigger, branch and limit.',
  'Use adbflow_list_templates + adbflow_get_template for working examples, then adbflow_validate_flow, then adbflow_create_flow.',
  'Created flows are saved disabled so the user can review them; the app validates every graph before saving.',
  'Never put API keys or passwords inside a flow; AdbFlow reads its AI key from Settings.',
].join(' ');

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });

function jsonText(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}
function errorText(message) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function asFlow(value) {
  let flow = value;
  if (typeof flow === 'string') flow = JSON.parse(flow);
  if (flow && typeof flow === 'object' && !Array.isArray(flow)) {
    if (flow.flow && typeof flow.flow === 'object' && !Array.isArray(flow.flow)) flow = flow.flow;
    else if (Array.isArray(flow.flows) && flow.flows.length) flow = flow.flows[0];
  }
  if (Array.isArray(flow) && flow.length) flow = flow[0];
  return flow;
}

function flowSummary(flow) {
  return {
    name: flow.name,
    trigger: flow.trigger || null,
    nodes: Array.isArray(flow.nodes) ? flow.nodes.length : 0,
    enabled: !!flow.enabled,
    description: flow.description || '',
  };
}

export function createMcpHandler({ version = '0.0.0', guideDir, store, validateFlow, scheduler, ctx, adb, loadTemplates, authorize }) {
  const serverInfo = { name: 'adbflow', title: 'AdbFlow', version };

  const sendJson = (res, status, body, headers = {}) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(payload);
  };
  const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });

  const tools = [
    {
      name: 'adbflow_get_skill',
      title: 'Read the AdbFlow flow-authoring skill',
      description: 'Return the complete AdbFlow flow format reference (SKILL.md): every node type, parameter, condition, loop, trigger, variable, limit and import rule. Call this before authoring a flow.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => {
        try {
          const file = path.join(guideDir, 'SKILL.md');
          const stat = fs.statSync(file);
          if (stat.size > MAX_SKILL_BYTES) return errorText('SKILL.md is unexpectedly large; read /guide/SKILL.md directly.');
          return { content: [{ type: 'text', text: fs.readFileSync(file, 'utf8') }] };
        } catch {
          return errorText('SKILL.md is missing from this AdbFlow installation (guide/SKILL.md).');
        }
      },
    },
    {
      name: 'adbflow_list_templates',
      title: 'Search the template library',
      description: 'List ready-made flows (276 by default in this build). Filter by words that match the name, description or category. Use adbflow_get_template to fetch a full flow to copy or adapt.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          query: str('Words to match in the template name, description or category.'),
          category: str('Only templates in this category (for example "Network & Connectivity").'),
          limit: { type: 'integer', description: 'Maximum templates to return (default 25, max 100).', minimum: 1, maximum: 100 },
        },
        additionalProperties: false,
      },
      run: async (args) => {
        const all = loadTemplates();
        const q = String(args.query || '').trim().toLowerCase();
        const cat = String(args.category || '').trim().toLowerCase();
        const limit = Math.min(100, Math.max(1, Number(args.limit) || 25));
        let list = all;
        if (cat) list = list.filter((t) => String(t.category || '').toLowerCase() === cat);
        if (q) {
          list = list.filter((t) => `${t.id} ${t.name} ${t.description || ''} ${t.category || ''}`.toLowerCase().includes(q));
        }
        return jsonText({
          total: list.length,
          returned: Math.min(list.length, limit),
          categories: [...new Set(all.map((t) => t.category))].sort(),
          templates: list.slice(0, limit).map((t) => ({ id: t.id, name: t.name, category: t.category, description: t.description })),
          hint: list.length > limit ? 'Narrow the query, raise limit, or call adbflow_get_template for a specific id.' : undefined,
        });
      },
    },
    {
      name: 'adbflow_get_template',
      title: 'Get a template flow',
      description: 'Return one template with its complete flow object. Adapt it and pass the flow to adbflow_create_flow, or call adbflow_create_flow with this flow unchanged.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: { id: str('Template id from adbflow_list_templates, e.g. tpl_battery_saver_at_20.') },
        required: ['id'],
        additionalProperties: false,
      },
      run: async (args) => {
        const tpl = loadTemplates().find((t) => t.id === args.id);
        if (!tpl) return errorText(`No template with id "${args.id}". Use adbflow_list_templates to find one.`);
        return jsonText({
          id: tpl.id,
          name: tpl.name,
          category: tpl.category,
          description: tpl.description,
          flow: tpl.flow,
          hint: 'Pass this object as "flow" to adbflow_create_flow (or edit it first).',
        });
      },
    },
    {
      name: 'adbflow_validate_flow',
      title: 'Validate a flow',
      description: 'Check a flow object against AdbFlow\'s validator without saving it. Returns ok plus the exact validation errors, so a flow can be repaired before it is created.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: { flow: { type: 'object', description: 'Complete AdbFlow flow object (name, trigger, nodes, edges, …).' } },
        required: ['flow'],
        additionalProperties: false,
      },
      run: async (args) => {
        let flow;
        try { flow = asFlow(args.flow); } catch (e) { return errorText('flow is not valid JSON: ' + e.message); }
        if (!flow || typeof flow !== 'object') return errorText('flow must be an object.');
        const errors = validateFlow(flow);
        return jsonText({ ok: errors.length === 0, errors, summary: flowSummary(flow) });
      },
    },
    {
      name: 'adbflow_create_flow',
      title: 'Create a flow',
      description: 'Save a validated flow in AdbFlow. The flow is created disabled unless enabled:true is passed. Returns the new flow id and a summary; the user sees it in the Flows tab immediately.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'object', description: 'Complete AdbFlow flow object. Read adbflow_get_skill first so every node and param is valid.' },
          name: str('Optional display name; overrides flow.name.'),
          enabled: { type: 'boolean', description: 'Save enabled and let its trigger schedule it. Default false (recommended).' },
        },
        required: ['flow'],
        additionalProperties: false,
      },
      run: async (args) => {
        let flow;
        try { flow = asFlow(args.flow); } catch (e) { return errorText('flow is not valid JSON: ' + e.message); }
        if (!flow || typeof flow !== 'object') return errorText('flow must be an object.');
        const name = String(args.name || flow.name || '').trim();
        if (!name) return errorText('flow.name is required.');
        const candidate = { ...flow, name };
        const errors = validateFlow(candidate);
        if (errors.length) return errorText('Flow is not valid, nothing was saved: ' + errors.join('; '));
        let id;
        do { id = 'flow_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6); } while (store.getFlow(id));
        const now = new Date().toISOString();
        const saved = {
          ...candidate,
          id,
          enabled: args.enabled === true,
          createdAt: candidate.createdAt || now,
          updatedAt: now,
        };
        store.upsertFlow(saved);
        try { scheduler.scheduleFlow(saved, ctx); } catch { /* the flow is saved; scheduling can be fixed from the UI */ }
        return jsonText({
          created: true,
          id: saved.id,
          name: saved.name,
          enabled: saved.enabled,
          trigger: saved.trigger || null,
          nodes: saved.nodes.length,
          message: saved.enabled
            ? 'Saved and enabled. Its trigger is scheduled now.'
            : 'Saved disabled. Open the Flows tab, review it, then enable it or run it once.',
        });
      },
    },
    {
      name: 'adbflow_list_flows',
      title: 'List saved flows',
      description: 'List the flows on this AdbFlow instance with their trigger and enabled state. Read-only.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => jsonText(store.loadFlows().map((f) => ({ id: f.id, ...flowSummary(f), updatedAt: f.updatedAt || null }))),
    },
    {
      name: 'adbflow_list_devices',
      title: 'List connected Android devices',
      description: 'List the Android devices adb currently sees, so a flow can target one (deviceScope / device serial). Read-only.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => {
        try {
          const result = await adb.listDevices();
          const devices = Array.isArray(result) ? result : (result.devices || []);
          return jsonText({
            devices,
            adb: { ok: result.ok !== false, error: result.error || null },
            note: devices.length
              ? 'Use deviceScope on the flow, or the target serial fields of its device nodes, to pick one device.'
              : 'No device connected. Flows that need a device will report "No device connected" when run.',
          });
        } catch (e) {
          return errorText('Could not list devices: ' + (e?.message || e));
        }
      },
    },
  ].map((t) => ({
    ...t,
    inputSchema: t.inputSchema,
    run: t.run,
  }));

  const publicTools = tools.map(({ run, ...t }) => t);

  async function dispatch(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return rpcError(msg && typeof msg === 'object' ? msg.id : undefined, -32600, 'Invalid Request');
    }
    const { id, method, params } = msg;
    const notification = id === undefined || id === null;

    if (method === 'initialize') {
      const requested = params && params.protocolVersion;
      const protocolVersion = PROTOCOLS.includes(requested) ? requested : PROTOCOLS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
          instructions: INSTRUCTIONS,
        },
      };
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: publicTools } };
    if (method === 'tools/call') {
      const name = params && params.name;
      const args = (params && params.arguments) || {};
      const tool = tools.find((t) => t.name === name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${name}`);
      if (!args || typeof args !== 'object' || Array.isArray(args)) return rpcError(id, -32602, 'arguments must be an object');
      try {
        return { jsonrpc: '2.0', id, result: await tool.run(args) };
      } catch (e) {
        return { jsonrpc: '2.0', id, result: errorText(`Tool ${name} failed: ${e?.message || e}`) };
      }
    }
    if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
    if (method === 'resources/templates/list') return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
    if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };
    if (method === 'logging/setLevel') return { jsonrpc: '2.0', id, result: {} };
    if (method.startsWith('notifications/')) return null;
    if (notification) return null;
    return rpcError(id, -32601, `Method not found: ${method}`);
  }

  function originAllowed(req) {
    const origin = String(req.headers.origin || '');
    if (!origin) return true;
    try {
      const parsed = new URL(origin);
      const host = String(req.headers.host || '').toLowerCase();
      return parsed.host.toLowerCase() === host;
    } catch {
      return false;
    }
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new Error('Request body too large.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  function respond(req, res, payload) {
    const accept = String(req.headers.accept || '');
    const wantsSse = accept.includes('text/event-stream') && !accept.includes('application/json');
    const messages = Array.isArray(payload) ? payload : [payload];
    if (wantsSse) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        'Connection': 'keep-alive',
      });
      for (const message of messages) res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
      return res.end();
    }
    sendJson(res, 200, payload);
  }

  return async function handleMcp(req, res, url) {
    if (!originAllowed(req)) {
      return sendJson(res, 403, rpcError(null, -32600, 'Cross-origin MCP requests are not allowed.'));
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Allow': 'POST, OPTIONS',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version, X-AdbFlow-Token',
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      res.writeHead(405, { 'Allow': 'POST, OPTIONS', 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('AdbFlow MCP is stateless: POST JSON-RPC messages to this URL.');
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Allow': 'POST, OPTIONS' });
      return res.end();
    }
    if (!authorize(req, url)) {
      return sendJson(res, 401, rpcError(null, -32001, 'Access token required. Add ?token=… to the MCP URL or send Authorization: Bearer …'));
    }
    const contentType = String(req.headers['content-type'] || '');
    if (contentType && !contentType.includes('application/json')) {
      return sendJson(res, 415, rpcError(null, -32600, 'Content-Type must be application/json.'));
    }
    const protocolHeader = String(req.headers['mcp-protocol-version'] || '');
    if (protocolHeader && !PROTOCOLS.includes(protocolHeader)) {
      return sendJson(res, 400, rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${protocolHeader}. Supported: ${PROTOCOLS.join(', ')}`));
    }

    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return sendJson(res, 413, rpcError(null, -32600, e.message));
    }
    if (!body.trim()) return sendJson(res, 400, rpcError(null, -32700, 'Parse error: empty body'));

    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return sendJson(res, 400, rpcError(null, -32700, 'Parse error: invalid JSON'));
    }

    const batch = Array.isArray(parsed);
    const messages = batch ? parsed : [parsed];
    if (batch && messages.length === 0) return sendJson(res, 400, rpcError(null, -32600, 'Invalid Request: empty batch'));

    const responses = [];
    for (const message of messages) {
      const response = await dispatch(message);
      if (response) responses.push(response);
    }
    if (!responses.length) {
      res.writeHead(202, { 'Content-Length': '0', 'Cache-Control': 'no-store' });
      return res.end();
    }
    return respond(req, res, batch ? responses : responses[0]);
  };
}
