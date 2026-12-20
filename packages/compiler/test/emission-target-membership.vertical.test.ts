// Actual compiler emission join with inert callbacks and gates only.
// No compiler/SDK/app graph evaluation, filesystem/native/provider effects.
import { expect, it } from 'vitest';
import { settleCompilerEmissions, withCompilerEmissionConcurrency } from '../src/emission-settlement.js';
function gate() { let release: () => void = () => {}; const wait = new Promise<void>(resolve => { release = resolve; }); return { wait, release }; }
it.each(['replace', 'append', 'truncate', 'delete'])('does not change queued target membership after a caller %s', async mutation => {
  const entered = gate(), resume = gate(), items = ['alpha', 'beta', 'gamma'], seen: string[] = [];
  const operation = withCompilerEmissionConcurrency(1, () => settleCompilerEmissions(items, async item => {
    seen.push(item); if (item === 'alpha') { entered.release(); await resume.wait; } return `${item}-output`;
  }));
  await entered.wait;
  try {
    if (mutation === 'replace') items[1] = 'foreign';
    if (mutation === 'append') items.push('foreign');
    if (mutation === 'truncate') items.length = 1;
    if (mutation === 'delete') delete items[1];
  } finally { resume.release(); }
  expect(await operation).toEqual(['alpha-output', 'beta-output', 'gamma-output']);
  expect(seen).toEqual(['alpha', 'beta', 'gamma']);
});
it('joins accepted siblings before rejecting a sparse input in the default route', async () => {
  const resume = gate(), items = ['alpha', 'beta']; delete items[1]; let finished = false;
  const operation = settleCompilerEmissions(items, async item => { await resume.wait; finished = true; return item; });
  const outcome = operation.then(() => 'complete', () => 'failed');
  try { expect(await Promise.race([outcome, new Promise(resolve => setImmediate(() => resolve('pending')))])).toBe('pending'); }
  finally { resume.release(); }
  await expect(operation).rejects.toThrow('COMPILER_EMISSION_ITEM_MISSING'); expect(finished).toBe(true);
});
it('keeps explicit undefined values distinct from absent slots in both routes', async () => {
  const values = [undefined, 0, undefined];
  expect(await settleCompilerEmissions(values, async item => item)).toEqual(values);
  expect(await withCompilerEmissionConcurrency(1, () => settleCompilerEmissions(values, async item => item))).toEqual(values);
});
it('snapshots membership only, never copies a graph/payload or grants consumed-byte currentness', async () => {
  const entered = gate(), resume = gate(), later = { id: 'beta' }, items = [{ id: 'alpha' }, later];
  const operation = withCompilerEmissionConcurrency(1, () => settleCompilerEmissions(items, async item => {
    if (item.id === 'alpha') { entered.release(); await resume.wait; } return item;
  }));
  await entered.wait; later.id = 'beta-current'; resume.release();
  const result = await operation; expect(result[1]).toBe(later); expect(result[1]?.id).toBe('beta-current');
});
it.each([undefined, false, 0])('preserves the first declared nullish/falsy failure after joining the original queued targets: %s', async primary => {
  const entered = gate(), resume = gate(), items = ['alpha', 'beta'], seen: string[] = [];
  const operation = withCompilerEmissionConcurrency(1, () => settleCompilerEmissions(items, async item => {
    seen.push(item); if (item === 'alpha') { entered.release(); await resume.wait; throw primary; } return item;
  }));
  await entered.wait; items[1] = 'foreign'; resume.release();
  await expect(operation).rejects.toBe(primary); expect(seen).toEqual(['alpha', 'beta']);
});
