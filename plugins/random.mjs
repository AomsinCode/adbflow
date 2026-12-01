// Example plugin: sets a variable to a random number.
// Copy this file as a starting point for your own actions.
export default {
  type: 'random',
  label: 'Random number',
  description: 'Sets a variable to a random integer between min and max',
  params: [
    { key: 'min', label: 'Min', type: 'number', default: 1 },
    { key: 'max', label: 'Max', type: 'number', default: 100 },
    { key: 'output', label: 'Output var', type: 'text', default: 'random' },
  ],
  async run({ vars, log, interp }, params) {
    const min = Math.ceil(Number(interp(params.min ?? 1)) || 0);
    const max = Math.floor(Number(interp(params.max ?? 100)) || 0);
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    const value = lo + Math.floor(Math.random() * (hi - lo + 1));
    const key = interp(params.output || 'random') || 'random';
    vars[key] = value;
    log('info', `random ${key} = ${value} (${lo}–${hi})`);
    return { ok: true, next: 'default' };
  },
};
