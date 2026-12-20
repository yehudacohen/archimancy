// typecast-file-boundary: the generated hub module is imported at run time and typed by this harness's own interface.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ApplicationSatelliteHandle, type ApplicationSatelliteRelease, applicationGraphFor } from '@archimancy/archimancy';
import { type ApplicationOAuthClient, applicationOAuthDeviceCodeGrantType, createApplicationOAuthDeviceAuthorizationRuntime } from '@archimancy/identity';
import {
  createPostgresOAuthDeviceAuthorizationStore, createPostgresSatelliteNonceStore, createSatelliteEnrollments, createSatelliteInstallVerifier, enrollSatelliteInstall, generateSatelliteKeyPair,
  type SatelliteEnrollments, type SatelliteInstallGrant, type SatelliteInstallRegistry, satelliteDeviceAuthorizationPostgresSchemaStatements, satelliteEnrollmentScope, satelliteNoncePostgresSchemaStatements,
} from '@archimancy/runtime-satellite';
import { createSatelliteHubInstallRegistry, createSatelliteHubServer, satelliteHubGrantFor, satelliteHubScopeKeys, type SatelliteHubServer, type SatelliteHubServerOptions } from '@archimancy/runtime-satellite/hub-server';
import { openPgliteSatelliteStore } from '@archimancy/runtime-satellite/pglite';
import { createMemorySatelliteCredentialStore } from '@archimancy/runtime-satellite/testing';
import { expect } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationMigrationStepList, frameworkMigrationSql, sha256 } from '../src/application-migrations/script.js';
import { prepareApplicationSatellites } from '../src/application-satellites/index.js';

/**
 * A real hub for satellite tests: the neutral fixture's generated hub module
 * on PGlite, with the production install identity (satellite CA, install
 * registry over the hub's models, Postgres nonces, the device grant) and the
 * hub's satellite server. One clock drives the hub and the installers.
 */
export const satelliteHubFixture = fileURLToPath(new URL('./fixtures/satellite-hub/', import.meta.url));
export const satelliteHubDigestSecret = 'neutral-hub-context-digest-secret-0001';
export const satelliteHubOperator = Object.freeze({ id: 'operator-1', kind: 'human', role: 'field-operator' });

/** The installer's public OAuth client, allowed the device grant and the enrollment scope. */
const installerClient: ApplicationOAuthClient = {
  apiVersion: 'archimancy.oauth/v1alpha1', id: 'satellite-installer', type: 'public', redirectUris: [],
  allowedScopes: [satelliteEnrollmentScope], allowedResources: [], allowedAudience: [], grantTypes: [applicationOAuthDeviceCodeGrantType],
  requirePkce: false, state: 'active', revision: '1',
};

export interface GeneratedSatelliteHub {
  readonly application: { readonly composition: object; satellite(name: string): ApplicationSatelliteHandle };
  readonly satelliteHub: { readonly enroll: object; readonly revoke: object; readonly relay: object; readonly decideQuarantined: object };
  readonly satelliteReleases: readonly ApplicationSatelliteRelease[];
  readonly ApplyReading: { readonly source: never; readonly handler: never };
  readonly IssueVisit: object;
  readonly appliedReadings: { readonly payload: object; readonly source: unknown; readonly workspaceId?: unknown }[];
  readonly satelliteRelayable: readonly never[];
  readonly satellitePredicates: Readonly<Record<string, Readonly<Record<string, never>>>>;
}

/** Another hub project with satellites: its root, the satellite enrolled, and the trusted-context scope installs are approved for. */
export interface SatelliteHubFixtureOptions {
  readonly fixture: string;
  readonly satellite: string;
  readonly scope: Readonly<Record<string, string>>;
  /** The hub operator who approves installs and operates them. */
  readonly operator: { readonly id: string; readonly kind: string; readonly role: string };
}

type Rows = readonly Record<string, unknown>[];
type Store = Awaited<ReturnType<typeof openPgliteSatelliteStore>>;

export async function admitSatelliteHubPrincipal(principal: { readonly id: string; readonly kind: 'service'; readonly roles: readonly string[]; readonly authenticationMethod: string; readonly causalPrincipalId?: string }) {
  return { ...testApplicationPrincipal(principal.id), kind: principal.kind, roles: principal.roles, authenticationMethod: principal.authenticationMethod, ...(principal.causalPrincipalId ? { causalPrincipalId: principal.causalPrincipalId } : {}) };
}

export interface SatelliteHubUnderTest {
  readonly hub: GeneratedSatelliteHub;
  readonly store: Store;
  readonly server: SatelliteHubServer;
  readonly enrollments: SatelliteEnrollments;
  readonly installs: SatelliteInstallRegistry;
  readonly release: string;
  readonly clock: { at: number };
  now(): Date;
  query(text: string, parameters?: unknown[]): Promise<Rows>;
  /** Runs a hub operation as a hub operator, under the given trusted context. */
  hubOperation(operation: object, input: object, scope: Record<string, string>): Promise<void>;
  /**
   * Enrolls one install through the device flow, approved by `admin-1` for
   * the fixture's scope (`workspaceId` overrides its workspace). `grant`
   * narrows what the CA writes into the certificate.
   */
  enroll(options?: { readonly workspaceId?: string; readonly grant?: (grant: SatelliteInstallGrant) => SatelliteInstallGrant }): Promise<{
    readonly install: string;
    readonly identity: Awaited<ReturnType<typeof enrollSatelliteInstall>>;
    readonly credentials: ReturnType<typeof createMemorySatelliteCredentialStore>;
  }>;
  close(): Promise<void>;
}

