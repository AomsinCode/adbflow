# AdbFlow plugins

Drop a `.mjs` file in this folder and its action becomes a node in the builder
(palette → **Plugins**). Plugins are loaded when the server starts; press
**Reload plugins** in the builder palette after adding one.

A plugin runs inside the AdbFlow server process with full Node access, so only
install plugins you trust.

```js
// plugins/hello.mjs
export default {
  type: 'hello',                       // node type used in flow JSON
  label: 'Say hello',                  // builder palette label
  description: 'Logs a greeting',
  params: [{ key: 'name', label: 'Name', type: 'text', default: 'world' }],
  async run({ serial, vars, log, interp, flow, devices, emit }, params) {
    const name = interp(params.name || 'world');
    log('info', `hello ${name}${serial ? ' on ' + serial : ''}`);
    vars.greeting = `hello ${name}`;
    return { ok: true, next: 'default' }; // or { ok: false, error: '...' }
  },
};
```

`run()` receives:

| field | meaning |
| --- | --- |
| `serial` | device serial for this run (may be `null`) |
| `vars` | the run's variable bag — write results here |
| `log(level, message)` | append to the run history (`info`, `warn`, `error`) |
| `interp(value)` | resolve `{{variables}}` in a string |
| `flow` | the flow being executed |
| `devices` | all connected device serials |
| `emit(type, data)` | push an SSE event to the browser |

Return `{ ok, next, error }`, where `next` is `default`, `error`, `true`, `false`,
`body` or `after` — the same branch names the built-in nodes use.

You can also export an array of actions from one file. Everything else in the
app (REST + SSE, scheduler, history) treats plugin actions like built-in ones.
