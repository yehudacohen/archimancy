import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { type ApplicationProviderOperationCall, type ApplicationProviderOperationHostPiece, type ApplicationProviderOperationRuntime, installApplicationProviderOperationRuntimeResolver } from '@archimancy/archimancy';
import { applicationCallSiteId, applicationCallSiteKey } from '@archimancy/core';
import type { SatelliteMigration } from './pglite-store.js';

/**
 * The execution a provider call is made from: the calling handler's
 * declaration id and the execution's identity (a command's delivery id, or
 * `processor:<event id>`). The runtime sets it around each command and
 * processor delivery; a call's id is that execution plus its call site.
 */
export interface SatelliteProviderCallScope {
  readonly declaration: string;
  readonly execution: string;
}

const scopes = new AsyncLocalStorage<SatelliteProviderCallScope>();

/** Runs `body` with the provider calls it makes keyed to `scope`. */
export function runInSatelliteProviderCallScope<TResult>(scope: SatelliteProviderCallScope, body: () => TResult): TResult {
  return scopes.run(scope, body);
}

/** A call-first provider operation export, keyed `<module>#<export>` as the build bundles it; its input is its own. */
export type SatelliteProviderOperation = (call: ApplicationProviderOperationCall, input: never) => unknown;

export class SatelliteProviderOperationError extends Error {
  constructor(readonly code: 'SATELLITE_PROVIDER_OPERATION_NOT_BUNDLED', message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteProviderOperationError';
  }
}

/**
 * Installs the process's runtime for call-first provider operations
 * (`ReceiptPrinter.named('receipt').print(...)`): each runs here, in-process,
 * from the export the build bundled for it, with the call's id derived from
 * the current execution and the call site (`applicationCallSiteKey`). The
 * returned function uninstalls it.
 */
export function installSatelliteProviderOperationRuntime(operations: Readonly<Record<string, SatelliteProviderOperation>>): () => void {
  const runtime: ApplicationProviderOperationRuntime = {
    async invoke(invocation) {
      const key = `${invocation.operation.module}#${invocation.operation.export}`;
      const operation = operations[key];
      if (!operation) throw new SatelliteProviderOperationError('SATELLITE_PROVIDER_OPERATION_NOT_BUNDLED', `${invocation.provider.interface}.${invocation.member} (${key}) is not in this satellite's build.`);
      const scope = scopes.getStore();
      const id = scope
        ? applicationCallSiteKey({
            execution: scope.execution,
            callSite: applicationCallSiteId({
              declaration: scope.declaration,
              target: `${invocation.provider.interface}:${invocation.provider.name}`,
              member: invocation.member,
              ...(invocation.site !== undefined ? { site: invocation.site } : {}),
            }),
          })
        : undefined;
      // typecast: the input is what the token's typed method took, which is the export's own input type.
      return (operation as (call: ApplicationProviderOperationCall, input: unknown) => unknown)({ provider: invocation.provider, member: invocation.member, ...(id ? { id } : {}) }, invocation.input);
    },
  };
  return installApplicationProviderOperationRuntimeResolver(() => runtime);
}

/**
 * The framework migration steps for the tables of the host pieces a release
 * starts (`piece.migrations`), after the application's steps and framework
 * schema. They are part of the release's list, so a seeded store already has
 * them, and a release whose operations need no piece has none.
 */
export function satelliteHostMigrations(pieces: readonly { readonly piece: Pick<ApplicationProviderOperationHostPiece, 'id' | 'migrations'> }[]): readonly SatelliteMigration[] {
  return pieces.flatMap(({ piece }) => piece.migrations.map(migration => {
    const key = `${piece.id}/${migration.key}`;
    const sql = migration.statements.map(statement => `${statement.trimEnd()};`).join('\n');
    return Object.freeze({ kind: 'framework' as const, key, digest: `sha256:${createHash('sha256').update(`framework\0${key}\0${sql}`).digest('hex')}`, sql });
  }));
}
