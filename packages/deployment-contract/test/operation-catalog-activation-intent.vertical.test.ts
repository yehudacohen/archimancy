import { expect, it } from 'vitest';
import { nextApplicationOperationCatalogActivationIntent } from '../src/operation-catalog-activation-intent.js';

it('keeps a deploy intent for an unchanged catalog revision and issues a newer one for any other revision', () => {
  const first = nextApplicationOperationCatalogActivationIntent(undefined, 'sha256:r1', 1_000);
  expect(first).toEqual({ revision: 'sha256:r1', sequence: '1000' });
  expect(nextApplicationOperationCatalogActivationIntent(first, 'sha256:r1', 9_000)).toBe(first);

  const forward = nextApplicationOperationCatalogActivationIntent(first, 'sha256:r2', 2_000);
  expect(forward).toEqual({ revision: 'sha256:r2', sequence: '2000' });

  // A deliberate rollback is a newer deploy, even when the clock runs behind.
  const rollback = nextApplicationOperationCatalogActivationIntent(forward, 'sha256:r1', 1_500);
  expect(rollback).toEqual({ revision: 'sha256:r1', sequence: '2001' });
  expect(Number(rollback.sequence)).toBeGreaterThan(Number(forward.sequence));
});

it('refuses an activation intent without a catalog revision', () => {
  expect(() => nextApplicationOperationCatalogActivationIntent(undefined, ' ', 1)).toThrow(/catalog revision/u);
});
