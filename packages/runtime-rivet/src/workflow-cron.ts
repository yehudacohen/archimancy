/**
 * Standard five-field UTC cron expression parser and next-tick calculator used
 * by `applicationWorkflowSchedule` actors. Supports `*`, step values (`*\/n`,
 * `a-b/n`), single numbers, ranges (`a-b`), and comma-separated lists.
 */

interface CronField {
  readonly values: ReadonlySet<number>;
  readonly wildcard: boolean;
}

export interface ParsedCronExpression {
  readonly expression: string;
  readonly minute: CronField;
  readonly hour: CronField;
  readonly dayOfMonth: CronField;
  readonly month: CronField;
  readonly dayOfWeek: CronField;
}

const fieldBounds = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dayOfMonth', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'dayOfWeek', min: 0, max: 7 },
] as const;

export function parseCronExpression(raw: string): ParsedCronExpression {
  const expression = raw.trim();
  const parts = expression.split(/\s+/u);
  if (parts.length !== 5) {
    throw new Error(`Workflow schedule cron expression must have five fields; received ${JSON.stringify(raw)}.`);
  }
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts;
  if (!minuteRaw || !hourRaw || !domRaw || !monthRaw || !dowRaw) {
    throw new Error(`Workflow schedule cron expression must have five fields; received ${JSON.stringify(raw)}.`);
  }
  return {
    expression,
    minute: parseField(minuteRaw, fieldBounds[0].min, fieldBounds[0].max, raw, false),
    hour: parseField(hourRaw, fieldBounds[1].min, fieldBounds[1].max, raw, false),
    dayOfMonth: parseField(domRaw, fieldBounds[2].min, fieldBounds[2].max, raw, false),
    month: parseField(monthRaw, fieldBounds[3].min, fieldBounds[3].max, raw, false),
    dayOfWeek: parseField(dowRaw, fieldBounds[4].min, fieldBounds[4].max, raw, true),
  };
}

function parseField(segment: string, min: number, max: number, expression: string, wrapSevenToZero: boolean): CronField {
  const values = new Set<number>();
  const parts = segment.split(',');
  for (const part of parts) {
    if (!part) throw invalidCron(expression);
    const slashParts = part.split('/');
    if (slashParts.length > 2) throw invalidCron(expression);
    const [base, stepRaw] = slashParts;
    if (!base) throw invalidCron(expression);
    let step = 1;
    if (stepRaw !== undefined) {
      if (!/^\d+$/u.test(stepRaw)) throw invalidCron(expression);
      step = Number(stepRaw);
      if (!Number.isSafeInteger(step) || step < 1) throw invalidCron(expression);
    }
    let start: number;
    let end: number;
    if (base === '*') {
      start = min;
      end = wrapSevenToZero ? 6 : max;
    } else if (base.includes('-')) {
      const rangeParts = base.split('-');
      if (rangeParts.length !== 2 || !rangeParts[0] || !rangeParts[1]) throw invalidCron(expression);
      start = parseCronNumber(rangeParts[0], min, max, expression);
      end = parseCronNumber(rangeParts[1], min, max, expression);
      if (start > end) throw invalidCron(expression);
    } else {
      start = parseCronNumber(base, min, max, expression);
      end = stepRaw !== undefined ? (wrapSevenToZero ? 6 : max) : start;
    }
    for (let value = start; value <= end; value += step) {
      values.add(wrapSevenToZero && value === 7 ? 0 : value);
    }
  }
  if (values.size === 0) throw invalidCron(expression);
  return {
    values,
    wildcard: segment === '*',
  };
}

function parseCronNumber(raw: string, min: number, max: number, expression: string): number {
  if (!/^\d+$/u.test(raw)) throw invalidCron(expression);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw invalidCron(expression);
  return value;
}

function invalidCron(expression: string): Error {
  return new Error(`Workflow schedule cron expression is invalid: ${JSON.stringify(expression)}.`);
}

function matchesDay(parsed: ParsedCronExpression, dom: number, dow: number): boolean {
  const domMatch = parsed.dayOfMonth.values.has(dom);
  const dowMatch = parsed.dayOfWeek.values.has(dow);
  if (!parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

const maxSearchYears = 5;

/**
 * Returns the earliest UTC timestamp (in ms, aligned to whole minutes) strictly
 * greater than `afterMs` that matches the given five-field cron expression.
 */
export function nextCronTimestampMs(expression: string, afterMs: number): number {
  const parsed = parseCronExpression(expression);
  // Start on the next whole minute strictly after `afterMs`.
  const startMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const cursor = new Date(startMs);
  const maxYear = cursor.getUTCFullYear() + maxSearchYears;

  while (cursor.getUTCFullYear() <= maxYear) {
    const month = cursor.getUTCMonth() + 1;
    if (!parsed.month.values.has(month)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    if (!matchesDay(parsed, dom, dow)) {
      cursor.setUTCDate(dom + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const hour = cursor.getUTCHours();
    if (!parsed.hour.values.has(hour)) {
      cursor.setUTCHours(hour + 1, 0, 0, 0);
      continue;
    }
    const minute = cursor.getUTCMinutes();
    if (!parsed.minute.values.has(minute)) {
      cursor.setUTCMinutes(minute + 1, 0, 0);
      continue;
    }
    return cursor.getTime();
  }
  throw new Error(`Workflow schedule cron expression ${JSON.stringify(expression)} has no next occurrence within ${maxSearchYears} years.`);
}
