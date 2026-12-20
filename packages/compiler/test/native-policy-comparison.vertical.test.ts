/**
 * Neutral engine comparison: exact scoped outcomes.
 * A passing comparison does not authorize a production policy mode change.
 * Every action checks its full outcome; an unrelated SQL error cannot stand in
 * for a successful empty scoped result. Native-permissive is a counterexample.
 */
import { describe, expect, it } from 'vitest';
import { observeNeutralNativePolicyComposition } from './fixtures/native-policy-comparison.js';

type Observation = Awaited<ReturnType<typeof observeNeutralNativePolicyComposition>>[number];
type Case = Observation['case'];
type Action = Observation['actions'][number]['action'];
type Outcome = Observation['actions'][number]['result'];
const empty: Outcome = { state: 'complete', ids: [] };
const forbidden: Outcome = { state: 'refused', ids: [], sqlstate: '42501' };
const complete = (...ids: string[]): Outcome => ({ state: 'complete', ids });
// Candidate managed route uses the existing required-context installer.
const missingManagedContext: Outcome = { state: 'refused', ids: [], runtimeRefusal: 'required-context-missing' };
const guardedShared: Readonly<Record<Action, Outcome>> = {
  read: complete('foreign-public', 'own-private', 'own-public'),
  lock: complete('foreign-public', 'own-private', 'own-public'),
  'foreign-private-lock': empty,
  'own-write': complete('own-private'),
  'foreign-public-write': forbidden,
  'foreign-public-takeover': forbidden,
  'foreign-private-takeover': empty,
  'foreign-public-delete': empty,
  'foreign-private-publish': empty,
  'own-publish': complete('own-private'),
  'insert-own': complete('inserted-own'),
  'insert-foreign': forbidden,
  'missing-context-read': missingManagedContext,
};
const expected: Readonly<Record<Exclude<Case, 'retained-restrictive'>, Readonly<Record<Action, Outcome>>>> = {
  'managed-shared-safe': guardedShared,
  'managed-shared-before-trigger-relabel': guardedShared,
  'managed-shared-safe-restrictive': {
    ...guardedShared, read: empty, lock: empty, 'own-write': empty,
    'foreign-public-write': empty, 'foreign-public-takeover': empty, 'own-publish': empty, 'insert-own': forbidden,
  },
  // Removal controls deliberately expect unsafe results; never production grants.
  'managed-shared-without-immutable': { ...guardedShared, 'foreign-public-takeover': complete('foreign-public') },
  'managed-shared-broad-native': guardedShared,
  'managed-shared-without-write-constraints': {
    ...guardedShared, 'foreign-public-write': complete('foreign-public'),
    'foreign-public-delete': complete('foreign-public'), 'insert-foreign': complete('inserted-foreign'),
  },
  'fresh-current': { ...guardedShared, 'missing-context-read': complete('foreign-public', 'own-public') },
  'retained-permissive': { ...guardedShared, 'missing-context-read': complete('foreign-public', 'own-public') },
  'generated-before-trigger-relabel': { ...guardedShared, 'missing-context-read': complete('foreign-public', 'own-public') },
  'generated-broad-native': { ...guardedShared, 'missing-context-read': complete('foreign-public', 'own-public') },
  'generated-restrictive': {
    ...guardedShared, read: empty, lock: empty, 'own-write': empty,
    'foreign-public-write': empty, 'foreign-public-takeover': empty, 'own-publish': empty,
    'insert-own': forbidden, 'missing-context-read': empty,
  },
  'native-permissive': {
    read: complete('foreign-public', 'own-private', 'own-public'),
    lock: complete('foreign-public', 'own-private', 'own-public'),
    'foreign-private-lock': empty,
    'own-write': complete('own-private'),
    'foreign-public-write': forbidden,
    // Unsafe hypothetical: OR-composed WITH CHECK sees the new owner.
    'foreign-public-takeover': complete('foreign-public'),
    'foreign-private-takeover': empty,
    'foreign-public-delete': empty,
    'foreign-private-publish': empty,
    'own-publish': complete('own-private'),
    'insert-own': complete('inserted-own'),
    'insert-foreign': forbidden,
    // Native SQL alone is not the production required-admission boundary.
    'missing-context-read': complete('foreign-public', 'own-public'),
  },
  'native-restrictive-supplement': {
    read: empty,
    lock: empty,
    'foreign-private-lock': empty,
    'own-write': empty,
    'foreign-public-write': empty,
    'foreign-public-takeover': empty,
    'foreign-private-takeover': empty,
    'foreign-public-delete': empty,
    'foreign-private-publish': empty,
    'own-publish': empty,
    'insert-own': forbidden,
    'insert-foreign': forbidden,
    'missing-context-read': empty,
  },
  'native-scoped-only': {
    read: complete('own-private', 'own-public'),
    lock: complete('own-private', 'own-public'),
    'foreign-private-lock': empty,
    'own-write': complete('own-private'),
    'foreign-public-write': empty,
    'foreign-public-takeover': empty,
    'foreign-private-takeover': empty,
    'foreign-public-delete': empty,
    'foreign-private-publish': empty,
    'own-publish': complete('own-private'),
    'insert-own': complete('inserted-own'),
    'insert-foreign': forbidden,
    'missing-context-read': empty,
  },
};
const actionNames: readonly Action[] = [
  'read', 'lock', 'foreign-private-lock', 'own-write', 'foreign-public-write',
  'foreign-public-takeover', 'foreign-private-takeover', 'foreign-public-delete',
  'foreign-private-publish', 'own-publish', 'insert-own', 'insert-foreign', 'missing-context-read',
];

