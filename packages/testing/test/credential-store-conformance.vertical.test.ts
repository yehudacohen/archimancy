import { ApplicationCredentialReferenceError, type ApplicationCredentialStoreWriter, ApplicationCredentialUnavailableError } from '@archimancy/archimancy';
import { describe, expect, test } from 'vitest';
import { inspectApplicationCredentialStoreConformance } from '../src/credential-store-conformance.js';

const validReference = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u;

function memoryStore(overrides: Partial<ApplicationCredentialStoreWriter> = {}): ApplicationCredentialStoreWriter {
  const values = new Map<string, string>();
  return {
    async set(reference: string, value: string) {
      if (!validReference.test(reference)) throw new ApplicationCredentialReferenceError(reference);
      values.set(reference, value);
    },
    async has(reference: string) { return values.has(reference); },
    async resolve(reference: string) {
      const value = values.get(reference);
      if (value === undefined) throw new ApplicationCredentialUnavailableError(reference);
      return value;
    },
    async delete(reference: string) { return values.delete(reference); },
    ...overrides,
  };
}

const run = async (store: ApplicationCredentialStoreWriter) => {
  // One shared backing map so a "new handle" sees what was set.
  const report = await inspectApplicationCredentialStoreConformance({ name: 'neutral', createStore: () => store });
  return (id: string) => report.checks.find(check => check.id === id);
};

describe('credential store conformance suite', () => {
  test('a correct store passes every check, including unknown has() and a long non-ASCII value', async () => {
    const check = await run(memoryStore());
    for (const id of ['set-has-resolve', 'has-unknown-reference', 'non-ascii-and-long-values-round-trip', 'no-value-in-errors']) {
      expect(check(id), id).toMatchObject({ passed: true });
    }
  });

  test('a store that leaks the value in an error fails no-value-in-errors', async () => {
    const check = await run(memoryStore({
      async set(reference, value) {
        if (!validReference.test(reference)) throw new Error(`bad reference for ${value}`);
      },
    }));
    expect(check('no-value-in-errors')).toMatchObject({ passed: false, message: expect.stringContaining('carrying a credential value') });
  });

  test('a store that never throws fails no-value-in-errors instead of passing vacuously', async () => {
    const check = await run(memoryStore({
      async set() {},
      async resolve() { return ''; },
    }));
    expect(check('no-value-in-errors')).toMatchObject({ passed: false, message: expect.stringContaining('did not throw') });
  });

  test('a store whose has() throws for an unknown reference, or truncates a value, fails', async () => {
    const check = await run(memoryStore({ async has() { throw new Error('boom'); } }));
    expect(check('has-unknown-reference')).toMatchObject({ passed: false });

    const truncating = new Map<string, string>();
    const lossy = memoryStore({
      async set(reference, value) { truncating.set(reference, value.slice(0, 256)); },
      async resolve(reference) { return truncating.get(reference) ?? ''; },
      async has(reference) { return truncating.has(reference); },
    });
    expect((await run(lossy))('non-ascii-and-long-values-round-trip')).toMatchObject({ passed: false });
  });
});
