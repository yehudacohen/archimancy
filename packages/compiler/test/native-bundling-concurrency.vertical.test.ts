import { expect, it, vi } from 'vitest';
import { build, withBundlingObservation } from '../src/bundling/observed-esbuild.js';
const state = vi.hoisted((): { calls: unknown[]; releases: (() => void)[]; active: number; maximum: number; automatic: boolean } => ({ calls: [], releases: [], active: 0, maximum: 0, automatic: false }));
vi.mock('../src/bundling/compiler-esbuild-api.js', () => ({ build: (options: unknown) => {
  state.calls.push(options); state.active++; state.maximum = Math.max(state.maximum, state.active);
  if (state.automatic) { state.active--; return Promise.resolve({ errors: [], warnings: [], neutral: options }); }
  return new Promise(resolve => { state.releases.push(() => { state.active--; resolve({ errors: [], warnings: [], neutral: options }); }); });
} }));

it('serializes native builds and reports execution separately from queue time while preserving exact arguments/results', async () => {
  const first = { stdin: { contents: 'neutral first' }, write: false }, second = { stdin: { contents: 'neutral second' }, write: false };
  const rows: unknown[] = [], starts: number[] = [];
  const result = withBundlingObservation(row => rows.push(row), () => Promise.all([build(first), build(second)]), index => starts.push(index));
  await vi.waitFor(() => expect(state.calls).toHaveLength(1)); expect(state.calls[0]).toBe(first); expect(starts).toEqual([0]);
  state.releases.shift()?.(); await vi.waitFor(() => expect(state.calls).toHaveLength(2)); expect(state.calls[1]).toBe(second); expect(starts).toEqual([0, 1]);
  state.releases.shift()?.(); expect(await result).toEqual([{ errors: [], warnings: [], neutral: first }, { errors: [], warnings: [], neutral: second }]);
  expect(state.maximum).toBe(1); expect(rows).toHaveLength(2); expect(rows[1]).toMatchObject({ index: 1, purpose: 'emission', entryCount: 1, queueMs: expect.any(Number), durationMs: expect.any(Number) });
  expect(JSON.stringify(rows)).not.toContain('neutral first'); expect(JSON.stringify(rows)).not.toContain('neutral second');
});

it('pairs every started build after the passive row cap without growing the active registry', async () => {
  state.automatic = true; const starts: number[] = [], finishes: number[] = [], rows: unknown[] = [], active = new Set<number>(); let maximumActive = 0;
  try {
    await withBundlingObservation(row => rows.push(row), async () => {
      for (let index = 0; index < 256 * 2 + 1; index++) await build({ stdin: { contents: 'neutral bounded inventory' }, write: false });
    }, index => { starts.push(index); active.add(index); maximumActive = Math.max(maximumActive, active.size); },
    index => { finishes.push(index); active.delete(index); });
    expect(starts).toHaveLength(513); expect(finishes).toEqual(starts); expect(active.size).toBe(0);
    expect(maximumActive).toBe(1); expect(rows).toHaveLength(256);
  } finally { state.automatic = false; }
});
