import { expect, it } from 'vitest';
// @ts-expect-error The release script is plain JavaScript without declarations.
import { familyAdoptionPlan, parseBunLock } from '../../../scripts/check-family-adoption.mjs';

const family = [
  { packageName: '@archimancy/neutral-a', version: '1.0.0', path: '/family/archimancy-neutral-a-1.0.0.tgz', integrity: 'sha512-A2' },
  { packageName: '@archimancy/neutral-b', version: '1.0.0', path: '/family/archimancy-neutral-b-1.0.0.tgz', integrity: 'sha512-B1' },
  { packageName: '@neutral/core', version: '0.0.0', path: '/family/neutral-core-0.0.0.tgz', integrity: 'sha512-C1' },
];
const lock = (extra = '') => parseBunLock(`{
  "lockfileVersion": 1,
  "packages": {
    "@archimancy/neutral-a": ["@archimancy/neutral-a@./.cohort/older/archimancy-neutral-a-1.0.0.tgz", { "dependencies": { "x": "1" } }, "sha512-A1"],
    "@archimancy/neutral-b": ["@archimancy/neutral-b@./.cohort/oldest/archimancy-neutral-b-1.0.0.tgz", {}, "sha512-B1"],
    "unrelated": ["unrelated@1.0.0", "", {}, "sha512-U"],${extra}
  },
}`);

it('plans a one-step adoption from whatever the consumer has, whatever families it came from', () => {
  const plan = familyAdoptionPlan(family, lock(), 'target');
  expect(plan.adoptable).toBe(true);
  expect(plan.packages.map((row: { packageName: string; status: string; specifier: string }) => [row.packageName, row.status, row.specifier])).toEqual([
    ['@archimancy/neutral-a', 'changed', 'file:./.cohort/target/archimancy-neutral-a-1.0.0.tgz'],
    ['@archimancy/neutral-b', 'unchanged', 'file:./.cohort/target/archimancy-neutral-b-1.0.0.tgz'],
    ['@neutral/core', 'added', 'file:./.cohort/target/neutral-core-0.0.0.tgz'],
  ]);
});

it('refuses a supplier package the target family does not have, so no mixed family remains', () => {
  const plan = familyAdoptionPlan(family, lock(`
    "@archimancy/retired": ["@archimancy/retired@./.cohort/older/archimancy-retired-1.0.0.tgz", {}, "sha512-R"],`));
  expect(plan.adoptable).toBe(false);
  expect(plan.problems).toEqual([expect.stringMatching(/^@archimancy\/retired is in the consumer's lock .* but not in the target family/u)]);
});
