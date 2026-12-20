// typecast-file-boundary: install rows are read back from the hub's own framework table and shaped as the registry's record.
import type { ApplicationSatelliteRelease } from '@archimancy/archimancy';
import { DurableCommandRejectedError } from '@archimancy/archimancy';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { JsonValue } from '@archimancy/core';
import type { SatelliteInstallPublicKey } from './install-certificate.js';
import type { SatelliteInstallRecord, SatelliteInstallRegistry } from './install-enrollment.js';
import type { SatelliteInstallGrant } from './install-request.js';
import type { SatelliteHubPrincipalAdmitter } from './hub-relay.js';
import { executeModelOperation, isModelOperationInputConflict, modelOperationReceipt } from './kernel.js';

/** The grant an install of a declared release holds: what its certificate claims. */
export function satelliteReleaseGrant(release: ApplicationSatelliteRelease): SatelliteInstallGrant {
  const mirror = release.grant.filter(entry => entry.use === 'mirror').map(entry => String(entry.target));
  return Object.freeze({
    emit: [...release.relay],
    pull: release.grant.filter(entry => entry.use === 'pull').flatMap(entry => [...(entry.target as readonly string[])]),
    ...(mirror.length > 0 ? { mirror } : {}),
    call: release.grant.filter(entry => entry.use === 'query' || entry.use === 'operation').map(entry => entry.member),
  });
}

/** `grantFor` of the hub's enrollments: a declared release's grant, `undefined` for any other. */
export function satelliteHubGrantFor(releases: readonly ApplicationSatelliteRelease[]): (satellite: string, release: string) => SatelliteInstallGrant | undefined {
  const grants = new Map(releases.map(release => [`${release.satellite}@${release.release}`, satelliteReleaseGrant(release)] as const));
  return (satellite, release) => grants.get(`${satellite}@${release}`);
}

/** The hub's scope keys: the trusted-context keys the releases scope installs by. */
export function satelliteHubScopeKeys(releases: readonly ApplicationSatelliteRelease[]): readonly string[] {
  return [...new Set(releases.flatMap(release => Object.values(release.scope).filter((key): key is string => typeof key === 'string')))];
}

/** Admits a framework actor acting for `causal`, as every satellite hub operation is admitted. */
export function satelliteHubFrameworkActor(admitPrincipal: SatelliteHubPrincipalAdmitter, id: string, role: string, causal: string, trustedContext: Readonly<Record<string, JsonValue>>) {
  return admitPrincipal({
    id, kind: 'service', roles: [role], authenticationMethod: `archimancy-framework-actor/${role}`, attributes: {}, causalPrincipalId: causal,
  }, trustedContext);
}

export interface SatelliteHubInstallRegistryOptions {
  readonly sql: ApplicationPostgresSql;
  readonly application: { readonly composition: object };
  /** The generated `satelliteHub` export: its `enroll` and `revoke` operations write the install. */
  readonly hub: { readonly enroll: object; readonly revoke: object };
  readonly admitPrincipal: SatelliteHubPrincipalAdmitter;
  readonly digestSecret: string;
}

export class SatelliteInstallExists extends Error {
  readonly code = 'SATELLITE_INSTALL_EXISTS';
  constructor(readonly install: string) {
    super(`SATELLITE_INSTALL_EXISTS: install ${install} is already enrolled.`);
    this.name = 'SatelliteInstallExists';
  }
}

function rowJson(value: unknown): Record<string, JsonValue> {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, JsonValue> : {};
}

/**
 * The hub's install registry over its `SatelliteInstall` model (design
 * 3.6.1): enrollment and revocation run the generated hub module's
 * operations, so each leaves its receipt; admission reads the row on every
 * request. The device flow's approval reaches `register` directly, so the
 * enrollment's receipt names the approving principal.
 */
export function createSatelliteHubInstallRegistry(options: SatelliteHubInstallRegistryOptions): SatelliteInstallRegistry {
  const run = async (operation: object, id: string, input: object, principal: Awaited<ReturnType<SatelliteHubPrincipalAdmitter>>, trustedContext: Readonly<Record<string, JsonValue>>) => {
    return modelOperationReceipt(await executeModelOperation(options.sql, {
      composition: options.application.composition, operation, input: { id, ...input }, principal,
      deliveryId: id, trustedContext, digestSecret: options.digestSecret,
    }));
  };
  return Object.freeze({
    async register(record: SatelliteInstallRecord) {
      const trustedContext = Object.freeze({ ...record.trustedContext, satellite: record.satellite, install: record.install });
      let receipt: ReturnType<typeof modelOperationReceipt>;
      try {
        receipt = await run(options.hub.enroll, `enrollment:${record.install}`, {
          install: record.install, satellite: record.satellite, release: record.release, labels: record.labels,
          timeZone: record.timeZone, operator: record.operator, trustedContext, keyThumbprint: record.keyThumbprint, key: record.key, approvedBy: record.approvedBy,
        }, await satelliteHubFrameworkActor(options.admitPrincipal, `satellite-enrollment:${record.satellite}`, 'satellite-enrollment', record.approvedBy, trustedContext), trustedContext);
      } catch (error) {
        // The same record again replays its enrollment; another key or claims for the id is refused.
        if (error instanceof DurableCommandRejectedError || isModelOperationInputConflict(error)) throw new SatelliteInstallExists(record.install);
        throw error;
      }
      if (receipt?.outcome === 'rejected') throw new SatelliteInstallExists(record.install);
    },
    async read(install: string) {
      const [row] = await options.sql.unsafe(`SELECT satellite, state, revoked_at, key_thumbprint, key, trusted_context, release, labels, time_zone, operator, approved_by
        FROM archimancy_satellite_installs WHERE id = $1`, [install]);
      if (!row) return undefined;
      const revokedAt = row.revoked_at instanceof Date ? row.revoked_at.toISOString() : row.revoked_at ? String(row.revoked_at) : undefined;
      return Object.freeze({
        install, satellite: String(row.satellite), state: row.state === 'active' ? 'active' as const : 'revoked' as const,
        ...(revokedAt ? { revokedAt } : {}),
        keyThumbprint: String(row.key_thumbprint), key: rowJson(row.key) as unknown as SatelliteInstallPublicKey,
        trustedContext: rowJson(row.trusted_context), release: String(row.release),
        labels: rowJson(row.labels) as Record<string, string>, timeZone: String(row.time_zone),
        operator: rowJson(row.operator) as unknown as SatelliteInstallRecord['operator'],
        approvedBy: String(row.approved_by),
      });
    },
    async updateRelease(install: string, release: string) {
      // The release is bookkeeping for the next certificate: the hub checked it declares it, and the grant comes from it.
      await options.sql.unsafe("UPDATE archimancy_satellite_installs SET release = $2 WHERE id = $1 AND state = 'active'", [install, release]);
    },
    async revoke(install: string) {
      const trustedContext = Object.freeze({ install });
      await run(options.hub.revoke, `revocation:${install}`, { install },
        await satelliteHubFrameworkActor(options.admitPrincipal, 'satellite-revocation', 'satellite-revocation', 'archimancy-satellite-enrollments', trustedContext), trustedContext);
    },
  });
}
