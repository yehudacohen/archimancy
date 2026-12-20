import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { missingPinLocations, monthsBefore, pinDataProblems, stalePins } from './check-stale-pins.mjs';

// Calendar months, clamped to the end of a shorter month.
assert.equal(monthsBefore('2026-11-19', 6), '2026-05-19');
assert.equal(monthsBefore('2026-08-31', 6), '2026-02-28');
assert.equal(monthsBefore('2026-03-15', 6), '2025-09-15');

const pins = [
  { id: 'fresh', version: '2.0.0', released: '2026-10-01', latest: '2.0.0', checked: '2026-11-19', upstream: 'https://example.test/fresh',
    locations: [{ path: 'a.ts', text: "image: 'fresh:2.0.0'" }] },
  { id: 'old-held', version: '1.0.0', released: '2025-01-10', latest: '1.0.0', checked: '2026-11-19', upstream: 'https://example.test/held',
    hold: 'Latest upstream release.', locations: [{ path: 'a.ts', text: "image: 'held:1.0.0'" }] },
  { id: 'old', version: '0.1.0', released: '2026-05-18', latest: '1.1.0', checked: '2026-11-19', upstream: 'https://example.test/old',
    locations: [{ path: 'b.ts', text: "version: '0.1.0'" }] },
  { id: 'boundary', version: '3.0.0', released: '2026-05-19', latest: '3.0.0', checked: '2026-11-19', upstream: 'https://example.test/edge',
    locations: [{ path: 'b.ts', text: "version: '3.0.0'" }] },
];

// Oldest first; a pin released exactly six months ago is not yet stale.
assert.deepEqual(stalePins(pins, '2026-11-19', 6).map(pin => pin.id), ['old-held', 'old']);
assert.deepEqual(stalePins(pins, '2026-11-19', 6).filter(pin => pin.hold === undefined).map(pin => pin.id), ['old']);

// Every location must still contain its pinned text.
const files = { 'a.ts': "image: 'fresh:2.0.0'\nimage: 'held:1.0.0'\n", 'b.ts': "version: '0.9.1'\nversion: '3.0.0'\n" };
assert.deepEqual(missingPinLocations(pins, path => files[path]), [{ id: 'old', path: 'b.ts', text: "version: '0.1.0'" }]);
assert.deepEqual(missingPinLocations([{ id: 'gone', locations: [{ path: 'c.ts', text: 'x' }] }], () => undefined),
  [{ id: 'gone', path: 'c.ts', text: 'x' }]);

// Shape problems are named per pin.
assert.deepEqual(pinDataProblems({ staleAfterMonths: 6, pins }), []);
assert.deepEqual(pinDataProblems({ staleAfterMonths: 0, pins: [
  { id: 'dup', version: '1', released: '2026-1-1', latest: '1', checked: '2026-11-19', upstream: 'u', hold: ' ', locations: [] },
  { id: 'dup', version: '1', released: '2026-01-01', latest: '1', checked: '2026-11-19', upstream: 'u', locations: [{ path: 'a' }] },
] }), [
  'staleAfterMonths must be a positive integer',
  'dup: released must be YYYY-MM-DD',
  'dup: hold must be a reason',
  'dup: at least one location is required',
  'dup: duplicate id',
  'dup: each location needs a path and text',
]);

// The repository's own data is well formed.
assert.deepEqual(pinDataProblems(JSON.parse(readFileSync(new URL('./infrastructure-pins.json', import.meta.url), 'utf8'))), []);