export async function startSatelliteHubUnderTest(
  options: SatelliteHubFixtureOptions = { fixture: satelliteHubFixture, satellite: 'field', scope: { workspaceId: 'ws-1' }, operator: satelliteHubOperator },
  serving: Pick<SatelliteHubServerOptions, 'queries'> = {},
): Promise<SatelliteHubUnderTest> {
  const { fixture, operator } = options;
  const prepared = prepareApplicationSatellites({ entrypoint: join(fixture, 'src/index.ts') });
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
  // static-import-exception: generated modules exist only after the harness prepares them.
  const hub = await import(prepared.entrypoint) as GeneratedSatelliteHub;
  const graph = applicationGraphFor(hub.application.composition);
  const framework = frameworkMigrationSql((graph?.nodes ?? []).filter(node => node.kind === 'model') as never);
  // The framework migration creates the nonce and device-grant tables exactly as runtime-satellite declares them.
  for (const statement of satelliteNoncePostgresSchemaStatements) expect(framework).toContain(statement);
  for (const statement of satelliteDeviceAuthorizationPostgresSchemaStatements) expect(framework).toContain(statement);
  const hubSql = await readFile(join(fixture, 'migrations/0000_hub.sql'), 'utf8');
  const store = await openPgliteSatelliteStore({
    migrations: applicationMigrationStepList([{ key: '0000_hub.sql', sql: hubSql, digest: sha256(hubSql) }], framework, sha256(`framework\0${framework}`)),
  });
  const clock = { at: Date.now() };
  const now = () => new Date(clock.at);
  const ca = generateSatelliteKeyPair();
  const installs = createSatelliteHubInstallRegistry({ sql: store.sql, application: hub.application, hub: hub.satelliteHub, admitPrincipal: admitSatelliteHubPrincipal as never, digestSecret: satelliteHubDigestSecret });
  const nonces = createPostgresSatelliteNonceStore({ sql: store.sql });
  const devices = createApplicationOAuthDeviceAuthorizationRuntime({
    store: createPostgresOAuthDeviceAuthorizationStore({ sql: store.sql, now }),
    clock: now,
  });
  const grantFor = satelliteHubGrantFor(hub.satelliteReleases);
  const enrollmentsWith = (grant: (base: SatelliteInstallGrant) => SatelliteInstallGrant) => createSatelliteEnrollments({
    devices, client: installerClient, authority: { keyId: 'ca-1', privateKey: ca.privateKey }, installs, nonces,
    roles: { holds: async held => held.id === operator.id && held.role === operator.role },
    scopeKeys: satelliteHubScopeKeys(hub.satelliteReleases),
    grantFor: (satellite, release) => {
      const base = grantFor(satellite, release);
      return base && grant(base);
    },
    now,
  });
  const enrollments = enrollmentsWith(grant => grant);
  const server = createSatelliteHubServer({
    sql: store.sql, application: hub.application, hub: hub.satelliteHub, releases: hub.satelliteReleases,
    // static-import-exception: generated modules exist only after the harness prepares them.
    members: await import(join(fixture, 'src/members.ts')) as Record<string, unknown>,
    relayable: hub.satelliteRelayable,
    predicates: hub.satellitePredicates,
    verifyInstallRequest: createSatelliteInstallVerifier({ authorities: new Map([['ca-1', ca.publicKey]]), installs, nonces, now }),
    enrollments,
    admitPrincipal: admitSatelliteHubPrincipal as never,
    digestSecret: satelliteHubDigestSecret,
    now,
    ...serving,
  });
  const release = hub.satelliteReleases.find(candidate => candidate.satellite === options.satellite)?.release ?? '';
  const query = (text: string, parameters: unknown[] = []) => store.sql.unsafe(text, parameters) as Promise<Rows>;
  return {
    hub, store, server, enrollments, installs, release, clock, now, query,
    async hubOperation(operation, input, scope) {
      // static-import-exception: the kernel is the runtime the hub's operations run on.
      const { executeModelOperation } = await import('../../runtime-satellite/src/kernel.js');
      await executeModelOperation(store.sql, {
        composition: hub.application.composition, operation, input, principal: testApplicationPrincipal('hub-operator'),
        deliveryId: `hub:${JSON.stringify(input)}`, trustedContext: scope, digestSecret: satelliteHubDigestSecret,
      });
    },
    async enroll(enrollment = {}) {
      const scope = { ...options.scope, ...(enrollment.workspaceId ? { workspaceId: enrollment.workspaceId } : {}) };
      const workspaceId = scope.workspaceId ?? '';
      const through = enrollment.grant ? enrollmentsWith(enrollment.grant) : enrollments;
      const credentials = createMemorySatelliteCredentialStore({});
      const identity = await enrollSatelliteInstall({
        satellite: options.satellite, credentials, channel: through,
        onUserCode: async ({ userCode }) => {
          await through.approve({ userCode, release, scope, operator, timeZone: 'UTC', approvedBy: { id: 'admin-1', trustedContext: { workspaceId } } });
        },
        sleep: async milliseconds => { clock.at += milliseconds; },
      });
      return { install: identity.install, identity, credentials };
    },
    async close() {
      server.close();
      await store.close();
    },
  };
}
