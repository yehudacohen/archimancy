import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localApplicationMigrationSteps } from '@archimancy/compiler/local-framework-schema';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { composeSatelliteRuntime, createSatelliteTether, type SatelliteInstallIdentity, type SatelliteRuntime, type SatelliteRuntimeOptions, satelliteContextDigestSecretReference, satelliteEntryHostPieces, satelliteHostMigrations } from '../src/index.js';
import { createMemorySatelliteCredentialStore, type FakeSatelliteHub } from '../src/testing.js';
import { application, SetCounter } from './fixtures/neutral-ledger/app.js';

const fixture = new URL('./fixtures/neutral-ledger/', import.meta.url);
export const contextDigestSecret = 'neutral-satellite-context-digest-secret-0001';
export const operator = testApplicationPrincipal('local-operator');
export const installIdentity: SatelliteInstallIdentity = { satellite: 'neutral-satellite', install: 'install-1', scope: { workspaceId: 'ws-1' } };

export function credentials(secret = contextDigestSecret) {
  return createMemorySatelliteCredentialStore({ [satelliteContextDigestSecretReference]: secret });
}

const roots: string[] = [];
const open: SatelliteRuntime[] = [];

export async function dataDirectory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-satellite-'));
  roots.push(root);
  return root;
}

/** The fixture's ordered migration steps, as the compiler lists them; `edit` changes the committed source. */
export async function migrations(edit: (sql: string) => string = sql => sql) {
  return localApplicationMigrationSteps([{ key: '0000', sql: edit(await readFile(new URL('migrations/0000.sql', fixture), 'utf8')) }]);
}

type ComposeOptions = Omit<SatelliteRuntimeOptions, 'applicationId' | 'migrations'> & { readonly migrate?: boolean };

export async function compose(options: ComposeOptions): Promise<SatelliteRuntime> {
  const { migrate, ...rest } = options;
  const runtime = await composeSatelliteRuntime({
    applicationId: 'neutral-satellite-ledger',
    install: installIdentity,
    credentials: credentials(),
    // The release's list, as the build makes it: the application's steps, then the runtime's own tables.
    ...(migrate === false ? {} : { migrations: [...await migrations(), ...satelliteHostMigrations(satelliteEntryHostPieces({ providerOperations: rest.providerOperations ?? {} }))] }),
    ...rest,
  });
  open.push(runtime);
  return runtime;
}

/** Closes a runtime the test is done with, so a restart can open its data directory. */
export async function closeRuntime(runtime: SatelliteRuntime): Promise<void> {
  await runtime.close();
  open.splice(open.indexOf(runtime), 1);
}

export async function closeAll(): Promise<void> {
  for (const runtime of open.splice(0)) await runtime.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
}

export function setCounter(runtime: SatelliteRuntime, id: string, request: { counterId: string; value: number; rejectAfterWrite?: boolean }, principal = operator) {
  if (!runtime.operations) throw new Error('Expected a satellite with models to compose operations.');
  return runtime.operations.execute<{ replayed: boolean; model: { spec: Record<string, unknown> } }>({
    composition: application.composition, operation: SetCounter, principal,
    input: { id, request }, deliveryId: `delivery:${id}`,
  });
}

export function tetherTo(hub: FakeSatelliteHub, options: { readonly install?: string; readonly release?: string; readonly relayContracts?: readonly string[]; readonly now?: () => Date } = {}) {
  return createSatelliteTether({
    channel: hub.channel(options.install ?? installIdentity.install),
    release: options.release ?? 'release-1',
    relayContracts: options.relayContracts ?? ['neutral.counter.noted'],
    heartbeatMs: 60_000,
    ...(options.now ? { now: options.now } : {}),
  });
}

export async function rows(runtime: SatelliteRuntime, query: string): Promise<readonly Record<string, unknown>[]> {
  if (runtime.store.kind !== 'pglite') throw new Error('Expected the PGlite store.');
  return runtime.store.sql.unsafe(query, []);
}

export function sqlOf(runtime: SatelliteRuntime) {
  if (runtime.store.kind !== 'pglite') throw new Error('Expected the PGlite store.');
  return runtime.store.sql;
}

export function outboxOf(runtime: SatelliteRuntime) {
  if (runtime.store.kind !== 'pglite') throw new Error('Expected the PGlite store.');
  return runtime.store.outbox;
}

/** Ids of the relayable events, in local order. */
export async function notedIds(runtime: SatelliteRuntime): Promise<string[]> {
  return (await rows(runtime, "SELECT id FROM archimancy_event_outbox WHERE contract_name = 'neutral.counter.noted' ORDER BY sequence")).map(row => String(row.id));
}