describe('neutral scoped-policy composition under a real isolated engine', () => {
  it('distinguishes exact scoped outcomes from SQL failures and unsafe blanket permissiveness', async () => {
    const observations = await observeNeutralNativePolicyComposition();
    // Direct bounded neutral DATA, after all original engine closes.
    process.stdout.write(`NEUTRAL_POLICY_COMPARISON_OBSERVED ${JSON.stringify(observations)}\n`);
    expect(observations).toHaveLength(15);
    expect(new Set(observations.map(row => row.case))).toEqual(new Set([
      'retained-permissive', 'retained-restrictive', 'fresh-current', 'generated-before-trigger-relabel', 'generated-broad-native', 'generated-restrictive', 'native-permissive',
      'native-restrictive-supplement', 'native-scoped-only',
      'managed-shared-safe', 'managed-shared-safe-restrictive', 'managed-shared-without-immutable', 'managed-shared-broad-native', 'managed-shared-without-write-constraints', 'managed-shared-before-trigger-relabel',
    ]));
    for (const observed of observations) {
      if (observed.case === 'retained-restrictive') {
        expect(observed).toEqual({
          case: 'retained-restrictive', migration: 'refused', sqlstate: 'P0001',
          frameworkModes: ['RESTRICTIVE'], retainedPolicyCatalogUnchanged: true, actions: [],
        });
        continue;
      }
      expect(observed.migration).toBe('complete');
      expect(observed.sqlstate).toBeUndefined();
      expect(observed.frameworkModes).toEqual(['PERMISSIVE']);
      expect(observed.retainedPolicyCatalogUnchanged).toBeUndefined();
      expect(observed.actions).toHaveLength(actionNames.length);
      expect(new Set(observed.actions.map(row => row.action))).toEqual(new Set(actionNames));
      for (const action of actionNames) {
        const matches = observed.actions.filter(row => row.action === action);
        expect(matches, `${observed.case}/${action}: exact action`).toHaveLength(1);
        const actual = matches[0];
        if (!actual) throw new Error('NEUTRAL_COMPARISON_ACTION_MISSING');
        // Full equality includes state, exact IDs and absent/present SQLSTATE.
        expect(actual.result, `${observed.case}/${action}: full outcome`).toEqual(expected[observed.case][action]);
      }
    }
    // Each action is rolled back; every case uses its own awaited-close engine.
  }, 90_000);
});
