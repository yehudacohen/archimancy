#!/usr/bin/env node
// Lists pinned infrastructure versions older than the data file's staleAfterMonths
// (scripts/infrastructure-pins.json) and checks that each pin's text is still in its files.
// Fails on a missing pin text, or on a stale pin with no hold reason: update the pin
// (and its entry), or record why it stays.
//   node scripts/check-stale-pins.mjs [--now YYYY-MM-DD] [--pins <file>]
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const datePattern = /^\d{4}-\d{2}-\d{2}$/u;

/** The date `months` calendar months before `now` (both YYYY-MM-DD, UTC). */
export function monthsBefore(now, months) {
  const date = new Date(`${now}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString().slice(0, 10);
}

/** Problems with the data itself: shape, dates, duplicate ids. */
export function pinDataProblems(data) {
  const problems = [];
  if (!Number.isSafeInteger(data?.staleAfterMonths) || data.staleAfterMonths < 1) problems.push('staleAfterMonths must be a positive integer');
  if (!Array.isArray(data?.pins)) return [...problems, 'pins must be an array'];
  const ids = new Set();
  for (const pin of data.pins) {
    const id = typeof pin?.id === 'string' && pin.id ? pin.id : '<no id>';
    if (ids.has(id)) problems.push(`${id}: duplicate id`);
    ids.add(id);
    for (const field of ['version', 'latest', 'upstream']) {
      if (typeof pin?.[field] !== 'string' || !pin[field].trim()) problems.push(`${id}: ${field} is required`);
    }
    for (const field of ['released', 'checked']) {
      if (typeof pin?.[field] !== 'string' || !datePattern.test(pin[field])) problems.push(`${id}: ${field} must be YYYY-MM-DD`);
    }
    if (pin?.hold !== undefined && (typeof pin.hold !== 'string' || !pin.hold.trim())) problems.push(`${id}: hold must be a reason`);
    if (!Array.isArray(pin?.locations) || pin.locations.length === 0) problems.push(`${id}: at least one location is required`);
    else for (const location of pin.locations) {
      if (typeof location?.path !== 'string' || !location.path || typeof location?.text !== 'string' || !location.text) {
        problems.push(`${id}: each location needs a path and text`);
      }
    }
  }
  return problems;
}

/** Locations whose file no longer contains the pinned text. `read` returns a file's text or undefined. */
export function missingPinLocations(pins, read) {
  const missing = [];
  for (const pin of pins) {
    for (const location of pin.locations) {
      const source = read(location.path);
      if (source === undefined || !source.includes(location.text)) missing.push({ id: pin.id, ...location });
    }
  }
  return missing;
}

/** Pins released before the cutoff, oldest first, each with its hold reason if any. */
export function stalePins(pins, now, staleAfterMonths) {
  const cutoff = monthsBefore(now, staleAfterMonths);
  return pins.filter(pin => pin.released < cutoff)
    .sort((left, right) => left.released.localeCompare(right.released) || left.id.localeCompare(right.id));
}

function main(argv) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  let now = new Date().toISOString().slice(0, 10);
  let pinsFile = join(root, 'scripts/infrastructure-pins.json');
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--now' && datePattern.test(argv[index + 1] ?? '')) now = argv[++index];
    else if (argv[index] === '--pins' && argv[index + 1]) pinsFile = resolve(argv[++index]);
    else { console.error(`check-stale-pins: unknown argument ${argv[index]}`); return 2; }
  }
  const data = JSON.parse(readFileSync(pinsFile, 'utf8'));
  const problems = pinDataProblems(data);
  if (problems.length) {
    for (const problem of problems) console.error(`check-stale-pins: ${problem}`);
    return 1;
  }
  const read = path => { try { return readFileSync(join(root, path), 'utf8'); } catch { return undefined; } };
  const missing = missingPinLocations(data.pins, read);
  const stale = stalePins(data.pins, now, data.staleAfterMonths);
  const unheld = stale.filter(pin => pin.hold === undefined);
  console.log(`Pins older than ${data.staleAfterMonths} months on ${now} (${stale.length} of ${data.pins.length}):`);
  for (const pin of stale) {
    console.log(`- ${pin.id} ${pin.version}, released ${pin.released}, latest ${pin.latest}: ${pin.hold ? `held: ${pin.hold}` : 'NOT HELD'}`);
  }
  for (const location of missing) {
    console.error(`check-stale-pins: ${location.id}: ${location.path} no longer contains ${JSON.stringify(location.text)}; update scripts/infrastructure-pins.json with the pin.`);
  }
  for (const pin of unheld) {
    console.error(`check-stale-pins: ${pin.id} ${pin.version} is stale; update it to ${pin.latest} or give it a hold reason.`);
  }
  return missing.length || unheld.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
