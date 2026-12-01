// Minimal 5-field cron support: minute hour day-of-month month day-of-week
// Supports *, numbers, ranges (a-b), lists (a,b,c) and steps (*/n, a-b/n).
// Day-of-week accepts 0-6 with 0 = Sunday (7 is also Sunday).

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'weekday', min: 0, max: 6 },
];

function parseValue(text, min, max) {
  if (text === '7' && max === 6) return 0; // alias for Sunday
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function parseField(field, min, max) {
  const values = new Set();
  for (const part of String(field).split(',')) {
    if (!part) return null;
    const [rangeText, stepText] = part.split('/');
    let step = 1;
    if (stepText !== undefined) {
      step = Number(stepText);
      if (!Number.isInteger(step) || step < 1) return null;
    }
    let start;
    let end;
    if (rangeText === '*') {
      start = min;
      end = max;
    } else if (rangeText.includes('-')) {
      const [a, b] = rangeText.split('-');
      start = parseValue(a, min, max);
      end = parseValue(b, min, max);
    } else {
      const v = parseValue(rangeText, min, max);
      if (v === null) return null;
      start = v;
      end = stepText === undefined ? v : max;
    }
    if (start === null || end === null || start > end) return null;
    for (let v = start; v <= end; v += step) values.add(v);
  }
  return values.size ? values : null;
}

export function parseCron(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets = [];
  for (let i = 0; i < FIELDS.length; i++) {
    const set = parseField(parts[i], FIELDS[i].min, FIELDS[i].max);
    if (!set) return null;
    sets.push(set);
  }
  return { minute: sets[0], hour: sets[1], day: sets[2], month: sets[3], weekday: sets[4] };
}

export function validateCron(expr) {
  return parseCron(expr) ? null : 'cron expression must have 5 fields: minute hour day month weekday';
}

export function cronMatches(expr, date = new Date()) {
  const cron = parseCron(expr);
  if (!cron) return false;
  if (!cron.minute.has(date.getMinutes())) return false;
  if (!cron.hour.has(date.getHours())) return false;
  if (!cron.month.has(date.getMonth() + 1)) return false;
  const dayMatches = cron.day.has(date.getDate());
  const weekdayMatches = cron.weekday.has(date.getDay());
  // Standard cron: when both day fields are restricted, either may match.
  const parts = String(expr).trim().split(/\s+/);
  const dayRestricted = parts[2] !== '*';
  const weekdayRestricted = parts[4] !== '*';
  if (dayRestricted && weekdayRestricted) return dayMatches || weekdayMatches;
  if (dayRestricted) return dayMatches;
  if (weekdayRestricted) return weekdayMatches;
  return true;
}
