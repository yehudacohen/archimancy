import {
  ApplicationCredentialReferenceError,
  type ApplicationCredentialStoreWriter,
  ApplicationCredentialUnavailableError,
} from '@archimancy/archimancy';

export interface ApplicationCredentialStoreConformanceAdapter {
  readonly name: string;
  /** A store; the suite uses references under a fresh prefix and deletes what it sets. */
  createStore(): ApplicationCredentialStoreWriter | Promise<ApplicationCredentialStoreWriter>;
}

export interface ApplicationCredentialStoreConformanceCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly message: string;
}

export interface ApplicationCredentialStoreConformanceReport {
  readonly protocol: 'archimancy.credentialStoreConformance/v1alpha1';
  readonly provider: string;
  readonly ok: boolean;
  readonly checks: readonly ApplicationCredentialStoreConformanceCheck[];
}

/**
 * The provider-neutral `CredentialStore` contract: set, has, resolve and
 * delete by reference; an unknown reference is a typed refusal naming only the
 * reference; values survive a new handle; no error ever carries a value.
 */
export async function inspectApplicationCredentialStoreConformance(
  adapter: ApplicationCredentialStoreConformanceAdapter,
): Promise<ApplicationCredentialStoreConformanceReport> {
  const checks: ApplicationCredentialStoreConformanceCheck[] = [];
  const prefix = `conformance/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const secret = `value-${Math.random().toString(36).slice(2)}-${'s'.repeat(24)}`;
  const cleanup: { store: ApplicationCredentialStoreWriter; reference: string }[] = [];
  const check = async (id: string, execute: () => Promise<void>) => {
    const started = performance.now();
    try {
      await execute();
      checks.push({ id, passed: true, durationMs: performance.now() - started, message: `${id} passed.` });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      checks.push({ id, passed: false, durationMs: performance.now() - started, message: message.split(secret).join('<value>') });
    }
  };
  const store = await adapter.createStore();

  await check('set-has-resolve', async () => {
    const reference = `${prefix}/set`;
    cleanup.push({ store, reference });
    equal(await store.has(reference), false, 'has before set');
    await store.set(reference, secret);
    equal(await store.has(reference), true, 'has after set');
    equal((await store.resolve(reference)) === secret, true, 'resolve returns the value set');
    await store.set(reference, `${secret}-2`);
    equal((await store.resolve(reference)) === `${secret}-2`, true, 'a second set replaces the value');
  });

  await check('unknown-reference-refusal', async () => {
    const reference = `${prefix}/unknown`;
    try {
      await store.resolve(reference);
    } catch (error) {
      if (!(error instanceof ApplicationCredentialUnavailableError) || error.reference !== reference) {
        throw new Error('An unknown reference must throw ApplicationCredentialUnavailableError naming it.');
      }
      return;
    }
    throw new Error('An unknown reference resolved.');
  });

  await check('invalid-reference-refusal', async () => {
    for (const reference of ['', '../escape', '/absolute', 'has space']) {
      try {
        await store.set(reference, secret);
      } catch (error) {
        if (error instanceof ApplicationCredentialReferenceError) continue;
        throw error;
      }
      throw new Error(`Reference ${JSON.stringify(reference)} was accepted.`);
    }
  });

  await check('values-survive-a-new-handle', async () => {
    const reference = `${prefix}/durable`;
    cleanup.push({ store, reference });
    await store.set(reference, secret);
    const reopened = await adapter.createStore();
    equal((await reopened.resolve(reference)) === secret, true, 'a new handle resolves the value');
  });

  await check('delete', async () => {
    const reference = `${prefix}/delete`;
    await store.set(reference, secret);
    equal(await store.delete(reference), true, 'delete of a set reference');
    equal(await store.has(reference), false, 'has after delete');
    equal(await store.delete(reference), false, 'a second delete');
  });

  await check('has-unknown-reference', async () => {
    const reference = `${prefix}/never-set`;
    equal(await store.has(reference), false, 'has of an unknown reference');
    equal(await store.has(reference), false, 'has of an unknown reference, again');
  });

  await check('non-ascii-and-long-values-round-trip', async () => {
    const reference = `${prefix}/unicode`;
    cleanup.push({ store, reference });
    const value = `\u00e9\u20ac\u{1f600}\u4e2d\u6587 line one\nline two\ttab ${'\u00fc'.repeat(1_024)}${secret}`;
    await store.set(reference, value);
    equal((await store.resolve(reference)) === value, true, 'a non-ASCII multi-line value of more than 1 KiB resolves unchanged');
  });

  await check('no-value-in-errors', async () => {
    const reference = `${prefix}/leak`;
    cleanup.push({ store, reference });
    await store.set(reference, secret);
    // Each attempt must throw, and what it throws must not carry the value.
    for (const [label, attempt] of [
      ['resolve of an unknown reference', () => store.resolve(`${reference}-missing`)],
      ['set under an invalid reference', () => store.set('../bad', secret)],
    ] as const) {
      let thrown: unknown;
      let threw = false;
      try {
        await attempt();
      } catch (error) {
        threw = true;
        thrown = error;
      }
      if (!threw) throw new Error(`${label} did not throw.`);
      const text = `${thrown instanceof Error ? `${thrown.message}${thrown.stack ?? ''}` : String(thrown)}${JSON.stringify(thrown)}`;
      if (text.includes(secret)) throw new Error(`${label} threw an error carrying a credential value.`);
    }
  });

  for (const { store: owner, reference } of cleanup) await owner.delete(reference).catch(() => false);
  return {
    protocol: 'archimancy.credentialStoreConformance/v1alpha1',
    provider: adapter.name,
    ok: checks.every(({ passed }) => passed),
    checks,
  };
}

function equal(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) throw new Error(`${label}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}.`);
}
