// typecast-file-boundary: durable authority state is validated and normalized before PostgreSQL/JSON records are restored to canonical grant contracts.
import { createHash, randomUUID } from 'node:crypto';
import type {
  ApplicationAnonymousIntakePrincipal,
  ApplicationAnonymousQueryPrincipal,
  ApplicationApprovalRecord,
  ApplicationAuditEvent,
  ApplicationAuthorityRevisionId,
  ApplicationAuthorizationReceipt,
  ApplicationDelegationRecord,
  ApplicationGrantRecord,
  ApplicationGrantRequestRecord,
  ApplicationGrantReservation,
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationOperationId,
  ApplicationOperationTransport,
  ApplicationOutcomeDefinition,
  ApplicationPermissionRecord,
  ApplicationPrincipal,
  ApplicationPriorRevisionAuthority,
  ApplicationRevocationTombstone,
  ApplicationRoleAssignmentRecord,
  ApplicationRoleRecord,
  ApplicationScopeExpression,
  ApplicationStaticAuthorityManifest,
  ApplicationStaticRoleBootstrapDefinition,
} from '@archimancy/core';
import {
  applicationAnonymousIntakeAuthenticationMethod,
  applicationAnonymousIntakeIssuer,
  canonicalJsonV1String,
  intersectApplicationScopes,
  isApplicationAnonymousIntakePrincipal,
  normalizeApplicationScope,
  validateApplicationScope,
} from '@archimancy/core';
import { compareApplicationOperationCatalogs } from './catalog.js';
import { isAnonymousIntakeOperation } from './operation-contract-identity.js';

export interface ApplicationAuthoritySnapshot {
  readonly revision: ApplicationAuthorityRevisionId;
  readonly permissions: readonly ApplicationPermissionRecord[];
  readonly roles: readonly ApplicationRoleRecord[];
  readonly roleAssignments?: readonly ApplicationRoleAssignmentRecord[];
  readonly grants: readonly ApplicationGrantRecord[];
  readonly delegations: readonly ApplicationDelegationRecord[];
  readonly requests: readonly ApplicationGrantRequestRecord[];
  readonly approvals: readonly ApplicationApprovalRecord[];
  readonly outcomes: readonly ApplicationOutcomeDefinition[];
  readonly reservations: readonly ApplicationGrantReservation[];
  readonly tombstones: readonly ApplicationRevocationTombstone[];
}

export interface ApplicationAuthorityRepository {
  snapshot(): Promise<ApplicationAuthoritySnapshot>;
  /** Optional lightweight 1-row revision lookup without scanning authority records. */
  currentRevision?(): Promise<ApplicationAuthorityRevisionId>;
  putPermission(record: ApplicationPermissionRecord): Promise<void>;
  putRole(record: ApplicationRoleRecord): Promise<void>;
  putRoleAssignment?(record: ApplicationRoleAssignmentRecord): Promise<void>;
  putGrant(record: ApplicationGrantRecord): Promise<void>;
  putDelegation(record: ApplicationDelegationRecord): Promise<void>;
  putRequest(record: ApplicationGrantRequestRecord): Promise<void>;
  putApproval(record: ApplicationApprovalRecord): Promise<void>;
  putOutcome(record: ApplicationOutcomeDefinition): Promise<void>;
  putReservation(record: ApplicationGrantReservation): Promise<void>;
  putTombstone(record: ApplicationRevocationTombstone): Promise<void>;
  putCatalogReference?(
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
    operationIds?: readonly ApplicationOperationId[],
  ): Promise<void>;
  removeCatalogReference?(
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
  ): Promise<void>;
  appendAudit(event: ApplicationAuditEvent): Promise<void>;
  /** Optional same-lock single-writer preparation, with followers reading outside transactions. */
  preparationTransaction?<T>(ready: () => Promise<T | undefined>, work: () => Promise<T>): Promise<T>;
  /** Optional pure read-only snapshot transaction without advisory locks, revision initialization, or writes. */
  readOnlyTransaction?<T>(work: () => Promise<T>): Promise<T>;
  transaction<T>(work: () => Promise<T>): Promise<T>;
}

export interface ApplicationAuthorizationRequest {
  readonly authorizationUse?: 'invoke' | 'result-read';
  readonly application: string;
  readonly catalog: ApplicationOperationCatalog;
  readonly operation: ApplicationOperationDescriptor;
  readonly principal: ApplicationPrincipal;
  readonly target: ApplicationScopeExpression;
  readonly scopeEvidence?: readonly ApplicationScopeExpression[];
  readonly audience: string;
  readonly transport: ApplicationOperationTransport;
  readonly inputDigest: string;
  readonly trustedContextDigest: string;
  readonly idempotencyKey?: string;
  readonly commandId?: string;
  readonly targetDigest?: string;
  /** Normalized result of an explicitly declared application-policy hook. */
  readonly applicationPolicyAllowed?: boolean;
}

export type ApplicationAuthorizationResult =
  | {
    readonly allowed: true;
    readonly receipt: ApplicationAuthorizationReceipt;
    readonly reservation?: ApplicationGrantReservation;
  }
  | {
    readonly allowed: false;
    readonly code: ApplicationAuthorizationDenialCode;
    readonly message: string;
  };

export interface ApplicationAuthorityManifest {
  readonly revision: string;
  readonly permissions: readonly ApplicationPermissionRecord[];
  readonly roles: readonly ApplicationRoleRecord[];
  readonly grants: readonly ApplicationGrantRecord[];
}

export interface ApplicationGrantDecision {
  readonly approval: ApplicationApprovalRecord;
  readonly grant?: ApplicationGrantRecord;
}

export interface ApplicationRoleBootstrapRequest {
  readonly id: string;
  readonly roleId: string;
  readonly identity: ApplicationIdentityReference;
  readonly issuedBy: ApplicationIdentityReference;
  readonly reason: string;
}

export interface ApplicationBreakGlassRoleRequest
  extends ApplicationRoleBootstrapRequest {
  readonly expiresAt: string;
  readonly acknowledgement: string;
}

export type ApplicationAuthorizationDenialCode =
  | 'AUTHORIZATION_CATALOG_INACTIVE'
  | 'AUTHORIZATION_OPERATION_UNCLASSIFIED'
  | 'AUTHORIZATION_OPERATION_MISMATCH'
  | 'AUTHORIZATION_CONTEXT_MISMATCH'
  | 'AUTHORIZATION_AUDIENCE_DENIED'
  | 'AUTHORIZATION_TRANSPORT_DENIED'
  | 'AUTHORIZATION_POLICY_DENIED'
  | 'AUTHORIZATION_NO_GRANT'
  | 'AUTHORIZATION_SCOPE_EMPTY'
  | 'AUTHORIZATION_GRANT_EXHAUSTED'
  | 'AUTHORIZATION_GRANT_REVOKED'
  | 'AUTHORIZATION_GRANT_EXPIRED';

export class ApplicationAuthorityService {
  readonly #repository: ApplicationAuthorityRepository;
  readonly #now: () => Date;
  readonly #id: () => string;
  readonly #readOnly: boolean;

  constructor(
    repository: ApplicationAuthorityRepository,
    options: { readonly now?: () => Date; readonly id?: () => string; readonly readOnly?: boolean } = {},
  ) {
    this.#repository = repository;
    this.#now = options.now ?? (() => new Date());
    this.#id = options.id ?? randomUUID;
    this.#readOnly = options.readOnly === true;
  }

  async reconcileApplicationPermissions(
    manifestRevision: string,
    desired: readonly ApplicationPermissionRecord[],
  ): Promise<readonly ApplicationPermissionRecord[]> {
    return this.#repository.transaction(async () => {
      const current = await this.#repository.snapshot();
      const existingById = new Map(current.permissions.map((permission) => [permission.id, permission]));
      const desiredById = new Map(desired.map((permission) => [permission.id, permission]));
      const toPut: ApplicationPermissionRecord[] = [];
      for (const permission of desired) {
        assertAuthorityRecordOrigin(permission.origin, 'application', permission.id);
        assertAuthorityCatalogRevision(permission.catalogRevision, permission.id);
        if (permission.manifestRevision !== manifestRevision) {
          throw new ApplicationAuthorityError('AUTHORITY_MANIFEST_REVISION_MISMATCH', `Permission ${permission.id} does not carry manifest revision ${manifestRevision}.`);
        }
        const existing = existingById.get(permission.id);
        if (existing?.origin === 'runtime') {
          throw new ApplicationAuthorityError('AUTHORITY_ORIGIN_CONFLICT', `Application permission ${permission.id} cannot shadow a runtime permission.`);
        }
        assertAuthorizationUse(permission.authorizationUse);
        validateScopeOrThrow(permission.scope, `permissions.${permission.id}.scope`);
        if (!existing || stableJson(existing) !== stableJson(permission)) {
          toPut.push(permission);
          existingById.set(permission.id, permission);
        }
      }
      const retiredAt = this.#now().toISOString();
      for (const permission of current.permissions) {
        if (permission.origin !== 'application' || permission.retiredAt || desiredById.has(permission.id)) continue;
        toPut.push({ ...permission, retiredAt });
      }
      if (toPut.length === 0) {
        return current.permissions.filter((permission) => permission.origin === 'application');
      }
      for (const permission of toPut) {
        await this.#repository.putPermission(permission);
      }
      return (await this.#repository.snapshot()).permissions.filter((permission) => permission.origin === 'application');
    });
  }

  async createRuntimePermission(
    record: ApplicationPermissionRecord,
  ): Promise<ApplicationPermissionRecord> {
    return this.#repository.transaction(async () => {
      assertAuthorityRecordOrigin(record.origin, 'runtime', record.id);
      assertAuthorityCatalogRevision(record.catalogRevision, record.id);
      validateScopeOrThrow(record.scope, `permissions.${record.id}.scope`);
      const existing = (await this.#repository.snapshot()).permissions.find((candidate) => candidate.id === record.id);
      if (existing) {
        throw new ApplicationAuthorityError('AUTHORITY_ORIGIN_CONFLICT', `Permission ${record.id} already exists and cannot be overwritten.`);
      }
      await this.#repository.putPermission(record);
      return record;
    });
  }

  async createRuntimeRole(record: ApplicationRoleRecord): Promise<ApplicationRoleRecord> {
    return this.#repository.transaction(async () => {
      assertAuthorityRecordOrigin(record.origin, 'runtime', record.id);
      const state = await this.#repository.snapshot();
      if (state.roles.some((candidate) => candidate.id === record.id)) {
        throw new ApplicationAuthorityError('AUTHORITY_ORIGIN_CONFLICT', `Role ${record.id} already exists and cannot be overwritten.`);
      }
      const missing = record.permissionIds.filter((permissionId) =>
        !state.permissions.some((permission) => permission.id === permissionId && !permission.retiredAt));
      if (missing.length > 0) {
        throw new ApplicationAuthorityError('AUTHORITY_PERMISSION_UNAVAILABLE', `Role ${record.id} references unavailable permissions: ${missing.join(', ')}.`);
      }
      await this.#repository.putRole(record);
      await this.#audit('role.created', state.revision, {
        details: { roleId: record.id, permissionIds: [...record.permissionIds] },
      });
      return record;
    });
  }

  async reconcileApplicationAuthority(manifest: ApplicationAuthorityManifest): Promise<ApplicationAuthoritySnapshot> {
    const readPrepared = async (): Promise<ApplicationAuthoritySnapshot | undefined> => {
      const current = await this.#repository.snapshot();
      try {
        const plan = this.#planAuthorityReconciliation(current, manifest, [], this.#now().toISOString());
        return plan.hasChanges ? undefined : current;
      } catch (cause) {
        if (cause instanceof ApplicationAuthorityError) return undefined;
        throw cause;
      }
    };
    const work = async (): Promise<ApplicationAuthoritySnapshot> => {
      const current = await this.#repository.snapshot();
      const plan = this.#planAuthorityReconciliation(current, manifest, [], this.#now().toISOString());
      if (!plan.hasChanges) return current;
      await this.#applyAuthorityReconciliationPlan(plan);
      return this.#repository.snapshot();
    };
    return prepareAuthority(this.#repository, readPrepared, work);
  }

  /**
   * Reconciles the application's declared authority to `catalogRevision`. A permission or grant already in force on
   * another live revision (`liveCatalogRevisions`, the active and draining catalogs) keeps that revision's authority,
   * narrowed by this declaration, until its catalog retires; a declaration that drops it ends it everywhere.
   */
  async reconcileStaticAuthorityManifest(
    manifest: ApplicationStaticAuthorityManifest,
    catalogRevision: string,
    liveCatalogRevisions: readonly string[],
  ): Promise<ApplicationAuthoritySnapshot> {
    const live = new Set(liveCatalogRevisions);
    const identities = new Map(manifest.identities.map((identity) => [identity.id, identity]));
    if (identities.size !== manifest.identities.length) {
      throw new ApplicationAuthorityError(
        'AUTHORITY_MANIFEST_IDENTITY_CONFLICT',
        `Static authority manifest ${manifest.revision} contains duplicate identity references.`,
      );
    }
    for (const definition of manifest.grants) {
      if (!identities.has(definition.identity.id) || !identities.has(definition.issuedBy.id)) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_MANIFEST_IDENTITY_CONFLICT',
          `Static grant ${definition.id} references an identity not declared by manifest ${manifest.revision}.`,
        );
      }
    }
    const materialize = (current: ApplicationAuthoritySnapshot, now: string): ApplicationAuthorityManifest => {
      const existingPermissions = new Map(current.permissions.map((candidate) => [candidate.id, candidate]));
      const existingRoles = new Map(current.roles.map((candidate) => [candidate.id, candidate]));
      const existingGrants = new Map(current.grants.map((candidate) => [candidate.id, candidate]));
      const permissions: ApplicationPermissionRecord[] = manifest.permissions.map((definition): ApplicationPermissionRecord => ({
        apiVersion: 'archimancy.permission/v1alpha1',
        id: definition.id,
        name: definition.name,
        origin: 'application',
        manifestRevision: manifest.revision,
        catalogRevision,
        operationIds: definition.operationIds,
        ...(definition.authorizationUse === undefined ? {} : { authorizationUse: definition.authorizationUse }),
        scope: definition.scope,
        ...(definition.transports ? { transports: definition.transports } : {}),
        ...(definition.audiences ? { audiences: definition.audiences } : {}),
        grantable: definition.grantable,
        ...(definition.lifecycleOwner ? { lifecycleOwner: definition.lifecycleOwner } : {}),
        createdAt: existingPermissions.get(definition.id)?.createdAt ?? now,
      })).map((permission) => {
        const existing = existingPermissions.get(permission.id);
        return withPriorRevisions(permission, carriedPriorRevisions(
          existing?.origin === 'application' ? { ...existing, inForce: !existing.retiredAt } : undefined,
          permission, live));
      });
      const roles: ApplicationRoleRecord[] = manifest.roles.map((definition) => ({
        apiVersion: 'archimancy.role/v1alpha1',
        id: definition.id,
        name: definition.name,
        origin: 'application',
        permissionIds: definition.permissionIds,
        ...(definition.lifecycleOwner ? { lifecycleOwner: definition.lifecycleOwner } : {}),
        createdAt: existingRoles.get(definition.id)?.createdAt ?? now,
      }));
      const grants: ApplicationGrantRecord[] = manifest.grants.map((definition) => {
        const existingGrant = existingGrants.get(definition.id);
        const declared: ApplicationGrantRecord = {
          apiVersion: 'archimancy.grant/v1alpha1',
          id: definition.id,
          origin: 'application',
          identity: definition.identity,
          ...(definition.permissionId ? { permissionId: definition.permissionId } : {}),
          operationIds: definition.operationIds,
          ...(definition.authorizationUse === undefined ? {} : { authorizationUse: definition.authorizationUse }),
          scope: definition.scope,
          ...(definition.audiences ? { audiences: definition.audiences } : {}),
          ...(definition.transports ? { transports: definition.transports } : {}),
          issuedBy: definition.issuedBy,
          ...(definition.canGrant ? { canGrant: true } : {}),
          ...(definition.lifecycleOwner ? { lifecycleOwner: definition.lifecycleOwner } : {}),
          ...(definition.reason ? { reason: definition.reason } : {}),
          ...(definition.maximumUses !== undefined ? { maximumUses: definition.maximumUses } : {}),
          ...(definition.expiresAt ? { expiresAt: definition.expiresAt } : {}),
          ...(definition.outcomeId ? { outcomeId: definition.outcomeId } : {}),
          catalogRevision,
          authorityRevision: existingGrant?.authorityRevision ?? current.revision,
          createdAt: existingGrant?.createdAt ?? now,
        };
        return withPriorRevisions(declared, carriedPriorRevisions(
          existingGrant?.origin === 'application' ? { ...existingGrant, inForce: !existingGrant.revokedAt } : undefined,
          declared, live));
      });
      return {
        revision: manifest.revision,
        permissions,
        roles,
        grants,
      };
    };
    const readPrepared = async (): Promise<ApplicationAuthoritySnapshot | undefined> => {
      const current = await this.#repository.snapshot();
      const now = this.#now().toISOString();
      try {
        const plan = this.#planAuthorityReconciliation(current, materialize(current, now), manifest.outcomes, now);
        return plan.hasChanges ? undefined : current;
      } catch (cause) {
        if (cause instanceof ApplicationAuthorityError) return undefined;
        throw cause;
      }
    };
    const work = async (): Promise<ApplicationAuthoritySnapshot> => {
      const current = await this.#repository.snapshot();
      const now = this.#now().toISOString();
      const plan = this.#planAuthorityReconciliation(current, materialize(current, now), manifest.outcomes, now);
      if (!plan.hasChanges) return current;
      await this.#applyAuthorityReconciliationPlan(plan);
      return this.#repository.snapshot();
    };
    return prepareAuthority(this.#repository, readPrepared, work);
  }

  #planAuthorityReconciliation(
    current: ApplicationAuthoritySnapshot,
    manifest: ApplicationAuthorityManifest,
    outcomes: readonly ApplicationOutcomeDefinition[],
    now: string,
  ): AuthorityReconciliationPlan {
    const currentPermissionsById = new Map(current.permissions.map((record) => [record.id, record]));
    const workingPermissions = new Map(currentPermissionsById);
    const workingRoles = new Map(current.roles.map((record) => [record.id, record]));
    const workingGrants = new Map(current.grants.map((record) => [record.id, record]));
    const workingOutcomes = new Map(current.outcomes.map((record) => [record.id, record]));
    const delegationsById = new Map(current.delegations.map((record) => [record.id, record]));

    const outcomesToPut: ApplicationOutcomeDefinition[] = [];
    for (const outcome of outcomes) {
      const existing = workingOutcomes.get(outcome.id);
      if (existing && stableJson(existing) !== stableJson(outcome)) {
        throw new ApplicationAuthorityError('AUTHORITY_OUTCOME_CONFLICT', `Outcome ${outcome.id} already exists with different semantics.`);
      }
      validateScopeOrThrow(outcome.predicate, `outcomes.${outcome.id}.predicate`);
      if (!existing) {
        outcomesToPut.push(outcome);
        workingOutcomes.set(outcome.id, outcome);
      }
    }

    const desiredPermissionIds = new Set(manifest.permissions.map((record) => record.id));
    const desiredRoleIds = new Set(manifest.roles.map((record) => record.id));
    const desiredGrantIds = new Set(manifest.grants.map((record) => record.id));

    const permissionsToPut: ApplicationPermissionRecord[] = [];
    for (const permission of manifest.permissions) {
      assertAuthorityRecordOrigin(permission.origin, 'application', permission.id);
      assertAuthorityCatalogRevision(permission.catalogRevision, permission.id);
      if (permission.manifestRevision !== manifest.revision) {
        throw new ApplicationAuthorityError('AUTHORITY_MANIFEST_REVISION_MISMATCH', `Permission ${permission.id} does not carry manifest revision ${manifest.revision}.`);
      }
      assertAuthorizationUse(permission.authorizationUse);
      validateScopeOrThrow(permission.scope, `permissions.${permission.id}.scope`);
      const existing = workingPermissions.get(permission.id);
      if (existing?.origin === 'runtime') {
        throw new ApplicationAuthorityError('AUTHORITY_ORIGIN_CONFLICT', `Application permission ${permission.id} cannot shadow a runtime permission.`);
      }
      if (!existing || stableJson(existing) !== stableJson(permission)) {
        permissionsToPut.push(permission);
        workingPermissions.set(permission.id, permission);
      }
    }

    const rolesToPut: ApplicationRoleRecord[] = [];
    const expandedRolePairs: { readonly previous: ApplicationRoleRecord; readonly next: ApplicationRoleRecord }[] = [];
    for (const role of manifest.roles) {
      assertAuthorityRecordOrigin(role.origin, 'application', role.id);
      const existing = workingRoles.get(role.id);
      if (existing?.origin === 'runtime') {
        throw new ApplicationAuthorityError('AUTHORITY_ORIGIN_CONFLICT', `Application role ${role.id} cannot shadow a runtime role.`);
      }
      const unavailable = role.permissionIds.filter((permissionId) => {
        if (desiredPermissionIds.has(permissionId)) return false;
        const currentPermission = currentPermissionsById.get(permissionId);
        return !currentPermission || Boolean(currentPermission.retiredAt);
      });
      if (unavailable.length > 0) {
        throw new ApplicationAuthorityError('AUTHORITY_PERMISSION_UNAVAILABLE', `Role ${role.id} references unavailable permissions: ${unavailable.join(', ')}.`);
      }
      if (!existing || stableJson(existing) !== stableJson(role)) {
        rolesToPut.push(role);
        workingRoles.set(role.id, role);
        if (existing && !existing.retiredAt && existing.permissionIds.length > 0) {
          expandedRolePairs.push({ previous: existing, next: role });
        }
      }
    }

    const grantValidationIndex: AuthoritySnapshotIndex = {
      permissionsById: workingPermissions,
      delegationsById,
      outcomesById: workingOutcomes,
    };
    const grantsToPut: { readonly record: ApplicationGrantRecord; readonly previous: ApplicationGrantRecord | null }[] = [];
    for (const grant of manifest.grants) {
      assertAuthorityRecordOrigin(grant.origin, 'application', grant.id);
      const existing = workingGrants.get(grant.id);
      if (existing?.origin === 'runtime') {
        throw new ApplicationAuthorityError('AUTHORITY_ORIGIN_CONFLICT', `Application grant ${grant.id} cannot shadow a runtime grant.`);
      }
      this.#validateGrant(grant, current, { requireGrantablePermission: false }, grantValidationIndex);
      if (!existing || stableJson(existing) !== stableJson(grant)) {
        grantsToPut.push({ record: grant, previous: existing ?? null });
        workingGrants.set(grant.id, grant);
      }
    }

    const expandedRoleGrants: { readonly record: ApplicationGrantRecord; readonly roleId: string }[] = [];
    const nowDate = new Date(now);
    for (const { previous, next } of expandedRolePairs) {
      const previousPermissionIds = new Set(previous.permissionIds);
      const addedPermissionIds = [...new Set(next.permissionIds)].filter(
        (permissionId) => !previousPermissionIds.has(permissionId),
      );
      if (addedPermissionIds.length === 0) continue;
      const lifecycleOwner = applicationRoleBootstrapOwner(next.id);
      const historicalLeaseGrants = current.grants.filter(
        (grant) => grant.lifecycleOwner === lifecycleOwner,
      );
      if (historicalLeaseGrants.length === 0) continue;
      // Group strictly by canonical (kind, issuer, subject) identity tuple.
      const grantsByHolder = new Map<string, ApplicationGrantRecord[]>();
      for (const grant of historicalLeaseGrants) {
        if (!grant.identity.issuer.trim() || !grant.identity.subject.trim()) continue;
        const holderKey = `${grant.identity.kind}\0${grant.identity.issuer}\0${grant.identity.subject}`;
        const bucket = grantsByHolder.get(holderKey) ?? [];
        bucket.push(grant);
        grantsByHolder.set(holderKey, bucket);
      }
      for (const holderGrants of grantsByHolder.values()) {
        // Holders backed by a first-class active RoleAssignment resolve current
        // role permissions dynamically and never need N copied grant rows.
        const firstGrant = holderGrants[0];
        if (firstGrant && activeRoleAssignmentForRole(current, next.id, firstGrant.identity, nowDate)) {
          continue;
        }
        // Any manually revoked or expired lease grant (no retiredAt) disqualifies
        // automatic expansion so revoked/partially revoked operators are never
        // resurrected or escalated.
        const manuallyClosed = holderGrants.some(
          (grant) => !grant.retiredAt && (Boolean(grant.revokedAt) || isExpired(grant.expiresAt, nowDate)),
        );
        if (manuallyClosed) continue;
        const activeHolderGrants = holderGrants
          .filter((grant) => !grant.revokedAt && !isExpired(grant.expiresAt, nowDate))
          .sort((left, right) => left.id.localeCompare(right.id));
        const activePermissionIds = new Set(
          activeHolderGrants.flatMap((grant) => grant.permissionId ? [grant.permissionId] : []),
        );
        if (!previous.permissionIds.every((permissionId) => activePermissionIds.has(permissionId))) {
          continue;
        }
        const template = activeHolderGrants[0];
        if (!template) continue;
        const allMatchPermissionScope = activeHolderGrants.every((grant) => {
          const priorPermission = grant.permissionId ? currentPermissionsById.get(grant.permissionId) : undefined;
          return priorPermission !== undefined && stableJson(grant.scope) === stableJson(priorPermission.scope);
        });
        const commonScopeKey = new Set(activeHolderGrants.map((grant) => stableJson(grant.scope)));
        if (!allMatchPermissionScope && commonScopeKey.size !== 1) continue;
        const idPrefixes = new Set(activeHolderGrants.map((grant) =>
          bootstrapGrantIdPrefix(grant, lifecycleOwner)));
        if (idPrefixes.size !== 1) continue;
        const idPrefix = [...idPrefixes][0];
        if (!idPrefix) continue;
        const expiresAtValues = new Set(activeHolderGrants.map((grant) => grant.expiresAt));
        if (expiresAtValues.size !== 1) continue;
        const inheritedExpiresAt = template.expiresAt;
        for (const permissionId of addedPermissionIds) {
          if (activePermissionIds.has(permissionId)) continue;
          const permission = workingPermissions.get(permissionId);
          if (!permission || permission.retiredAt) continue;
          let grantId = `${idPrefix}:${permission.id}`;
          let priorAtId = workingGrants.get(grantId);
          if (priorAtId) {
            if (priorAtId.permissionId === permission.id) {
              if (!priorAtId.retiredAt && (priorAtId.revokedAt || isExpired(priorAtId.expiresAt, nowDate))) {
                continue;
              }
              if (!priorAtId.revokedAt && !isExpired(priorAtId.expiresAt, nowDate)) {
                continue;
              }
            } else if (!priorAtId.retiredAt && (priorAtId.revokedAt || isExpired(priorAtId.expiresAt, nowDate))) {
              continue;
            } else {
              let suffix = 1;
              while (workingGrants.has(`${idPrefix}:${permission.id}:slot-${suffix}`)) {
                suffix += 1;
              }
              grantId = `${idPrefix}:${permission.id}:slot-${suffix}`;
              priorAtId = undefined;
            }
          }
          const expanded: ApplicationGrantRecord = {
            apiVersion: 'archimancy.grant/v1alpha1',
            id: grantId,
            origin: 'runtime',
            identity: template.identity,
            permissionId: permission.id,
            operationIds: permission.operationIds,
            ...(permission.authorizationUse === undefined ? {} : { authorizationUse: permission.authorizationUse }),
            scope: allMatchPermissionScope ? permission.scope : template.scope,
            ...(permission.audiences ? { audiences: permission.audiences } : {}),
            ...(permission.transports ? { transports: permission.transports } : {}),
            issuedBy: template.issuedBy,
            lifecycleOwner,
            ...(template.reason ? { reason: template.reason } : {}),
            ...(inheritedExpiresAt ? { expiresAt: inheritedExpiresAt } : {}),
            catalogRevision: permission.catalogRevision,
            authorityRevision: current.revision,
            createdAt: now,
          };
          this.#validateGrant(expanded, current, { requireGrantablePermission: false }, grantValidationIndex);
          grantsToPut.push({ record: expanded, previous: priorAtId ?? null });
          expandedRoleGrants.push({ record: expanded, roleId: next.id });
          workingGrants.set(expanded.id, expanded);
        }
      }
    }

    const permissionsToRetire: ApplicationPermissionRecord[] = [];
    for (const permission of current.permissions) {
      if (permission.origin === 'application' && !permission.retiredAt && !desiredPermissionIds.has(permission.id)) {
        permissionsToRetire.push({ ...permission, retiredAt: now });
      }
    }
    const rolesToRetire: ApplicationRoleRecord[] = [];
    for (const role of current.roles) {
      if (role.origin === 'application' && !role.retiredAt && !desiredRoleIds.has(role.id)) {
        rolesToRetire.push({ ...role, retiredAt: now });
      }
    }
    const grantsToRevoke: { readonly record: ApplicationGrantRecord; readonly previous: ApplicationGrantRecord }[] = [];
    for (const grant of current.grants) {
      if (grant.origin === 'application' && !grant.revokedAt && !desiredGrantIds.has(grant.id)) {
        grantsToRevoke.push({ record: { ...grant, revokedAt: now }, previous: grant });
      }
    }

    return {
      outcomesToPut,
      permissionsToPut,
      rolesToPut,
      grantsToPut,
      expandedRoleGrants,
      permissionsToRetire,
      rolesToRetire,
      grantsToRevoke,
      hasChanges:
        outcomesToPut.length > 0
        || permissionsToPut.length > 0
        || rolesToPut.length > 0
        || grantsToPut.length > 0
        || permissionsToRetire.length > 0
        || rolesToRetire.length > 0
        || grantsToRevoke.length > 0,
    };
  }

  async #applyAuthorityReconciliationPlan(plan: AuthorityReconciliationPlan): Promise<void> {
    for (const outcome of plan.outcomesToPut) {
      await this.#repository.putOutcome(outcome);
    }
    for (const permission of plan.permissionsToPut) {
      await this.#repository.putPermission(permission);
    }
    for (const role of plan.rolesToPut) {
      await this.#repository.putRole(role);
    }
    for (const entry of plan.grantsToPut) {
      await this.#putGrant(entry.record, entry.previous);
    }
    for (const permission of plan.permissionsToRetire) {
      await this.#repository.putPermission(permission);
    }
    for (const role of plan.rolesToRetire) {
      await this.#repository.putRole(role);
    }
    for (const entry of plan.grantsToRevoke) {
      await this.#putGrant(entry.record, entry.previous);
    }
    for (const entry of plan.expandedRoleGrants) {
      await this.#audit('grant.assigned', entry.record.authorityRevision, {
        principal: entry.record.issuedBy,
        details: {
          grantId: entry.record.id,
          identityId: entry.record.identity.id,
          roleId: entry.roleId,
          ...(entry.record.lifecycleOwner ? { lifecycleOwner: entry.record.lifecycleOwner } : {}),
          reason: 'role-permission-expanded',
        },
      });
    }
  }

  async registerOutcome(record: ApplicationOutcomeDefinition): Promise<ApplicationOutcomeDefinition> {
    return this.#repository.transaction(() => this.#registerOutcome(record));
  }

  async #registerOutcome(record: ApplicationOutcomeDefinition): Promise<ApplicationOutcomeDefinition> {
      const state = await this.#repository.snapshot();
      const existing = state.outcomes.find((candidate) => candidate.id === record.id);
      if (existing && stableJson(existing) !== stableJson(record)) {
        throw new ApplicationAuthorityError('AUTHORITY_OUTCOME_CONFLICT', `Outcome ${record.id} already exists with different semantics.`);
      }
      validateScopeOrThrow(record.predicate, `outcomes.${record.id}.predicate`);
      if (!existing) await this.#repository.putOutcome(record);
      return existing ?? record;
  }

  async requestGrant(record: ApplicationGrantRequestRecord): Promise<ApplicationGrantRequestRecord> {
    return this.#repository.transaction(async () => {
      if (record.state !== 'pending') {
        throw new ApplicationAuthorityError('AUTHORITY_REQUEST_INVALID_STATE', `New grant request ${record.id} must be pending.`);
      }
      assertAuthorizationUse(record.authorizationUse);
      validateScopeOrThrow(record.scope, `grantRequests.${record.id}.scope`);
      const state = await this.#repository.snapshot();
      const existing = state.requests.find((candidate) => candidate.id === record.id);
      if (existing) {
        if (stableJson(existing) === stableJson(record)) return existing;
        throw new ApplicationAuthorityError('AUTHORITY_REQUEST_CONFLICT', `Grant request ${record.id} already exists with different terms.`);
      }
      await this.#repository.putRequest(record);
      await this.#audit('grant.requested', state.revision, {
        principal: record.requester,
        details: { requestId: record.id, operationIds: [...record.operationIds] },
      });
      return record;
    });
  }

  async decideGrantRequest(requestId: string, decision: ApplicationGrantDecision): Promise<ApplicationGrantRequestRecord> {
    return this.#repository.transaction(async () => {
      const state = await this.#repository.snapshot();
      const request = state.requests.find((candidate) => candidate.id === requestId);
      if (!request) throw new ApplicationAuthorityError('AUTHORITY_REQUEST_UNAVAILABLE', `Grant request ${requestId} does not exist.`);
      if (request.state !== 'pending') {
        const existingApproval = state.approvals.find((candidate) => candidate.id === decision.approval.id);
        if (existingApproval && stableJson(existingApproval) === stableJson(decision.approval)) return request;
        throw new ApplicationAuthorityError('AUTHORITY_REQUEST_INVALID_STATE', `Grant request ${requestId} is already ${request.state}.`);
      }
      if (decision.approval.requestId !== request.id) {
        throw new ApplicationAuthorityError('AUTHORITY_REQUEST_CONFLICT', `Approval ${decision.approval.id} does not belong to request ${request.id}.`);
      }
      if (sameIdentity(decision.approval.approver, request.requester)) {
        throw new ApplicationAuthorityError('AUTHORITY_SELF_APPROVAL', `Requester ${request.requester.id} cannot approve its own grant request.`);
      }
      const approved = decision.approval.decision === 'approve';
      if (approved && !decision.grant) {
        throw new ApplicationAuthorityError('AUTHORITY_REQUEST_CONFLICT', `Approved request ${request.id} requires a materialized grant.`);
      }
      if (!approved && decision.grant) {
        throw new ApplicationAuthorityError('AUTHORITY_REQUEST_CONFLICT', `Rejected request ${request.id} cannot create a grant.`);
      }
      if (decision.grant) {
        if (!sameIdentity(decision.grant.identity, request.requester)) {
          throw new ApplicationAuthorityError('AUTHORITY_REQUEST_CONFLICT', `Grant ${decision.grant.id} must target request principal ${request.requester.id}.`);
        }
        assertAuthorizationUseSubset(decision.grant.authorizationUse, request.authorizationUse, decision.grant.id);
        assertSubset(decision.grant.operationIds, request.operationIds, 'operation', decision.grant.id);
        assertScopeNotBroader(decision.grant.scope, request.scope, decision.grant.id);
        if (request.requestedMaximumUses !== undefined
          && (decision.grant.maximumUses === undefined || decision.grant.maximumUses > request.requestedMaximumUses)) {
          throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_BROADENING', `Grant ${decision.grant.id} exceeds request ${request.id} maximum uses.`);
        }
        if (request.requestedExpiresAt
          && (!decision.grant.expiresAt || decision.grant.expiresAt > request.requestedExpiresAt)) {
          throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_BROADENING', `Grant ${decision.grant.id} exceeds request ${request.id} expiry.`);
        }
        if (request.requiredOutcomeId !== decision.grant.outcomeId) {
          throw new ApplicationAuthorityError('AUTHORITY_REQUEST_CONFLICT', `Grant ${decision.grant.id} must preserve request ${request.id} outcome requirement.`);
        }
        const outcome = decision.grant.outcomeId
          ? state.outcomes.find((candidate) => candidate.id === decision.grant?.outcomeId)
          : undefined;
        if (decision.grant.outcomeId && !outcome) {
          throw new ApplicationAuthorityError('AUTHORITY_OUTCOME_UNAVAILABLE', `Grant ${decision.grant.id} references unavailable outcome ${decision.grant.outcomeId}.`);
        }
        if (outcome && (sameIdentity(outcome.verifier, decision.grant.identity)
          || decision.grant.operationIds.includes(outcome.observationOperationId))) {
          throw new ApplicationAuthorityError('AUTHORITY_OUTCOME_SELF_VERIFICATION', `Grant ${decision.grant.id} cannot verify its own required outcome.`);
        }
        this.#validateGrant(decision.grant, state, { requireGrantablePermission: true });
        await this.#putGrant(
          decision.grant,
          state.grants.find((candidate) => candidate.id === decision.grant?.id) ?? null,
        );
      }
      const decided: ApplicationGrantRequestRecord = {
        ...request,
        state: approved ? 'approved' : 'rejected',
        decidedAt: decision.approval.decidedAt,
      };
      await this.#repository.putApproval(decision.approval);
      await this.#repository.putRequest(decided);
      await this.#audit(approved ? 'grant.approved' : 'grant.rejected', state.revision, {
        principal: decision.approval.approver,
        details: {
          requestId,
          approvalId: decision.approval.id,
          ...(decision.grant ? { grantId: decision.grant.id } : {}),
        },
      });
      return decided;
    });
  }

  async assignGrant(record: ApplicationGrantRecord): Promise<ApplicationGrantRecord> {
    return this.#repository.transaction(async () => {
      const state = await this.#repository.snapshot();
      const existing = state.grants.find((candidate) => candidate.id === record.id);
      if (existing) {
        if (stableJson(existing) === stableJson(record)) return existing;
        throw new ApplicationAuthorityError('AUTHORITY_GRANT_CONFLICT', `Grant ${record.id} already exists with different immutable authority.`);
      }
      this.#validateGrant(record, state, { requireGrantablePermission: record.origin === 'runtime' });
      await this.#putGrant(record, null);
      await this.#audit('grant.assigned', record.authorityRevision, {
        principal: record.issuedBy,
        details: { grantId: record.id, identityId: record.identity.id },
      });
      return record;
    });
  }

  /**
   * Materializes an application-declared one-time role bootstrap only after
   * the identity provider has admitted the exact identity. The first active
   * assignee closes the bootstrap permanently; ordinary revocation cannot
   * accidentally reopen it for a different subject.
   */
  async bootstrapDeclaredRole(
    bootstrap: ApplicationStaticRoleBootstrapDefinition,
    admittedIdentity: ApplicationIdentityReference,
  ): Promise<readonly ApplicationGrantRecord[]> {
    return this.#repository.transaction(async () => {
      if (!sameIdentity(bootstrap.identity, admittedIdentity)) return [];
      const state = await this.#repository.snapshot();
      const role = state.roles.find(
        (candidate) => candidate.id === bootstrap.roleId && !candidate.retiredAt,
      );
      if (!role) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_UNAVAILABLE',
          `Role bootstrap ${bootstrap.id} references unavailable role ${bootstrap.roleId}.`,
        );
      }
      if (role.permissionIds.length === 0) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_UNAVAILABLE',
          `Role bootstrap ${bootstrap.id} cannot assign role ${role.name} before it has permissions.`,
        );
      }
      const now = this.#now();
      const lifecycleOwner = applicationRoleBootstrapOwner(bootstrap.roleId);
      const historicalRoleAssignments = (state.roleAssignments ?? []).filter(
        (assignment) => assignment.lifecycleOwner === lifecycleOwner,
      );
      if (historicalRoleAssignments.length > 0) {
        return [];
      }
      const historicalRoleGrants = state.grants.filter(
        (grant) => grant.lifecycleOwner === lifecycleOwner,
      );
      if (historicalRoleGrants.length > 0
        && !historicalRoleGrants.every((grant) =>
          sameIdentity(grant.identity, admittedIdentity))) return [];
      const activeHistoricalGrants = historicalRoleGrants.filter(
        (grant) => !grant.revokedAt && !isExpired(grant.expiresAt, now),
      );
      // Any manually revoked or expired lease permanently closes this one-shot
      // bootstrap. Grants retired by framework catalog transitions (carrying
      // `retiredAt`) do not represent manual revocation and keep the active
      // operator's role lease open for new permissions.
      const manuallyClosedGrants = historicalRoleGrants.filter(
        (grant) => !grant.retiredAt && (Boolean(grant.revokedAt) || isExpired(grant.expiresAt, now)),
      );
      if (manuallyClosedGrants.length > 0) {
        return activeHistoricalGrants;
      }
      const rolePermissionIds = new Set(role.permissionIds);
      const rolePermissions = state.permissions.filter((permission) =>
        rolePermissionIds.has(permission.id) && !permission.retiredAt);
      if (rolePermissions.length !== role.permissionIds.length) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_UNAVAILABLE',
          `Role bootstrap ${bootstrap.id} references an unavailable current permission.`,
        );
      }
      const roleCatalogRevisions = [...new Set(
        rolePermissions.map((permission) => permission.catalogRevision),
      )];
      if (roleCatalogRevisions.length !== 1) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_CATALOG_MIGRATION_INVALID',
          `Role bootstrap ${bootstrap.id} current permissions do not share one catalog revision.`,
        );
      }
      const catalogRevision = roleCatalogRevisions[0];
      if (!catalogRevision) throw new Error('Expected a role permission catalog revision.');
      const retiredTimestamp = now.toISOString();
      const recoveredGrants: ApplicationGrantRecord[] = [];
      const retiredGrants: ApplicationGrantRecord[] = [];
      for (const grant of activeHistoricalGrants) {
        if (grant.permissionId && rolePermissionIds.has(grant.permissionId)) {
          const permission = rolePermissions.find((candidate) =>
            candidate.id === grant.permissionId);
          if (!permission || !sameFrameworkGrantPermissionAuthority(grant, permission)) {
            throw new ApplicationAuthorityError(
              'AUTHORITY_PERMISSION_UNAVAILABLE',
              `Role bootstrap ${bootstrap.id} current permission changed authority for grant ${grant.id}.`,
            );
          }
          recoveredGrants.push(
            grant.catalogRevision === catalogRevision
              && stableJson([...grant.operationIds].sort()) === stableJson([...permission.operationIds].sort())
              ? grant
              : {
                  ...grant,
                  operationIds: [...permission.operationIds].sort(),
                  catalogRevision,
                  authorityRevision: state.revision,
                } satisfies ApplicationGrantRecord,
          );
          continue;
        }
        const successor = equivalentFrameworkPermissionSuccessor(
          grant,
          state.permissions,
          catalogRevision,
          rolePermissionIds,
        );
        if (successor) {
          recoveredGrants.push({
            ...grant,
            permissionId: successor.id,
            operationIds: [...successor.operationIds].sort(),
            catalogRevision,
            authorityRevision: state.revision,
          } satisfies ApplicationGrantRecord);
          continue;
        }
        const roleCoversAllGrantOperations = rolePermissions.some((permission) =>
          grant.operationIds.every((operationId) => permission.operationIds.includes(operationId)));
        if (roleCoversAllGrantOperations) {
          throw new ApplicationAuthorityError(
            'AUTHORITY_PERMISSION_UNAVAILABLE',
            `Role bootstrap ${bootstrap.id} cannot account for stale grant ${grant.id}.`,
          );
        }
        retiredGrants.push({
          ...grant,
          revokedAt: retiredTimestamp,
          retiredAt: retiredTimestamp,
          authorityRevision: state.revision,
        } satisfies ApplicationGrantRecord);
      }
      const createdAt = retiredTimestamp;
      const grants: ApplicationGrantRecord[] = [];
      const createdGrants: ApplicationGrantRecord[] = [];
      for (const permissionId of role.permissionIds) {
        const existing = recoveredGrants.find(
          (grant) => grant.permissionId === permissionId,
        );
        if (existing) {
          grants.push(existing);
          continue;
        }
        const permission = state.permissions.find(
          (candidate) => candidate.id === permissionId && !candidate.retiredAt,
        );
        if (!permission) {
          throw new ApplicationAuthorityError(
            'AUTHORITY_PERMISSION_UNAVAILABLE',
            `Role bootstrap ${bootstrap.id} references unavailable permission ${permissionId}.`,
          );
        }
        const grant: ApplicationGrantRecord = {
          apiVersion: 'archimancy.grant/v1alpha1',
          id: `${bootstrap.id}:${permission.id}`,
          origin: 'runtime',
          identity: admittedIdentity,
          permissionId: permission.id,
          operationIds: permission.operationIds,
        ...(permission.authorizationUse === undefined ? {} : { authorizationUse: permission.authorizationUse }),
          scope: permission.scope,
          ...(permission.audiences
            ? { audiences: permission.audiences }
            : {}),
          ...(permission.transports
            ? { transports: permission.transports }
            : {}),
          issuedBy: bootstrap.issuedBy,
          lifecycleOwner,
          reason: bootstrap.reason,
          catalogRevision: permission.catalogRevision,
          authorityRevision: state.revision,
          createdAt,
        };
        createdGrants.push(grant);
        grants.push(grant);
      }
      const updatedById = new Map([
        ...recoveredGrants.map((grant) => [grant.id, grant] as const),
        ...retiredGrants.map((grant) => [grant.id, grant] as const),
      ]);
      const validationState: ApplicationAuthoritySnapshot = {
        ...state,
        grants: state.grants.map((grant) => updatedById.get(grant.id) ?? grant),
      };
      for (const grant of recoveredGrants) {
        this.#validateGrant(grant, validationState, {
          requireGrantablePermission: false,
        });
      }
      for (const grant of createdGrants) {
        this.#validateGrant(grant, validationState, {
          requireGrantablePermission: false,
        });
      }
      const existingGrantsById = new Map(state.grants.map((grant) => [grant.id, grant]));
      for (const grant of retiredGrants) {
        const previous = historicalRoleGrants.find((candidate) => candidate.id === grant.id);
        await this.#putGrant(grant, previous ?? null);
        await this.#audit('grant.revoked', grant.authorityRevision, {
          principal: bootstrap.issuedBy,
          details: {
            grantId: grant.id,
            bootstrapId: bootstrap.id,
            roleId: role.id,
            reason: 'superseded-permission-retired',
            ...(grant.permissionId ? { permissionId: grant.permissionId } : {}),
            fromRevision: previous?.catalogRevision ?? grant.catalogRevision,
            toRevision: catalogRevision,
          },
        });
      }
      for (const grant of recoveredGrants) {
        const previous = historicalRoleGrants.find((candidate) => candidate.id === grant.id);
        if (!previous || stableJson(previous) === stableJson(grant)) continue;
        await this.#putGrant(grant, previous);
        await this.#audit('grant.migrated', grant.authorityRevision, {
          principal: bootstrap.issuedBy,
          details: {
            grantId: grant.id,
            bootstrapId: bootstrap.id,
            roleId: role.id,
            ...(previous.permissionId
              ? { fromPermissionId: previous.permissionId }
              : {}),
            ...(grant.permissionId ? { toPermissionId: grant.permissionId } : {}),
            fromRevision: previous.catalogRevision,
            toRevision: grant.catalogRevision,
          },
        });
      }
      for (const grant of createdGrants) {
        await this.#putGrant(grant, existingGrantsById.get(grant.id) ?? null);
        await this.#audit('grant.assigned', grant.authorityRevision, {
          principal: bootstrap.issuedBy,
          details: {
            grantId: grant.id,
            identityId: admittedIdentity.id,
            bootstrapId: bootstrap.id,
            roleId: role.id,
          },
        });
      }
      return grants;
    });
  }

  /**
   * Deployment-owner bootstrap for Dedicated and External installations. It
   * shares the same role-level one-shot lease as a declared local bootstrap,
   * so changing provider subjects or revoking the initial owner can never
   * reopen bootstrap implicitly.
   */
  bootstrapRole(
    request: ApplicationRoleBootstrapRequest,
  ): Promise<readonly ApplicationGrantRecord[]> {
    if (!request.reason.trim()) {
      throw new ApplicationAuthorityError(
        'AUTHORITY_GRANT_CONFLICT',
        'Application role bootstrap requires a non-empty audited reason.',
      );
    }
    assertBootstrapIdentity(request.identity, 'bootstrap identity');
    assertBootstrapIdentity(request.issuedBy, 'bootstrap issuer');
    return this.bootstrapDeclaredRole({
      id: request.id,
      roleId: request.roleId,
      identity: request.identity,
      issuedBy: request.issuedBy,
      reason: request.reason,
    }, request.identity);
  }

  /**
   * Explicit bounded recovery authority. Break-glass never reopens or mutates
   * the one-time bootstrap lease and is capped at twenty-four hours.
   */
  async assignBreakGlassRole(
    request: ApplicationBreakGlassRoleRequest,
  ): Promise<readonly ApplicationGrantRecord[]> {
    assertBootstrapIdentity(request.identity, 'break-glass identity');
    assertBootstrapIdentity(request.issuedBy, 'break-glass issuer');
    if (!request.reason.trim() || !request.acknowledgement.trim()) {
      throw new ApplicationAuthorityError(
        'AUTHORITY_GRANT_CONFLICT',
        'Break-glass authority requires an explicit acknowledgement and audited reason.',
      );
    }
    return this.#repository.transaction(async () => {
      const state = await this.#repository.snapshot();
      const now = this.#now();
      const expiresAt = new Date(request.expiresAt);
      const maximumExpiry = now.getTime() + 24 * 60 * 60 * 1_000;
      if (
        Number.isNaN(expiresAt.getTime())
        || expiresAt.getTime() <= now.getTime()
        || expiresAt.getTime() > maximumExpiry
      ) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_BREAK_GLASS_ACKNOWLEDGEMENT_REQUIRED',
          'Break-glass expiry must be in the future and no more than 24 hours from issuance.',
        );
      }
      const role = state.roles.find(
        (candidate) => candidate.id === request.roleId && !candidate.retiredAt,
      );
      if (!role || role.permissionIds.length === 0) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_UNAVAILABLE',
          `Break-glass request ${request.id} references unavailable or empty role ${request.roleId}.`,
        );
      }
      const lifecycleOwner = `application-role-break-glass:${request.roleId}:${request.id}`;
      const existing = state.grants.filter(
        (grant) => grant.lifecycleOwner === lifecycleOwner,
      );
      if (existing.length > 0) {
        const sameTerms = existing.every(
          (grant) =>
            sameIdentity(grant.identity, request.identity)
            && grant.expiresAt === expiresAt.toISOString(),
        );
        if (!sameTerms) {
          throw new ApplicationAuthorityError(
            'AUTHORITY_GRANT_CONFLICT',
            `Break-glass request ${request.id} already exists with different terms.`,
          );
        }
        return existing;
      }
      const existingGrantsById = new Map(state.grants.map((grant) => [grant.id, grant]));
      const grants: ApplicationGrantRecord[] = [];
      for (const permissionId of role.permissionIds) {
        const permission = state.permissions.find(
          (candidate) => candidate.id === permissionId && !candidate.retiredAt,
        );
        if (!permission) {
          throw new ApplicationAuthorityError(
            'AUTHORITY_PERMISSION_UNAVAILABLE',
            `Break-glass role ${role.id} references unavailable permission ${permissionId}.`,
          );
        }
        const grant: ApplicationGrantRecord = {
          apiVersion: 'archimancy.grant/v1alpha1',
          id: `${lifecycleOwner}:${permission.id}`,
          origin: 'runtime',
          identity: request.identity,
          permissionId: permission.id,
          operationIds: permission.operationIds,
        ...(permission.authorizationUse === undefined ? {} : { authorizationUse: permission.authorizationUse }),
          scope: permission.scope,
          ...(permission.audiences ? { audiences: permission.audiences } : {}),
          ...(permission.transports ? { transports: permission.transports } : {}),
          issuedBy: request.issuedBy,
          lifecycleOwner,
          reason: request.reason,
          expiresAt: expiresAt.toISOString(),
          catalogRevision: permission.catalogRevision,
          authorityRevision: state.revision,
          createdAt: now.toISOString(),
        };
        this.#validateGrant(grant, state, { requireGrantablePermission: false });
        await this.#putGrant(grant, existingGrantsById.get(grant.id) ?? null);
        existingGrantsById.set(grant.id, grant);
        grants.push(grant);
      }
      await this.#audit('break-glass', state.revision, {
        principal: request.issuedBy,
        details: {
          requestId: request.id,
          roleId: role.id,
          identityId: request.identity.id,
          expiresAt: expiresAt.toISOString(),
          acknowledgement: request.acknowledgement,
          grantIds: grants.map((grant) => grant.id),
        },
      });
      return grants;
    });
  }

  /**
   * One-shot role bootstrap backed by a single first-class `RoleAssignment`
   * record (`identity -> roleId`) rather than fanning out N per-permission
   * grant copies. Shares the same `application-role-bootstrap:<roleId>` lease
   * with legacy per-permission bootstrap grants so neither path can hijack or
   * reopen a claimed/revoked role.
   */
  async bootstrapRoleAssignment(
    request: ApplicationRoleBootstrapRequest,
  ): Promise<ApplicationRoleAssignmentRecord | undefined> {
    if (!request.reason.trim()) {
      throw new ApplicationAuthorityError(
        'AUTHORITY_GRANT_CONFLICT',
        'Application role bootstrap requires a non-empty audited reason.',
      );
    }
    assertBootstrapIdentity(request.identity, 'bootstrap identity');
    assertBootstrapIdentity(request.issuedBy, 'bootstrap issuer');
    const putRoleAssignment = this.#repository.putRoleAssignment?.bind(this.#repository);
    if (!putRoleAssignment) {
      throw new ApplicationAuthorityError(
        'AUTHORITY_PERMISSION_UNAVAILABLE',
        'Authority repository does not support first-class role assignments.',
      );
    }
    return this.#repository.transaction(async () => {
      const state = await this.#repository.snapshot();
      const role = state.roles.find(
        (candidate) => candidate.id === request.roleId && !candidate.retiredAt,
      );
      if (!role) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_UNAVAILABLE',
          `Role bootstrap ${request.id} references unavailable role ${request.roleId}.`,
        );
      }
      if (role.permissionIds.length === 0) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_UNAVAILABLE',
          `Role bootstrap ${request.id} cannot assign role ${role.name} before it has permissions.`,
        );
      }
      const now = this.#now();
      const lifecycleOwner = applicationRoleBootstrapOwner(request.roleId);
      const collidingById = (state.roleAssignments ?? []).find(
        (assignment) => assignment.id === request.id,
      );
      if (collidingById && (collidingById.roleId !== role.id || collidingById.lifecycleOwner !== lifecycleOwner)) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_GRANT_CONFLICT',
          `Role assignment ${request.id} already exists for role ${collidingById.roleId} and cannot be reassigned to ${role.id}.`,
        );
      }
      const existingAssignments = (state.roleAssignments ?? []).filter(
        (assignment) => assignment.lifecycleOwner === lifecycleOwner,
      );
      const existingLegacyGrants = state.grants.filter(
        (grant) => grant.lifecycleOwner === lifecycleOwner,
      );
      if (
        existingAssignments.some((assignment) => !sameIdentity(assignment.identity, request.identity))
        || existingLegacyGrants.some((grant) => !sameIdentity(grant.identity, request.identity))
      ) {
        return undefined;
      }
      const manuallyClosed = existingAssignments.some(
        (assignment) => Boolean(assignment.revokedAt) || isExpired(assignment.expiresAt, now),
      ) || existingLegacyGrants.some(
        (grant) => !grant.retiredAt && (Boolean(grant.revokedAt) || isExpired(grant.expiresAt, now)),
      );
      if (manuallyClosed) {
        return undefined;
      }
      const existingActive = existingAssignments.find(
        (assignment) => !assignment.revokedAt && !isExpired(assignment.expiresAt, now),
      );
      if (existingActive) {
        return existingActive;
      }
      const record: ApplicationRoleAssignmentRecord = {
        apiVersion: 'archimancy.roleAssignment/v1alpha1',
        id: request.id,
        origin: 'runtime',
        roleId: role.id,
        identity: request.identity,
        issuedBy: request.issuedBy,
        lifecycleOwner,
        reason: request.reason,
        authorityRevision: state.revision,
        createdAt: now.toISOString(),
      };
      await putRoleAssignment(record);
      await this.#audit('role.assigned', record.authorityRevision, {
        principal: request.issuedBy,
        details: {
          roleAssignmentId: record.id,
          identityId: request.identity.id,
          roleId: role.id,
          lifecycleOwner,
          reason: request.reason,
        },
      });
      return record;
    });
  }

  /** Lists active role assignments belonging to `identity` without writing. */
  async roleAssignmentsForIdentity(
    identity: ApplicationIdentityReference,
  ): Promise<readonly ApplicationRoleAssignmentRecord[]> {
    const work = async () => {
      const state = await this.#repository.snapshot();
      const now = this.#now();
      return (state.roleAssignments ?? []).filter(
        (assignment) =>
          sameIdentity(assignment.identity, identity)
          && !assignment.revokedAt
          && !isExpired(assignment.expiresAt, now),
      );
    };
    return this.#readOnly
      ? this.#runReadOnlyTransaction(work)
      : this.#repository.transaction(work);
  }

  /** Revokes every active permission grant and first-class role assignment backing one role. */
  async revokeRoleForIdentity(
    roleId: string,
    identity: ApplicationIdentityReference,
    reason: string,
  ): Promise<readonly ApplicationGrantRecord[]> {
    const outcome = await this.revokeRoleAssignmentForIdentity(roleId, identity, reason);
    return outcome.grants;
  }

  /** Revokes every active role assignment and legacy grant backing `roleId` for `identity`. */
  async revokeRoleAssignmentForIdentity(
    roleId: string,
    identity: ApplicationIdentityReference,
    reason: string,
  ): Promise<{
    readonly roleAssignments: readonly ApplicationRoleAssignmentRecord[];
    readonly grants: readonly ApplicationGrantRecord[];
  }> {
    if (!reason.trim()) {
      throw new ApplicationAuthorityError(
        'AUTHORITY_GRANT_CONFLICT',
        'Role revocation requires a non-empty audited reason.',
      );
    }
    return this.#repository.transaction(async () => {
      const state = await this.#repository.snapshot();
      const role = state.roles.find((candidate) => candidate.id === roleId);
      if (!role) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_UNAVAILABLE',
          `Cannot revoke unavailable role ${roleId}.`,
        );
      }
      const now = this.#now().toISOString();
      const revokedAssignments: ApplicationRoleAssignmentRecord[] = [];
      const putRoleAssignment = this.#repository.putRoleAssignment?.bind(this.#repository);
      if (putRoleAssignment) {
        const activeAssignments = (state.roleAssignments ?? []).filter(
          (assignment) =>
            !assignment.revokedAt
            && assignment.roleId === roleId
            && sameIdentity(assignment.identity, identity),
        );
        for (const assignment of activeAssignments) {
          const updated: ApplicationRoleAssignmentRecord = {
            ...assignment,
            revokedAt: now,
            reason,
            authorityRevision: state.revision,
          };
          await putRoleAssignment(updated);
          await this.#audit('role.revoked', updated.authorityRevision, {
            principal: identity,
            details: {
              roleAssignmentId: updated.id,
              roleId,
              identityId: identity.id,
              reason,
            },
          });
          revokedAssignments.push(updated);
        }
      }
      const permissionIds = new Set(role.permissionIds);
      const grants = state.grants.filter(
        (grant) =>
          !grant.revokedAt
          && sameIdentity(grant.identity, identity)
          && Boolean(grant.permissionId && permissionIds.has(grant.permissionId)),
      );
      const revoked: ApplicationGrantRecord[] = [];
      for (const grant of grants) {
        revoked.push(await this.#revokeGrant(grant.id, reason, grant));
      }
      return { roleAssignments: revokedAssignments, grants: revoked };
    });
  }

  /** Returns only roles backed by an active `RoleAssignment` or full set of active canonical grants. */
  async grantedRolesForIdentity(
    identity: ApplicationIdentityReference,
  ): Promise<readonly string[]> {
    const work = async () => {
      const state = await this.#repository.snapshot();
      const now = this.#now();
      const assignedRoleIds = activeAssignedRoleIdsForIdentity(state, identity, now);
      const permissionIds = new Set(
        state.grants
          .filter(
            (grant) =>
              sameIdentity(grant.identity, identity)
            && !grant.revokedAt
            && !isExpired(grant.expiresAt, now)
            && (grant.authorizationUse !== 'result-read' || grant.maximumUses === undefined)
            && state.permissions.some(permission => permission.id === grant.permissionId
              && !permission.retiredAt && authorizationUseAllows(grant.authorizationUse, permission.authorizationUse)),
          )
          .flatMap((grant) => grant.permissionId ? [grant.permissionId] : []),
      );
      return state.roles
        .filter(
          (role) =>
            !role.retiredAt
            && role.permissionIds.length > 0
            && (
              assignedRoleIds.has(role.id)
              || role.permissionIds.every((permissionId) =>
                permissionIds.has(permissionId))
            ),
        )
        .map((role) => role.name)
        .sort();
    };
    return this.#readOnly
      ? this.#runReadOnlyTransaction(work)
      : this.#repository.transaction(work);
  }

  /**
   * Moves runtime authority from `from` to `to`. A moved permission or grant keeps what it authorized on each live
   * revision (`liveCatalogRevisions`, the active and draining catalogs) until that catalog retires.
   */
  async migrateCatalogAuthority(
    from: ApplicationOperationCatalog,
    to: ApplicationOperationCatalog,
    nextAuthorityRevision: ApplicationAuthorityRevisionId,
    liveCatalogRevisions: readonly string[],
  ): Promise<ApplicationAuthoritySnapshot> {
    const live = new Set(liveCatalogRevisions);
    return this.#repository.transaction(async () => {
      const state = await this.#repository.snapshot();
      if (from.application !== to.application
        || (from.state !== 'active' && from.state !== 'draining')
        || (to.state !== 'staged' && to.state !== 'active')) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_CATALOG_MIGRATION_INVALID',
          'Authority catalog migration must move from one active/draining revision to one staged/active revision of the same application.',
        );
      }
      const report = compareApplicationOperationCatalogs(from, to);
      // The id that carries an operation on `to`: its replacement when the migration replaced it compatibly.
      const migratedOperation = (operationId: ApplicationOperationId): ApplicationOperationId => {
        const change = report.changes.find((candidate) => candidate.operationId === operationId);
        return change?.kind === 'replaced' && change.replacement?.compatible && change.replacement.migration
          ? change.replacement.operationId
          : operationId;
      };
      const moved = <T extends RevisionScopedAuthority>(previous: T, next: T): T =>
        withPriorRevisions(next, carriedPriorRevisions({ ...previous, inForce: true }, next, live, migratedOperation));
      const migrateOperationIds = (operationIds: readonly ApplicationOperationId[], owner: string) => operationIds.map((operationId) => {
        const change = report.changes.find((candidate) => candidate.operationId === operationId);
        if (!change) {
          throw new ApplicationAuthorityError('AUTHORITY_CATALOG_MIGRATION_INVALID', `${owner} operation ${operationId} has no catalog migration result.`);
        }
        if (change.kind === 'compatible') return operationId;
        if (change.kind === 'replaced' && change.replacement?.compatible && change.replacement.migration) {
          return change.replacement.operationId;
        }
        throw new ApplicationAuthorityError(
          'AUTHORITY_CATALOG_MIGRATION_INVALID',
          `${owner} operation ${operationId} requires an explicit compatible replacement migration before activation.`,
        );
      });

      const migratedPermissions = new Map(
        state.permissions
          .filter((permission) => !permission.retiredAt && permission.catalogRevision === from.revision)
          .map((permission) => [permission.id, moved(permission, {
            ...permission,
            operationIds: [...new Set(migrateOperationIds(permission.operationIds, `Permission ${permission.id}`))].sort(),
            catalogRevision: to.revision,
          } satisfies ApplicationPermissionRecord)]),
      );
      const migrationState: ApplicationAuthoritySnapshot = {
        ...state,
        permissions: state.permissions.map((permission) =>
          migratedPermissions.get(permission.id) ?? permission),
      };
      const now = this.#now();
      const nowIso = now.toISOString();
      const migratedGrants: ApplicationGrantRecord[] = [];
      const retiredFrameworkGrants: { readonly previous: ApplicationGrantRecord; readonly record: ApplicationGrantRecord }[] = [];
      for (const grant of state.grants.filter((candidate) => !candidate.revokedAt
        && !isExpired(candidate.expiresAt, now)
        && candidate.catalogRevision === from.revision)) {
        if (!isFrameworkManagedRoleLease(grant.lifecycleOwner)) {
          const operationIds = [...new Set(
            migrateOperationIds(grant.operationIds, `Grant ${grant.id}`),
          )].sort();
          migratedGrants.push(moved(grant, {
            ...grant,
            operationIds,
            catalogRevision: to.revision,
            authorityRevision: nextAuthorityRevision,
          } satisfies ApplicationGrantRecord));
          continue;
        }
        const rolePermissionIds = frameworkRolePermissionIdsForGrant(grant, state.roles);
        // A framework-managed lease is derived from its declared role, which the static manifest has already
        // reconciled to the staged catalog. An operation that role still grants there keeps the lease even when its
        // schema changed incompatibly: the new declaration re-grants it. Ordinary runtime grants stay strict above.
        const declaredOperationIds = new Set(migrationState.permissions
          .filter((candidate) => !candidate.retiredAt
            && candidate.catalogRevision === to.revision
            && rolePermissionIds.has(candidate.id))
          .flatMap((candidate) => candidate.operationIds));
        const survivingOps: ApplicationOperationId[] = [];
        let removedOperationCount = 0;
        for (const operationId of grant.operationIds) {
          const change = report.changes.find((candidate) => candidate.operationId === operationId);
          if (!change) {
            throw new ApplicationAuthorityError('AUTHORITY_CATALOG_MIGRATION_INVALID', `Grant ${grant.id} operation ${operationId} has no catalog migration result.`);
          }
          if (change.kind === 'compatible') {
            survivingOps.push(operationId);
          } else if (change.kind === 'replaced' && change.replacement?.compatible && change.replacement.migration) {
            survivingOps.push(change.replacement.operationId);
          } else if (change.kind === 'removed') {
            removedOperationCount += 1;
          } else if (change.kind === 'incompatible' && declaredOperationIds.has(operationId)) {
            survivingOps.push(operationId);
          } else {
            throw new ApplicationAuthorityError(
              'AUTHORITY_CATALOG_MIGRATION_INVALID',
              `Grant ${grant.id} operation ${operationId} requires an explicit compatible replacement migration before activation.`,
            );
          }
        }
        const operationIds = [...new Set(survivingOps)].sort();
        if (operationIds.length === 0) {
          retiredFrameworkGrants.push({
            previous: grant,
            record: {
              ...grant,
              revokedAt: nowIso,
              retiredAt: nowIso,
              authorityRevision: nextAuthorityRevision,
            } satisfies ApplicationGrantRecord,
          });
          continue;
        }
        const successor = equivalentFrameworkPermissionSuccessor(
          grant,
          migrationState.permissions,
          to.revision,
          rolePermissionIds,
          operationIds,
        );
        const resolvedPermissionId = successor?.id ?? grant.permissionId;
        const resolvedPermissionActive = !resolvedPermissionId || migrationState.permissions.some((candidate) =>
          candidate.id === resolvedPermissionId
          && !candidate.retiredAt
          && candidate.catalogRevision === to.revision);
        if (!resolvedPermissionActive) {
          const activeRolePermissions = migrationState.permissions.filter((candidate) =>
            !candidate.retiredAt
            && candidate.catalogRevision === to.revision
            && rolePermissionIds.has(candidate.id));
          const roleCoversAllGrantOperations = activeRolePermissions.some((candidate) =>
            operationIds.every((operationId) => candidate.operationIds.includes(operationId)));
          if (removedOperationCount > 0 || !roleCoversAllGrantOperations) {
            retiredFrameworkGrants.push({
              previous: grant,
              record: {
                ...grant,
                revokedAt: nowIso,
                retiredAt: nowIso,
                authorityRevision: nextAuthorityRevision,
              } satisfies ApplicationGrantRecord,
            });
            continue;
          }
        }
        migratedGrants.push(moved(grant, {
          ...grant,
          ...(resolvedPermissionId ? { permissionId: resolvedPermissionId } : {}),
          operationIds,
          catalogRevision: to.revision,
          authorityRevision: nextAuthorityRevision,
        } satisfies ApplicationGrantRecord));
      }
      const updatedGrantById = new Map([
        ...migratedGrants.map((grant) => [grant.id, grant] as const),
        ...retiredFrameworkGrants.map(({ record }) => [record.id, record] as const),
      ]);
      const grantValidationState: ApplicationAuthoritySnapshot = {
        ...migrationState,
        grants: state.grants.map((grant) =>
          updatedGrantById.get(grant.id) ?? grant),
      };

      for (const grant of migratedGrants) {
        this.#validateGrant(grant, grantValidationState, {
          // Ordinary runtime grants must continue to derive from explicitly
          // grantable authority after a catalog migration. Framework-managed
          // operator bootstrap and break-glass leases are different: they are
          // intentionally allowed to materialize non-grantable role
          // permissions through audited, one-shot system paths. Requiring
          // grantable=true here makes every later catalog rollout fail after
          // the first operator admission.
          requireGrantablePermission:
            grant.origin === 'runtime'
            && !isFrameworkManagedRoleLease(grant.lifecycleOwner),
        });
      }
      for (const permission of migratedPermissions.values()) {
        await this.#repository.putPermission(permission);
      }
      for (const { record } of retiredFrameworkGrants) {
        await this.#repository.putGrant(record);
        await this.#repository.removeCatalogReference?.(from.revision, 'grant', record.id);
      }
      for (const grant of migratedGrants) {
        await this.#repository.putGrant(grant);
        await this.#repository.removeCatalogReference?.(from.revision, 'grant', grant.id);
        await this.#repository.putCatalogReference?.(
          to.revision,
          'grant',
          grant.id,
          grant.operationIds,
        );
      }
      for (const grant of state.grants.filter((candidate) =>
        candidate.catalogRevision === from.revision
        && !candidate.revokedAt
        && isExpired(candidate.expiresAt, now))) {
        await this.#repository.removeCatalogReference?.(from.revision, 'grant', grant.id);
        await this.#audit('grant.expired', nextAuthorityRevision, {
          principal: grant.issuedBy,
          details: { grantId: grant.id, fromRevision: from.revision },
        });
      }
      for (const { previous, record } of retiredFrameworkGrants) {
        await this.#audit('grant.revoked', nextAuthorityRevision, {
          principal: record.issuedBy,
          details: {
            grantId: record.id,
            reason: 'superseded-permission-retired',
            ...(previous.permissionId ? { permissionId: previous.permissionId } : {}),
            fromRevision: from.revision,
            toRevision: to.revision,
            operationIds: [...previous.operationIds],
          },
        });
      }
      for (const grant of migratedGrants) {
        await this.#audit('grant.migrated', nextAuthorityRevision, {
          principal: grant.issuedBy,
          details: {
            grantId: grant.id,
            fromRevision: from.revision,
            toRevision: to.revision,
            operationIds: [...grant.operationIds],
          },
        });
      }
      return this.#repository.snapshot();
    });
  }

  /**
   * Reconciles any active framework-managed role bootstrap / break-glass grant
   * left behind from a superseded catalog revision against the currently active
   * catalog. Follows a unique authority-equivalent successor when present, or
   * retires (`revokedAt` + `retiredAt`) grants whose operations or permissions
   * are no longer declared by the active catalog/role. Ordinary runtime grants
   * and ambiguous/broadened/constraint-changed role permissions are left alone.
   */
  async retireSupersededFrameworkRoleGrants(
    activeCatalog: ApplicationOperationCatalog,
  ): Promise<ApplicationAuthoritySnapshot> {
    const activeOperationIds = new Set(activeCatalog.operations.map((operation) => operation.id));
    const planFor = (state: ApplicationAuthoritySnapshot, now: Date) => {
      const nowIso = now.toISOString();
      const toMigrate: { readonly previous: ApplicationGrantRecord; readonly record: ApplicationGrantRecord }[] = [];
      const toRetire: { readonly previous: ApplicationGrantRecord; readonly record: ApplicationGrantRecord }[] = [];
      for (const grant of state.grants) {
        if (grant.revokedAt || isExpired(grant.expiresAt, now)) continue;
        if (!isFrameworkManagedRoleLease(grant.lifecycleOwner)) continue;
        const activePermission = grant.permissionId
          ? state.permissions.find((candidate) =>
              candidate.id === grant.permissionId
              && !candidate.retiredAt
              && candidate.catalogRevision === activeCatalog.revision)
          : undefined;
        const allOpsActive = grant.operationIds.every((operationId) => activeOperationIds.has(operationId));
        if (grant.catalogRevision === activeCatalog.revision && (!grant.permissionId || activePermission) && allOpsActive) {
          continue;
        }
        const survivingOps = grant.operationIds.filter((operationId) => activeOperationIds.has(operationId));
        if (survivingOps.length === 0) {
          toRetire.push({
            previous: grant,
            record: {
              ...grant,
              revokedAt: nowIso,
              retiredAt: nowIso,
              authorityRevision: state.revision,
            } satisfies ApplicationGrantRecord,
          });
          continue;
        }
        const rolePermissionIds = frameworkRolePermissionIdsForGrant(grant, state.roles);
        const successor = activePermission
          ?? equivalentFrameworkPermissionSuccessor(
            grant,
            state.permissions,
            activeCatalog.revision,
            rolePermissionIds,
            survivingOps,
          );
        if (successor) {
          toMigrate.push({
            previous: grant,
            record: {
              ...grant,
              permissionId: successor.id,
              operationIds: [...survivingOps].sort(),
              catalogRevision: activeCatalog.revision,
              authorityRevision: state.revision,
            } satisfies ApplicationGrantRecord,
          });
          continue;
        }
        const activeRolePermissions = state.permissions.filter((candidate) =>
          !candidate.retiredAt
          && candidate.catalogRevision === activeCatalog.revision
          && rolePermissionIds.has(candidate.id));
        const roleCoversAllSurviving = activeRolePermissions.some((candidate) =>
          survivingOps.every((operationId) => candidate.operationIds.includes(operationId)));
        if (survivingOps.length < grant.operationIds.length || !roleCoversAllSurviving) {
          toRetire.push({
            previous: grant,
            record: {
              ...grant,
              revokedAt: nowIso,
              retiredAt: nowIso,
              authorityRevision: state.revision,
            } satisfies ApplicationGrantRecord,
          });
        }
      }
      return { toMigrate, toRetire, hasChanges: toMigrate.length > 0 || toRetire.length > 0 };
    };
    const readPrepared = async (): Promise<ApplicationAuthoritySnapshot | undefined> => {
      const current = await this.#repository.snapshot();
      return planFor(current, this.#now()).hasChanges ? undefined : current;
    };
    const work = async (): Promise<ApplicationAuthoritySnapshot> => {
      const current = await this.#repository.snapshot();
      const plan = planFor(current, this.#now());
      if (!plan.hasChanges) return current;
      const updatedById = new Map([
        ...plan.toMigrate.map(({ record }) => [record.id, record] as const),
        ...plan.toRetire.map(({ record }) => [record.id, record] as const),
      ]);
      const validationState: ApplicationAuthoritySnapshot = {
        ...current,
        grants: current.grants.map((grant) => updatedById.get(grant.id) ?? grant),
      };
      for (const { record } of plan.toMigrate) {
        this.#validateGrant(record, validationState, { requireGrantablePermission: false });
      }
      for (const { previous, record } of plan.toRetire) {
        await this.#putGrant(record, previous);
        await this.#audit('grant.revoked', record.authorityRevision, {
          principal: record.issuedBy,
          details: {
            grantId: record.id,
            reason: 'superseded-permission-retired',
            ...(previous.permissionId ? { permissionId: previous.permissionId } : {}),
            fromRevision: previous.catalogRevision,
            toRevision: activeCatalog.revision,
            operationIds: [...previous.operationIds],
          },
        });
      }
      for (const { previous, record } of plan.toMigrate) {
        await this.#putGrant(record, previous);
        await this.#audit('grant.migrated', record.authorityRevision, {
          principal: record.issuedBy,
          details: {
            grantId: record.id,
            ...(previous.permissionId ? { fromPermissionId: previous.permissionId } : {}),
            ...(record.permissionId ? { toPermissionId: record.permissionId } : {}),
            fromRevision: previous.catalogRevision,
            toRevision: activeCatalog.revision,
            operationIds: [...record.operationIds],
          },
        });
      }
      return this.#repository.snapshot();
    };
    return prepareAuthority(this.#repository, readPrepared, work);
  }

  /** @deprecated Catalog meaning is shared; migrate every live permission and grant atomically. */
  async migrateGrantCatalog(
    grantId: string,
    from: ApplicationOperationCatalog,
    to: ApplicationOperationCatalog,
    nextAuthorityRevision: ApplicationAuthorityRevisionId,
    liveCatalogRevisions: readonly string[],
  ): Promise<ApplicationGrantRecord> {
    const before = (await this.#repository.snapshot()).grants.find((candidate) =>
      candidate.id === grantId && !candidate.revokedAt);
    if (!before || before.catalogRevision !== from.revision) {
      throw new ApplicationAuthorityError('AUTHORITY_GRANT_UNAVAILABLE', `Grant ${grantId} is unavailable for catalog migration.`);
    }
    const migrated = await this.migrateCatalogAuthority(from, to, nextAuthorityRevision, liveCatalogRevisions);
    const grant = migrated.grants.find((candidate) => candidate.id === grantId);
    if (!grant || grant.catalogRevision !== to.revision) {
      throw new ApplicationAuthorityError('AUTHORITY_CATALOG_MIGRATION_INVALID', `Grant ${grantId} did not migrate to catalog ${to.revision}.`);
    }
    return grant;
  }

  #validateGrant(
    record: ApplicationGrantRecord,
    state: ApplicationAuthoritySnapshot,
    options: { readonly requireGrantablePermission: boolean },
    index?: AuthoritySnapshotIndex,
  ): void {
    assertAuthorizationUse(record.authorizationUse);
    if (record.authorizationUse === 'result-read' && record.maximumUses !== undefined) {
      throw new ApplicationAuthorityError('AUTHORITY_RESERVATION_REQUIRED', 'Bounded result-read grants require separately qualified read reservation semantics.');
    }
    validateScopeOrThrow(record.scope, `grants.${record.id}.scope`);
    if (sameIdentity(record.identity, record.issuedBy) && record.origin === 'runtime') {
      throw new ApplicationAuthorityError('AUTHORITY_SELF_GRANT', `Runtime principal ${record.identity.id} cannot grant authority to itself.`);
    }
    if (record.operationIds.length === 0) {
      throw new ApplicationAuthorityError('AUTHORITY_GRANT_CONFLICT', `Grant ${record.id} must contain at least one operation.`);
    }
    if (!record.catalogRevision.trim() || !record.authorityRevision.trim()) {
      throw new ApplicationAuthorityError('AUTHORITY_GRANT_CONFLICT', `Grant ${record.id} must pin catalog and authority revisions.`);
    }
    const indexedPermission = record.permissionId && index
      ? index.permissionsById.get(record.permissionId)
      : undefined;
    const permission = record.permissionId
      ? (index
          ? (indexedPermission && !indexedPermission.retiredAt ? indexedPermission : undefined)
          : state.permissions.find((candidate) => candidate.id === record.permissionId && !candidate.retiredAt))
      : undefined;
    if (record.permissionId && !permission) {
      throw new ApplicationAuthorityError('AUTHORITY_PERMISSION_UNAVAILABLE', `Grant ${record.id} references unavailable permission ${record.permissionId}.`);
    }
    if (permission) {
      if (permission.catalogRevision !== record.catalogRevision) {
        throw new ApplicationAuthorityError('AUTHORITY_CATALOG_MIGRATION_INVALID', `Grant ${record.id} and permission ${permission.id} must pin the same catalog revision.`);
      }
      assertAuthorizationUseSubset(record.authorizationUse, permission.authorizationUse, record.id);
      assertSubset(record.operationIds, permission.operationIds, 'operation', record.id);
      assertScopeNotBroader(record.scope, permission.scope, record.id);
      assertSubset(record.audiences ?? [], permission.audiences ?? record.audiences ?? [], 'audience', record.id);
      assertSubset(record.transports ?? [], permission.transports ?? record.transports ?? [], 'transport', record.id);
      if (options.requireGrantablePermission && !permission.grantable) {
        throw new ApplicationAuthorityError('AUTHORITY_PERMISSION_NOT_GRANTABLE', `Permission ${permission.id} cannot be assigned at runtime.`);
      }
    }
    if (options.requireGrantablePermission) {
      if (!permission) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_UNAVAILABLE',
          `Runtime grant ${record.id} must derive from one grantable permission.`,
        );
      }
      const issuerGrant = state.grants.find((candidate) =>
        sameIdentity(candidate.identity, record.issuedBy)
        && candidate.canGrant === true
        && !candidate.revokedAt
        && !isExpired(candidate.expiresAt, this.#now())
        && candidate.catalogRevision === record.catalogRevision
        && candidate.permissionId === permission.id);
      if (!issuerGrant) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_PERMISSION_NOT_GRANTABLE',
          `Identity ${record.issuedBy.id} has no active canGrant authority for permission ${permission.id}.`,
        );
      }
      assertAuthorizationUseSubset(record.authorizationUse, issuerGrant.authorizationUse, record.id);
      assertSubset(record.operationIds, issuerGrant.operationIds, 'operation', record.id);
      assertScopeNotBroader(record.scope, issuerGrant.scope, record.id);
      assertSubset(
        record.audiences ?? [],
        issuerGrant.audiences ?? record.audiences ?? [],
        'audience',
        record.id,
      );
      assertSubset(
        record.transports ?? [],
        issuerGrant.transports ?? record.transports ?? [],
        'transport',
        record.id,
      );
      if (
        record.expiresAt
        && issuerGrant.expiresAt
        && record.expiresAt > issuerGrant.expiresAt
      ) {
        throw new ApplicationAuthorityError(
          'AUTHORITY_GRANT_CONFLICT',
          `Runtime grant ${record.id} cannot outlive issuer grant ${issuerGrant.id}.`,
        );
      }
    }
    if (record.delegationId) {
      const delegation = index
        ? index.delegationsById.get(record.delegationId)
        : state.delegations.find((candidate) => candidate.id === record.delegationId);
      if (!delegation || delegation.revokedAt || isExpired(delegation.expiresAt, this.#now())) {
        throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_UNAVAILABLE', `Delegation ${record.delegationId} is unavailable.`);
      }
      assertAuthorizationUseSubset(record.authorizationUse, delegation.authorizationUse, record.id);
      assertSubset(record.operationIds, delegation.operationIds, 'operation', record.id);
      assertSubset(record.audiences ?? [], delegation.audiences ?? record.audiences ?? [], 'audience', record.id);
      assertSubset(record.transports ?? [], delegation.transports ?? record.transports ?? [], 'transport', record.id);
      if (record.maximumUses !== undefined && delegation.maximumUses !== undefined && record.maximumUses > delegation.maximumUses) {
        throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_BROADENING', `Grant ${record.id} exceeds delegation ${delegation.id} maximum uses.`);
      }
      if (record.expiresAt && delegation.expiresAt && record.expiresAt > delegation.expiresAt) {
        throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_BROADENING', `Grant ${record.id} outlives delegation ${delegation.id}.`);
      }
      assertScopeNotBroader(record.scope, delegation.scope, record.id);
    }
    if (record.outcomeId) {
      const outcome = index
        ? index.outcomesById.get(record.outcomeId)
        : state.outcomes.find((candidate) => candidate.id === record.outcomeId);
      if (!outcome) {
        throw new ApplicationAuthorityError('AUTHORITY_OUTCOME_UNAVAILABLE', `Grant ${record.id} references unavailable outcome ${record.outcomeId}.`);
      }
      if (sameIdentity(outcome.verifier, record.identity) || record.operationIds.includes(outcome.observationOperationId)) {
        throw new ApplicationAuthorityError('AUTHORITY_OUTCOME_SELF_VERIFICATION', `Grant ${record.id} cannot verify its own required outcome.`);
      }
    }
  }

  async delegate(record: ApplicationDelegationRecord, parentGrant: ApplicationGrantRecord): Promise<ApplicationDelegationRecord> {
    return this.#repository.transaction(async () => {
      if (parentGrant.revokedAt || isExpired(parentGrant.expiresAt, this.#now())) {
        throw new ApplicationAuthorityError('AUTHORITY_GRANT_UNAVAILABLE', `Grant ${parentGrant.id} cannot be delegated because it is inactive.`);
      }
      assertAuthorizationUseSubset(record.authorizationUse, parentGrant.authorizationUse, record.id);
      assertSubset(record.operationIds, parentGrant.operationIds, 'operation', record.id);
      assertSubset(record.audiences ?? [], parentGrant.audiences ?? record.audiences ?? [], 'audience', record.id);
      assertSubset(record.transports ?? [], parentGrant.transports ?? record.transports ?? [], 'transport', record.id);
      assertScopeNotBroader(record.scope, parentGrant.scope, record.id);
      if (record.expiresAt && parentGrant.expiresAt && record.expiresAt > parentGrant.expiresAt) {
        throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_BROADENING', `Delegation ${record.id} outlives grant ${parentGrant.id}.`);
      }
      await this.#repository.putDelegation(record);
      return record;
    });
  }

  async #currentRevision(): Promise<ApplicationAuthorityRevisionId> {
    if (this.#repository.currentRevision) return this.#repository.currentRevision();
    return (await this.#repository.snapshot()).revision;
  }

  async admitAnonymousQuery(request: {
    readonly catalog: ApplicationOperationCatalog;
    readonly operationId: ApplicationOperationId;
    readonly audience: string;
    readonly inputDigest: string;
    readonly trustedContextDigest: string;
  }): Promise<ApplicationAnonymousQueryPrincipal> {
    const operation = request.catalog.operations.find(value => value.id === request.operationId);
    if ((request.catalog.state !== 'active' && request.catalog.state !== 'draining')
      || !operation || operation.kind !== 'query'
      || operation.authority.classification !== 'public' || operation.authority.anonymousAccess !== true) {
      throw new Error('ANONYMOUS_QUERY_NOT_ENABLED');
    }
    const revision = await this.#currentRevision();
    const now = this.#now();
    return Object.freeze({
      kind: 'anonymous', id: `anonymous:${request.operationId}`,
      queryOperationId: request.operationId, audience: [request.audience],
      inputDigest: request.inputDigest, trustedContextDigest: request.trustedContextDigest,
      catalogRevision: request.catalog.revision, authorityRevision: revision,
      admittedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    });
  }

  /**
   * Framework-managed anonymous intake subject for one append-only
   * `model.create` operation declared `.public({ anonymous: true })`. The
   * principal is identical for every visitor of the operation: no address,
   * pseudonym, session, role or attribute enters it.
   */
  async admitAnonymousIntake(request: {
    readonly catalog: ApplicationOperationCatalog;
    readonly operationId: ApplicationOperationId;
    readonly audience: string;
    readonly trustedContextDigest: string;
  }): Promise<ApplicationAnonymousIntakePrincipal> {
    const operation = request.catalog.operations.find(value => value.id === request.operationId);
    if ((request.catalog.state !== 'active' && request.catalog.state !== 'draining')
      || !operation || !isAnonymousIntakeOperation(operation)) {
      throw new Error('ANONYMOUS_INTAKE_NOT_ENABLED');
    }
    const revision = await this.#currentRevision();
    const now = this.#now();
    const id = `anonymous:${request.operationId}`;
    return Object.freeze({
      kind: 'anonymous', id,
      identity: Object.freeze({ id, kind: 'anonymous', issuer: applicationAnonymousIntakeIssuer, subject: request.operationId }),
      authenticationMethod: applicationAnonymousIntakeAuthenticationMethod,
      audience: Object.freeze([request.audience]), trustedContextDigest: request.trustedContextDigest,
      catalogRevision: request.catalog.revision, authorityRevision: revision,
      admittedAt: now.toISOString(), expiresAt: new Date(now.getTime() + anonymousIntakeLifetimeMs).toISOString(),
      intakeOperationId: request.operationId,
    });
  }

  /** Canonical admission of one anonymous intake command: no grant, role or delegation is consulted. */
  async authorizeAnonymousIntake(request: Omit<ApplicationAuthorizationRequest, 'principal'> & {
    readonly principal: ApplicationAnonymousIntakePrincipal;
  }): Promise<ApplicationAuthorizationReceipt | false> {
    return this.#repository.transaction(async () => {
      const now = this.#now();
      const current = await this.#repository.snapshot();
      const { principal, operation, catalog } = request;
      // Resolve from the current catalog, never caller-provided operation metadata.
      const canonical = catalog.operations.find(value => value.id === operation.id);
      if (!canonical || (catalog.state !== 'active' && catalog.state !== 'draining')
        || !isAnonymousIntakeOperation(canonical)
        || !isApplicationAnonymousIntakePrincipal(principal) || principal.intakeOperationId !== canonical.id
        || principal.catalogRevision !== catalog.revision || principal.authorityRevision !== current.revision
        || principal.trustedContextDigest !== request.trustedContextDigest
        || !principal.audience.includes(request.audience) || request.transport !== 'http'
        || !Number.isFinite(Date.parse(principal.expiresAt)) || Date.parse(principal.expiresAt) <= now.getTime()
        || (canonical.authority.audiences && !canonical.authority.audiences.includes(request.audience))
        || (canonical.authority.transports && !canonical.authority.transports.includes(request.transport))
        || intersectApplicationScopes(canonical.authority.defaultScope, request.target, ...(request.scopeEvidence ?? [])).kind === 'none') return false;
      const receipt: ApplicationAuthorizationReceipt = {
        apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: this.#id(),
        application: request.application, operationId: canonical.id, operationVersion: canonical.version,
        catalogRevision: catalog.revision, authorityRevision: current.revision,
        principal, trustedContextDigest: request.trustedContextDigest,
        matchedPermissionIds: [], matchedGrantIds: [], inputDigest: request.inputDigest,
        target: request.target, scopeEvidence: request.scopeEvidence ?? [],
        audience: request.audience, transport: request.transport,
        admittedAt: now.toISOString(), expiresAt: principal.expiresAt,
      };
      if (request.commandId) {
        await this.#repository.putCatalogReference?.(catalog.revision, 'envelope', request.commandId, [canonical.id]);
      }
      await this.#audit('authorization.allowed', current.revision, {
        operationId: canonical.id, details: { receiptId: receipt.id, subjectKind: 'anonymous' },
      });
      return receipt;
    });
  }

  /**
   * Canonical query-only admission without identity grants, delegation, or
   * authority writes. Runs lock-free with a 1-row revision check so concurrent
   * anonymous public reads never serialize behind the authority write lock.
   */
  async authorizeAnonymousQuery(request: Omit<ApplicationAuthorizationRequest, 'principal'> & {
    readonly principal: ApplicationAnonymousQueryPrincipal;
  }): Promise<ApplicationAuthorizationReceipt<ApplicationAnonymousQueryPrincipal> | false> {
    const now = this.#now();
    const currentRevision = await this.#currentRevision();
    const { principal, operation, catalog } = request;
    // Resolve from the current catalog, never caller-provided public metadata.
    const canonical = catalog.operations.find(value => value.id === operation.id);
    if (!canonical || (catalog.state !== 'active' && catalog.state !== 'draining')
      || canonical.kind !== 'query' || canonical.authority.classification !== 'public'
      || canonical.authority.anonymousAccess !== true
      || principal.kind !== 'anonymous' || principal.queryOperationId !== canonical.id
      || principal.catalogRevision !== catalog.revision || principal.authorityRevision !== currentRevision
      || principal.inputDigest !== request.inputDigest || principal.trustedContextDigest !== request.trustedContextDigest
      || !principal.audience.includes(request.audience) || (request.transport !== 'http' && request.transport !== 'mcp')
      || !Number.isFinite(Date.parse(principal.expiresAt)) || Date.parse(principal.expiresAt) <= now.getTime()
      || Object.keys(principal).some(key => !['kind', 'id', 'audience', 'trustedContextDigest', 'catalogRevision', 'authorityRevision', 'admittedAt', 'expiresAt', 'queryOperationId', 'inputDigest'].includes(key))
      || (canonical.authority.audiences && !canonical.authority.audiences.includes(request.audience))
      || (canonical.authority.transports && !canonical.authority.transports.includes(request.transport))
      || intersectApplicationScopes(canonical.authority.defaultScope, request.target, ...(request.scopeEvidence ?? [])).kind === 'none') return false;
    return {
      apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: this.#id(),
      application: request.application, operationId: canonical.id, operationVersion: canonical.version,
      catalogRevision: catalog.revision, authorityRevision: currentRevision,
      principal, trustedContextDigest: request.trustedContextDigest,
      matchedPermissionIds: [], matchedGrantIds: [], inputDigest: request.inputDigest,
      target: request.target, scopeEvidence: request.scopeEvidence ?? [],
      audience: request.audience, transport: request.transport,
      admittedAt: now.toISOString(), expiresAt: principal.expiresAt,
    };
  }

  #runReadOnlyTransaction<T>(work: () => Promise<T>): Promise<T> {
    return this.#repository.readOnlyTransaction
      ? this.#repository.readOnlyTransaction(work)
      : work();
  }

  async authorize(request: ApplicationAuthorizationRequest): Promise<ApplicationAuthorizationResult> {
    if (this.#readOnly) {
      return this.#runReadOnlyTransaction(() => this.#authorizeCurrent(request, { readOnly: true }));
    }
    return this.#repository.transaction(() => this.#authorizeCurrent(request, { readOnly: false }));
  }

  async #authorizeCurrent(
    request: ApplicationAuthorizationRequest,
    options: { readonly readOnly: boolean } = { readOnly: false },
  ): Promise<ApplicationAuthorizationResult> {
    assertAuthorizationUse(request.authorizationUse);
    const resultRead = request.authorizationUse === 'result-read';
    const skipWrites = resultRead || options.readOnly;
    if (String(Reflect.get(request.principal, 'kind')) === 'anonymous') return deny('AUTHORIZATION_NO_GRANT', 'Anonymous subjects require the explicit query-only admission boundary.');

      const now = this.#now();
      const denyAuthorization = async (
        code: ApplicationAuthorizationDenialCode,
        message: string,
      ): Promise<
        Extract<ApplicationAuthorizationResult, { readonly allowed: false }>
      > => {
        const denied = deny(code, message);
        if (!skipWrites) await this.#audit(
          'authorization.denied',
          request.principal.authorityRevision,
          {
            principal: request.principal.identity,
            operationId: request.operation.id,
            ...(request.targetDigest
              ? { targetDigest: request.targetDigest }
              : {}),
            details: {
              code,
              audience: request.audience,
              transport: request.transport,
            },
          },
        );
        return denied;
      };
      if (request.catalog.state !== 'active' && request.catalog.state !== 'draining') {
        return denyAuthorization('AUTHORIZATION_CATALOG_INACTIVE', `Catalog ${request.catalog.revision} is ${request.catalog.state}.`);
      }
      if (!request.catalog.operations.some((operation) => operation.id === request.operation.id)
        || request.principal.catalogRevision !== request.catalog.revision) {
        return denyAuthorization('AUTHORIZATION_OPERATION_MISMATCH', `Principal and operation must resolve through catalog ${request.catalog.revision}.`);
      }
      if (request.operation.authority.classification === 'unclassified') {
        return denyAuthorization('AUTHORIZATION_OPERATION_UNCLASSIFIED', `Operation ${request.operation.id} has no authority classification.`);
      }
      if (resultRead && isExpired(request.principal.expiresAt, now)) {
        return denyAuthorization('AUTHORIZATION_GRANT_EXPIRED', 'Reader identity expired.');
      }
      if (request.principal.trustedContextDigest !== request.trustedContextDigest) {
        return denyAuthorization('AUTHORIZATION_CONTEXT_MISMATCH', 'Trusted request context does not match the admitted principal.');
      }
      if (!request.principal.audience.includes(request.audience)) {
        return denyAuthorization('AUTHORIZATION_AUDIENCE_DENIED', `Principal ${request.principal.id} was not admitted for audience ${request.audience}.`);
      }
      if (request.operation.authority.audiences && !request.operation.authority.audiences.includes(request.audience)) {
        return denyAuthorization('AUTHORIZATION_AUDIENCE_DENIED', `Audience ${request.audience} is outside operation ${request.operation.id}.`);
      }
      if (request.operation.authority.transports && !request.operation.authority.transports.includes(request.transport)) {
        return denyAuthorization('AUTHORIZATION_TRANSPORT_DENIED', `Transport ${request.transport} is outside operation ${request.operation.id}.`);
      }
      if (!resultRead && request.operation.authority.classification === 'application-policy'
        && request.applicationPolicyAllowed !== true) {
        return denyAuthorization('AUTHORIZATION_POLICY_DENIED', `Application policy denied ${request.operation.id}.`);
      }
      if (resultRead && !isProvableResultReadScope(request.target, request.scopeEvidence ?? [], request.operation.authority.defaultScope)) {
        return denyAuthorization('AUTHORIZATION_SCOPE_EMPTY', 'Reader target is not proved within operation scope.');
      }
      const state = authorityOnCatalogRevision(await this.#repository.snapshot(), request.catalog.revision);
      const principalRoles = new Set(request.principal.roles ?? []);
      const identityAssignments = (state.roleAssignments ?? []).filter((assignment) =>
        sameIdentity(assignment.identity, request.principal.identity));
      const activeAssignments = identityAssignments.filter((assignment) =>
        !assignment.revokedAt && !isExpired(assignment.expiresAt, now));
      const revokedAssignmentRoleIds = new Set(
        identityAssignments.filter((assignment) => Boolean(assignment.revokedAt)).map((assignment) => assignment.roleId),
      );
      const expiredAssignmentRoleIds = new Set(
        identityAssignments
          .filter((assignment) => !assignment.revokedAt && isExpired(assignment.expiresAt, now))
          .map((assignment) => assignment.roleId),
      );
      const assignmentByPermissionId = new Map<string, ApplicationRoleAssignmentRecord>();
      for (const assignment of activeAssignments) {
        const role = state.roles.find((candidate) => candidate.id === assignment.roleId && !candidate.retiredAt);
        if (!role) continue;
        for (const permissionId of role.permissionIds) {
          const current = assignmentByPermissionId.get(permissionId);
          if (!current || (!assignment.expiresAt && Boolean(current.expiresAt))) {
            assignmentByPermissionId.set(permissionId, assignment);
          }
        }
      }
      const rolePermissionIds = new Set(
        state.roles
          .filter(
            (role) =>
              !role.retiredAt
              && principalRoles.has(role.name),
          )
          .flatMap((role) => role.permissionIds),
      );
      const candidateRolePermissionIds = new Set([
        ...rolePermissionIds,
        ...assignmentByPermissionId.keys(),
      ]);
      const closedRolePermission = (roleIds: ReadonlySet<string>): boolean => {
        if (roleIds.size === 0) return false;
        const closedPermissionIds = new Set(
          state.roles
            .filter((role) => !role.retiredAt && roleIds.has(role.id))
            .flatMap((role) => role.permissionIds),
        );
        return state.permissions.some(
          (permission) =>
            closedPermissionIds.has(permission.id)
            && !permission.retiredAt
            && permission.catalogRevision === request.catalog.revision
            && permission.operationIds.includes(request.operation.id)
            && authorizationUseAllows(permission.authorizationUse, request.authorizationUse)
            && (!permission.audiences || permission.audiences.includes(request.audience))
            && (!permission.transports || permission.transports.includes(request.transport)),
        );
      };
      type ScopedRolePermission = ApplicationPermissionRecord & {
        readonly readerGrantId?: string;
        readonly assignmentExpiresAt?: string;
      };
      const rolePermissions: readonly ScopedRolePermission[] =
        !resultRead && (request.operation.authority.classification === 'public'
        || request.operation.authority.classification === 'application-policy')
          ? []
          : state.permissions.filter(
              (permission) =>
                candidateRolePermissionIds.has(permission.id)
                && !permission.retiredAt
                && permission.catalogRevision === request.catalog.revision
                && permission.operationIds.includes(request.operation.id)
                && authorizationUseAllows(permission.authorizationUse, request.authorizationUse)
                && (!permission.audiences
                  || permission.audiences.includes(request.audience))
                && (!permission.transports
                  || permission.transports.includes(request.transport)),
            ).flatMap((permission): readonly ScopedRolePermission[] => {
              const assignment = assignmentByPermissionId.get(permission.id);
              if (assignment) {
                return [{
                  ...permission,
                  readerGrantId: assignment.id,
                  ...(assignment.expiresAt ? { assignmentExpiresAt: assignment.expiresAt } : {}),
                }];
              }
              // Preserve existing invocation role matching. Independent result
              // reads require current canonical backing even for an invocation
              // permission; a stale admitted role claim is not current authority.
              if (!resultRead) return [permission];
              // Neither reader nor invocation roles may expand a narrower backing
              // grant into the permission's full scope/catalog/operation set.
              return state.grants.filter(grant => grant.permissionId === permission.id
                && sameIdentity(grant.identity, request.principal.identity) && !grant.revokedAt
                && !isExpired(grant.expiresAt, now) && grant.catalogRevision === request.catalog.revision
                && grant.operationIds.includes(request.operation.id)
                && authorizationUseAllows(grant.authorizationUse, 'result-read')
                && (grant.authorizationUse !== 'result-read' || grant.maximumUses === undefined)
                && (!grant.audiences || grant.audiences.includes(request.audience))
                && (!grant.transports || grant.transports.includes(request.transport)))
                .map(grant => ({ ...permission, readerGrantId: grant.id,
                  scope: intersectApplicationScopes(permission.scope, grant.scope) }))
                .filter(permission => isProvableResultReadScope(request.target, request.scopeEvidence ?? [], permission.scope));
            });
      const candidates = !resultRead && (request.operation.authority.classification === 'public'
        || request.operation.authority.classification === 'application-policy')
        ? []
        : state.grants.filter((grant) =>
          sameIdentity(grant.identity, request.principal.identity)
          && grant.catalogRevision === request.catalog.revision
          && grant.operationIds.includes(request.operation.id)
          && authorizationUseAllows(grant.authorizationUse, request.authorizationUse)
          && (grant.authorizationUse !== 'result-read' || grant.maximumUses === undefined)
          && (!resultRead || !grant.permissionId || state.permissions.some(permission =>
            permission.id === grant.permissionId && !permission.retiredAt
            && permission.catalogRevision === request.catalog.revision && permission.operationIds.includes(request.operation.id)
            && authorizationUseAllows(permission.authorizationUse, 'result-read')
            && (!permission.audiences || permission.audiences.includes(request.audience))
            && (!permission.transports || permission.transports.includes(request.transport))
            && isProvableResultReadScope(request.target, request.scopeEvidence ?? [], permission.scope)))
          && (!grant.audiences || grant.audiences.includes(request.audience))
          && (!grant.transports || grant.transports.includes(request.transport)));
      if ((resultRead || (request.operation.authority.classification !== 'public'
        && request.operation.authority.classification !== 'application-policy'))
        && candidates.length === 0
        && rolePermissions.length === 0) {
        if (closedRolePermission(revokedAssignmentRoleIds)) {
          return denyAuthorization('AUTHORIZATION_GRANT_REVOKED', `Every matching role assignment for ${request.operation.id} is revoked.`);
        }
        if (closedRolePermission(expiredAssignmentRoleIds)) {
          return denyAuthorization('AUTHORIZATION_GRANT_EXPIRED', `Every matching role assignment for ${request.operation.id} is expired.`);
        }
        return denyAuthorization('AUTHORIZATION_NO_GRANT', `Principal ${request.principal.identity.id} has no grant for ${request.operation.id}.`);
      }
      const grant = candidates.find((candidate) => !candidate.revokedAt && !isExpired(candidate.expiresAt, now)
        && (resultRead ? isProvableResultReadScope(request.target, request.scopeEvidence ?? [], candidate.scope)
          : intersectApplicationScopes(request.operation.authority.defaultScope, request.target,
            ...(request.scopeEvidence ?? []), candidate.scope).kind !== 'none'));
      const rolePermission = rolePermissions.find(
        (permission) =>
          resultRead ? isProvableResultReadScope(request.target, request.scopeEvidence ?? [], permission.scope)
            : intersectApplicationScopes(request.operation.authority.defaultScope, request.target,
              ...(request.scopeEvidence ?? []), permission.scope).kind !== 'none',
      );
      if (!grant && !rolePermission && candidates.length === 0 && rolePermissions.length > 0) {
        return denyAuthorization(
          'AUTHORIZATION_SCOPE_EMPTY',
          `Every role permission for ${request.operation.id} excludes the requested target.`,
        );
      }
      if (!grant && !rolePermission && candidates.some((candidate) => candidate.revokedAt)) {
        return denyAuthorization('AUTHORIZATION_GRANT_REVOKED', `Every matching grant for ${request.operation.id} is revoked.`);
      }
      if (!grant && !rolePermission && candidates.some((candidate) => isExpired(candidate.expiresAt, now))) {
        return denyAuthorization('AUTHORIZATION_GRANT_EXPIRED', `Every matching grant for ${request.operation.id} is expired.`);
      }
      if ((resultRead || (request.operation.authority.classification !== 'public'
        && request.operation.authority.classification !== 'application-policy')) && !grant && !rolePermission) {
        return denyAuthorization('AUTHORIZATION_SCOPE_EMPTY', 'Current authority excludes this target.');
      }
      const scope = intersectApplicationScopes(
        request.operation.authority.defaultScope,
        request.target,
        ...(request.scopeEvidence ?? []),
        ...(grant ? [grant.scope] : []),
        ...(rolePermission ? [rolePermission.scope] : []),
      );
      if (scope.kind === 'none') return denyAuthorization('AUTHORIZATION_SCOPE_EMPTY', `Authority intersection is empty: ${scope.reason}.`);

      let reservation: ApplicationGrantReservation | undefined;
      if (options.readOnly && !resultRead && grant?.maximumUses !== undefined) {
        throw new Error('AUTHORITY_READ_ONLY_BOUNDED_GRANT_UNSUPPORTED: bounded-use grants require a writable authority runtime to record reservations.');
      }
      if (!skipWrites && grant?.maximumUses !== undefined) {
        if (!request.idempotencyKey || !request.commandId || !request.targetDigest) {
          throw new ApplicationAuthorityError('AUTHORITY_RESERVATION_REQUIRED', `Bounded grant ${grant.id} requires idempotencyKey, commandId, and targetDigest.`);
        }
        const sameRetry = state.reservations.find((candidate) =>
          candidate.grantId === grant.id
          && candidate.idempotencyKey === request.idempotencyKey
          && candidate.operationId === request.operation.id
          && candidate.targetDigest === request.targetDigest);
        if (sameRetry) {
          reservation = sameRetry;
        } else {
          const consumed = state.reservations.filter((candidate) =>
            candidate.grantId === grant.id
            && !['released', 'expired'].includes(candidate.state));
          if (consumed.length >= grant.maximumUses) {
            return denyAuthorization('AUTHORIZATION_GRANT_EXHAUSTED', `Grant ${grant.id} has no remaining uses.`);
          }
          const timestamp = now.toISOString();
          reservation = {
            apiVersion: 'archimancy.grantReservation/v1alpha1',
            id: this.#id(),
            grantId: grant.id,
            idempotencyKey: request.idempotencyKey,
            commandId: request.commandId,
            operationId: request.operation.id,
            targetDigest: request.targetDigest,
            authorityRevision: request.principal.authorityRevision,
            state: 'reserved',
            reservedAt: timestamp,
            updatedAt: timestamp,
            uncertainEffect: false,
          };
          await this.#repository.putReservation(reservation);
          await this.#audit('grant.reserved', request.principal.authorityRevision, {
            principal: request.principal.identity,
            operationId: request.operation.id,
            targetDigest: request.targetDigest,
            details: { grantId: grant.id, reservationId: reservation.id },
          });
        }
      }
      const effectiveGrantExpiry = grant?.expiresAt ?? rolePermission?.assignmentExpiresAt;
      const receiptExpiresAt = resultRead
        ? (request.principal.expiresAt && effectiveGrantExpiry
            ? (Date.parse(request.principal.expiresAt) <= Date.parse(effectiveGrantExpiry) ? request.principal.expiresAt : effectiveGrantExpiry)
            : (request.principal.expiresAt ?? effectiveGrantExpiry))
        : effectiveGrantExpiry;
      const receipt: ApplicationAuthorizationReceipt = {
        apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
        ...(resultRead ? { authorizationUse: 'result-read' as const } : {}),
        id: this.#id(),
        application: request.application,
        operationId: request.operation.id,
        operationVersion: request.operation.version,
        catalogRevision: request.catalog.revision,
        authorityRevision: request.principal.authorityRevision,
        principal: request.principal,
        trustedContextDigest: request.trustedContextDigest,
        matchedPermissionIds: [
          ...new Set([
            ...(grant?.permissionId ? [grant.permissionId] : []),
            ...(rolePermission ? [rolePermission.id] : []),
          ]),
        ],
        matchedGrantIds: [...new Set([...(grant ? [grant.id] : []),
          ...(rolePermission?.readerGrantId ? [rolePermission.readerGrantId] : [])])],
        inputDigest: request.inputDigest,
        target: request.target,
        scopeEvidence: request.scopeEvidence ?? [],
        audience: request.audience,
        transport: request.transport,
        admittedAt: now.toISOString(),
        ...(receiptExpiresAt ? { expiresAt: receiptExpiresAt } : {}),
        ...(reservation ? { reservationId: reservation.id } : {}),
      };
      if (!skipWrites && request.commandId) {
        await this.#repository.putCatalogReference?.(
          request.catalog.revision,
          'envelope',
          request.commandId,
          [request.operation.id],
        );
      }
      if (!skipWrites) await this.#audit('authorization.allowed', request.principal.authorityRevision, {
        principal: request.principal.identity,
        operationId: request.operation.id,
        details: { receiptId: receipt.id, grantIds: receipt.matchedGrantIds },
        ...(request.targetDigest ? { targetDigest: request.targetDigest } : {}),
      });
      return { allowed: true, receipt, ...(reservation ? { reservation } : {}) };
  }

  async transitionReservation(
    reservationId: string,
    state: ApplicationGrantReservation['state'],
    options: { readonly uncertainEffect?: boolean } = {},
  ): Promise<ApplicationGrantReservation> {
    return this.#repository.transaction(async () => {
      const reservation = (await this.#repository.snapshot()).reservations.find((candidate) => candidate.id === reservationId);
      if (!reservation) throw new ApplicationAuthorityError('AUTHORITY_RESERVATION_NOT_FOUND', `Reservation ${reservationId} does not exist.`);
      assertReservationTransition(reservation.state, state);
      const updated: ApplicationGrantReservation = {
        ...reservation,
        state,
        updatedAt: this.#now().toISOString(),
        uncertainEffect: options.uncertainEffect ?? reservation.uncertainEffect,
      };
      await this.#repository.putReservation(updated);
      return updated;
    });
  }

  async revalidateReceipt(
    receipt: ApplicationAuthorizationReceipt,
    catalog: ApplicationOperationCatalog,
    boundary: 'execution' | 'protected-step' | 'pre-commit' | 'result-read' | 'subscription-resume',
    trustedContextDigest: string,
  ): Promise<ApplicationAuthorizationResult> {
    const work = async (): Promise<ApplicationAuthorizationResult> => {
      const now = this.#now();
      if (catalog.revision !== receipt.catalogRevision || (catalog.state !== 'active' && catalog.state !== 'draining')) {
        return deny('AUTHORIZATION_CATALOG_INACTIVE', `Receipt ${receipt.id} references unavailable catalog ${receipt.catalogRevision}.`);
      }
      const operation = catalog.operations.find((candidate) =>
        candidate.id === receipt.operationId && candidate.version === receipt.operationVersion);
      if (!operation) {
        return deny('AUTHORIZATION_OPERATION_MISMATCH', `Receipt ${receipt.id} references an unknown operation version.`);
      }
      if (receipt.authorizationUse === 'result-read' && boundary !== 'result-read') {
        return deny('AUTHORIZATION_OPERATION_MISMATCH', 'Result-read authority cannot authorize effects.');
      }
      // An anonymous intake receipt stays valid only while its operation is still an anonymous intake.
      if (receipt.principal.kind === 'anonymous'
        && (!isApplicationAnonymousIntakePrincipal(receipt.principal) || receipt.principal.intakeOperationId !== operation.id
          || !isAnonymousIntakeOperation(operation) || receipt.matchedGrantIds.length > 0 || receipt.matchedPermissionIds.length > 0)) {
        return deny('AUTHORIZATION_OPERATION_MISMATCH', `Receipt ${receipt.id} is not an anonymous intake of ${operation.id}.`);
      }
      if (receipt.authorizationUse !== 'result-read' && !operation.authority.checks.includes(boundary)) {
        return { allowed: true, receipt };
      }
      if (receipt.trustedContextDigest !== trustedContextDigest
        || receipt.principal.trustedContextDigest !== trustedContextDigest) {
        return deny('AUTHORIZATION_CONTEXT_MISMATCH', `Receipt ${receipt.id} trusted context changed before ${boundary}.`);
      }
      // Durable effect receipts already enforced caller token/deadline at admission;
      // revalidation enforces live catalog, context, and backing grant revocation/expiry.
      const expiry = receipt.authorizationUse === 'result-read'
        || receipt.principal.kind === 'anonymous'
        || boundary === 'subscription-resume'
        ? (receipt.expiresAt ?? receipt.principal.expiresAt)
        : (receipt.expiresAt !== receipt.principal.expiresAt ? receipt.expiresAt : undefined);
      if (isExpired(expiry, now)) {
        return deny('AUTHORIZATION_GRANT_EXPIRED', `Receipt ${receipt.id} expired before ${boundary}.`);
      }
      if (receipt.authorizationUse === 'result-read'
        && !isProvableResultReadScope(receipt.target, receipt.scopeEvidence, operation.authority.defaultScope)) {
        return deny('AUTHORIZATION_SCOPE_EMPTY', 'Reader target is outside current operation scope.');
      }
      // The receipt names each grant with its own catalog revision; a revoked or narrowed grant is revoked or narrowed
      // there too.
      const state = authorityOnCatalogRevision(await this.#repository.snapshot(), receipt.catalogRevision);
      for (const grantId of receipt.matchedGrantIds) {
        const grant = state.grants.find((candidate) => candidate.id === grantId);
        if (grant) {
          if (grant.revokedAt) {
            return deny('AUTHORIZATION_GRANT_REVOKED', `Receipt ${receipt.id} grant ${grantId} is unavailable before ${boundary}.`);
          }
          if (isExpired(grant.expiresAt, now)) {
            return deny('AUTHORIZATION_GRANT_EXPIRED', `Receipt ${receipt.id} grant ${grantId} expired before ${boundary}.`);
          }
          if (!sameIdentity(grant.identity, receipt.principal.identity)
            || grant.catalogRevision !== receipt.catalogRevision || !grant.operationIds.includes(receipt.operationId)
            || !authorizationUseAllows(grant.authorizationUse, receipt.authorizationUse)
            || (receipt.authorizationUse === 'result-read'
              ? !isProvableResultReadScope(receipt.target, receipt.scopeEvidence, grant.scope)
              : intersectApplicationScopes(operation.authority.defaultScope, receipt.target,
                ...receipt.scopeEvidence, grant.scope).kind === 'none')) {
            return deny('AUTHORIZATION_SCOPE_EMPTY', 'Current grant cannot authorize this receipt.');
          }
          continue;
        }
        const assignment = (state.roleAssignments ?? []).find((candidate) => candidate.id === grantId);
        if (!assignment || assignment.revokedAt) {
          return deny('AUTHORIZATION_GRANT_REVOKED', `Receipt ${receipt.id} grant ${grantId} is unavailable before ${boundary}.`);
        }
        if (isExpired(assignment.expiresAt, now)) {
          return deny('AUTHORIZATION_GRANT_EXPIRED', `Receipt ${receipt.id} role assignment ${grantId} expired before ${boundary}.`);
        }
        if (!sameIdentity(assignment.identity, receipt.principal.identity)) {
          return deny('AUTHORIZATION_SCOPE_EMPTY', 'Current role assignment cannot authorize this receipt.');
        }
        const role = state.roles.find((candidate) => candidate.id === assignment.roleId);
        if (!role || role.retiredAt) {
          return deny('AUTHORIZATION_GRANT_REVOKED', `Receipt ${receipt.id} role ${assignment.roleId} is unavailable before ${boundary}.`);
        }
        const rolePermissionIds = new Set(role.permissionIds);
        const candidatePermissionIds = new Set(
          receipt.matchedPermissionIds.length > 0
            ? receipt.matchedPermissionIds.filter((permissionId) => rolePermissionIds.has(permissionId))
            : rolePermissionIds,
        );
        const matchingPermissions = state.permissions.filter((permission) =>
          candidatePermissionIds.has(permission.id)
          && !permission.retiredAt
          && permission.catalogRevision === receipt.catalogRevision
          && permission.operationIds.includes(receipt.operationId)
          && authorizationUseAllows(permission.authorizationUse, receipt.authorizationUse)
          && (!permission.audiences || permission.audiences.includes(receipt.audience))
          && (!permission.transports || permission.transports.includes(receipt.transport)));
        if (matchingPermissions.length === 0) {
          return deny('AUTHORIZATION_GRANT_REVOKED', `Receipt ${receipt.id} role ${role.name} no longer grants ${receipt.operationId} before ${boundary}.`);
        }
        const scopeMatches = matchingPermissions.some((permission) =>
          receipt.authorizationUse === 'result-read'
            ? isProvableResultReadScope(receipt.target, receipt.scopeEvidence, permission.scope)
            : intersectApplicationScopes(operation.authority.defaultScope, receipt.target,
              ...receipt.scopeEvidence, permission.scope).kind !== 'none');
        if (!scopeMatches) {
          return deny('AUTHORIZATION_SCOPE_EMPTY', 'Current role assignment cannot authorize this receipt.');
        }
      }
      if (receipt.authorizationUse === 'result-read') {
        for (const permissionId of receipt.matchedPermissionIds) {
          const permission = state.permissions.find(candidate => candidate.id === permissionId);
          if (!permission || permission.retiredAt || permission.catalogRevision !== receipt.catalogRevision
            || !permission.operationIds.includes(receipt.operationId)
            || !authorizationUseAllows(permission.authorizationUse, 'result-read')
            || !isProvableResultReadScope(receipt.target, receipt.scopeEvidence, permission.scope)) {
            return deny('AUTHORIZATION_GRANT_REVOKED', 'Current reader permission is unavailable.');
          }
        }
        // Re-evaluate current canonical role/grant matching without reservations,
        // envelope/admission writes or a fallback to historical writer authority.
        const current = await this.#authorizeCurrent({ application: receipt.application, catalog, operation,
          principal: receipt.principal, target: receipt.target, scopeEvidence: receipt.scopeEvidence,
          audience: receipt.audience, transport: receipt.transport, inputDigest: receipt.inputDigest,
          trustedContextDigest, authorizationUse: 'result-read' }, { readOnly: this.#readOnly });
        if (!current.allowed) return current;
      }
      return { allowed: true, receipt };
    };
    return this.#readOnly
      ? this.#runReadOnlyTransaction(work)
      : this.#repository.transaction(work);
  }

  async createRevocationTombstone(record: ApplicationRevocationTombstone): Promise<ApplicationRevocationTombstone> {
    return this.#repository.transaction(async () => {
      if (record.provenAt || record.transferredByBreakGlassAt) {
        throw new ApplicationAuthorityError('AUTHORITY_REVOCATION_INVALID_STATE', `New revocation tombstone ${record.id} cannot already be completed.`);
      }
      if (record.obligations.length === 0) {
        throw new ApplicationAuthorityError('AUTHORITY_REVOCATION_INVALID_STATE', `Revocation tombstone ${record.id} requires at least one external neutralization obligation.`);
      }
      validateScopeOrThrow(record.scope, `tombstones.${record.id}.scope`);
      const state = await this.#repository.snapshot();
      const existing = state.tombstones.find((candidate) => candidate.id === record.id);
      if (existing) {
        if (stableJson(existing) === stableJson(record)) return existing;
        throw new ApplicationAuthorityError('AUTHORITY_REVOCATION_CONFLICT', `Revocation tombstone ${record.id} already exists with different obligations.`);
      }
      await this.#repository.putTombstone(record);
      return record;
    });
  }

  async observeRevocationObligation(
    tombstoneId: string,
    projection: string,
    observation: {
      readonly state: 'neutralized' | 'expiry-guaranteed' | 'failed';
      readonly providerRevision?: string;
      readonly observedAt: string;
      readonly guaranteedExpiryAt?: string;
      readonly diagnostic?: string;
    },
  ): Promise<ApplicationRevocationTombstone> {
    return this.#repository.transaction(async () => {
      const state = await this.#repository.snapshot();
      const tombstone = state.tombstones.find((candidate) => candidate.id === tombstoneId);
      if (!tombstone) throw new ApplicationAuthorityError('AUTHORITY_REVOCATION_UNAVAILABLE', `Revocation tombstone ${tombstoneId} does not exist.`);
      if (tombstone.provenAt || tombstone.transferredByBreakGlassAt) return tombstone;
      const matched = tombstone.obligations.some((candidate) => candidate.projection === projection);
      if (!matched) {
        throw new ApplicationAuthorityError('AUTHORITY_REVOCATION_UNAVAILABLE', `Revocation tombstone ${tombstoneId} has no ${projection} obligation.`);
      }
      if (observation.state === 'expiry-guaranteed' && !observation.guaranteedExpiryAt) {
        throw new ApplicationAuthorityError('AUTHORITY_REVOCATION_INVALID_STATE', `Expiry-guaranteed obligation ${projection} requires guaranteedExpiryAt.`);
      }
      const obligations = tombstone.obligations.map((candidate) =>
        candidate.projection === projection ? { ...candidate, ...observation } : candidate);
      const complete = obligations.every((candidate) =>
        candidate.state === 'neutralized'
        || (candidate.state === 'expiry-guaranteed' && candidate.guaranteedExpiryAt !== undefined));
      const updated: ApplicationRevocationTombstone = {
        ...tombstone,
        obligations,
        ...(complete ? { provenAt: this.#now().toISOString() } : {}),
      };
      await this.#repository.putTombstone(updated);
      await this.#audit(complete ? 'revocation.proven' : 'revocation.obligation-neutralized', tombstone.authorityRevision, {
        details: { tombstoneId, projection, state: observation.state },
      });
      return updated;
    });
  }

  async transferRevocationByBreakGlass(
    tombstoneId: string,
    principal: ApplicationIdentityReference,
    acknowledgement: string,
  ): Promise<ApplicationRevocationTombstone> {
    return this.#repository.transaction(async () => {
      if (!acknowledgement.trim()) {
        throw new ApplicationAuthorityError('AUTHORITY_BREAK_GLASS_ACKNOWLEDGEMENT_REQUIRED', 'Break-glass authority transfer requires an explicit acknowledgement.');
      }
      const tombstone = (await this.#repository.snapshot()).tombstones.find((candidate) => candidate.id === tombstoneId);
      if (!tombstone) throw new ApplicationAuthorityError('AUTHORITY_REVOCATION_UNAVAILABLE', `Revocation tombstone ${tombstoneId} does not exist.`);
      if (tombstone.provenAt) return tombstone;
      const updated: ApplicationRevocationTombstone = {
        ...tombstone,
        transferredByBreakGlassAt: this.#now().toISOString(),
        auditProvenance: [...tombstone.auditProvenance, acknowledgement],
      };
      await this.#repository.putTombstone(updated);
      await this.#audit('break-glass', tombstone.authorityRevision, {
        principal,
        details: { tombstoneId, acknowledgement },
      });
      return updated;
    });
  }

  async assertAuthorityTeardownSafe(application: string): Promise<void> {
    const pending = (await this.#repository.snapshot()).tombstones.filter((tombstone) =>
      tombstone.application === application && !tombstone.provenAt && !tombstone.transferredByBreakGlassAt);
    if (pending.length > 0) {
      throw new ApplicationAuthorityError(
        'AUTHORITY_REVOCATION_PENDING',
        `Application ${application} retains ${pending.length} unproven revocation tombstone(s): ${pending.map((candidate) => candidate.id).join(', ')}.`,
      );
    }
  }

  async revokeGrant(grantId: string, reason: string): Promise<ApplicationGrantRecord> {
    return this.#repository.transaction(() => this.#revokeGrant(grantId, reason));
  }

  async #revokeGrant(
    grantId: string,
    reason: string,
    existingGrant?: ApplicationGrantRecord,
  ): Promise<ApplicationGrantRecord> {
    const grant = existingGrant
      ?? (await this.#repository.snapshot()).grants.find((candidate) => candidate.id === grantId);
    if (!grant) throw new ApplicationAuthorityError('AUTHORITY_GRANT_UNAVAILABLE', `Grant ${grantId} does not exist.`);
    if (grant.revokedAt) return grant;
    const revoked = { ...grant, revokedAt: this.#now().toISOString(), reason: grant.reason ?? reason };
    await this.#putGrant(revoked, grant);
    await this.#audit('grant.revoked', grant.authorityRevision, {
      principal: grant.issuedBy,
      details: { grantId, reason },
    });
    return revoked;
  }

  async #audit(
    kind: ApplicationAuditEvent['kind'],
    authorityRevision: ApplicationAuthorityRevisionId,
    fields: Pick<ApplicationAuditEvent, 'principal' | 'operationId' | 'targetDigest'> & { readonly details: ApplicationAuditEvent['details'] },
  ): Promise<void> {
    await this.#repository.appendAudit({
      apiVersion: 'archimancy.audit/v1alpha1',
      id: this.#id(),
      kind,
      occurredAt: this.#now().toISOString(),
      authorityRevision,
      details: fields.details,
      ...(fields.principal ? { principal: fields.principal } : {}),
      ...(fields.operationId ? { operationId: fields.operationId } : {}),
      ...(fields.targetDigest ? { targetDigest: fields.targetDigest } : {}),
    });
  }

  async #putGrant(
    record: ApplicationGrantRecord,
    previousGrant?: ApplicationGrantRecord | null,
  ): Promise<void> {
    const previous = previousGrant !== undefined
      ? (previousGrant ?? undefined)
      : (await this.#repository.snapshot()).grants.find(
          (candidate) => candidate.id === record.id,
        );
    await this.#repository.putGrant(record);
    if (previous && previous.catalogRevision !== record.catalogRevision) {
      await this.#repository.removeCatalogReference?.(
        previous.catalogRevision,
        'grant',
        previous.id,
      );
    }
    if (record.revokedAt || isExpired(record.expiresAt, this.#now())) {
      await this.#repository.removeCatalogReference?.(record.catalogRevision, 'grant', record.id);
    } else {
      await this.#repository.putCatalogReference?.(
        record.catalogRevision,
        'grant',
        record.id,
        record.operationIds,
      );
    }
  }
}

interface AuthoritySnapshotIndex {
  readonly permissionsById: ReadonlyMap<string, ApplicationPermissionRecord>;
  readonly delegationsById: ReadonlyMap<string, ApplicationDelegationRecord>;
  readonly outcomesById: ReadonlyMap<string, ApplicationOutcomeDefinition>;
}

interface AuthorityReconciliationPlan {
  readonly outcomesToPut: readonly ApplicationOutcomeDefinition[];
  readonly permissionsToPut: readonly ApplicationPermissionRecord[];
  readonly rolesToPut: readonly ApplicationRoleRecord[];
  readonly grantsToPut: readonly {
    readonly record: ApplicationGrantRecord;
    readonly previous: ApplicationGrantRecord | null;
  }[];
  readonly expandedRoleGrants: readonly {
    readonly record: ApplicationGrantRecord;
    readonly roleId: string;
  }[];
  readonly permissionsToRetire: readonly ApplicationPermissionRecord[];
  readonly rolesToRetire: readonly ApplicationRoleRecord[];
  readonly grantsToRevoke: readonly {
    readonly record: ApplicationGrantRecord;
    readonly previous: ApplicationGrantRecord;
  }[];
  readonly hasChanges: boolean;
}

async function prepareAuthority<T>(
  repository: ApplicationAuthorityRepository,
  ready: () => Promise<T | undefined>,
  work: () => Promise<T>,
): Promise<T> {
  if (repository.preparationTransaction) {
    return repository.preparationTransaction(ready, work);
  }
  const prepared = await ready();
  if (prepared !== undefined) return prepared;
  return repository.transaction(work);
}

export class InMemoryApplicationAuthorityRepository implements ApplicationAuthorityRepository {
  #revision = 0;
  /** Within a transaction: whether it changed authority yet (its first change advances the revision). Undefined outside one. */
  #transactionChanged: boolean | undefined;
  readonly #permissions = new Map<string, ApplicationPermissionRecord>();
  readonly #roles = new Map<string, ApplicationRoleRecord>();
  readonly #roleAssignments = new Map<string, ApplicationRoleAssignmentRecord>();
  readonly #grants = new Map<string, ApplicationGrantRecord>();
  readonly #delegations = new Map<string, ApplicationDelegationRecord>();
  readonly #requests = new Map<string, ApplicationGrantRequestRecord>();
  readonly #approvals = new Map<string, ApplicationApprovalRecord>();
  readonly #outcomes = new Map<string, ApplicationOutcomeDefinition>();
  readonly #reservations = new Map<string, ApplicationGrantReservation>();
  readonly #tombstones = new Map<string, ApplicationRevocationTombstone>();
  readonly #audit: ApplicationAuditEvent[] = [];
  readonly #catalogReferences = new Map<string, Set<string>>();
  #tail = Promise.resolve();

  async snapshot(): Promise<ApplicationAuthoritySnapshot> {
    return clone({
      revision: String(this.#revision),
      permissions: [...this.#permissions.values()],
      roles: [...this.#roles.values()],
      roleAssignments: [...this.#roleAssignments.values()],
      grants: [...this.#grants.values()],
      delegations: [...this.#delegations.values()],
      requests: [...this.#requests.values()],
      approvals: [...this.#approvals.values()],
      outcomes: [...this.#outcomes.values()],
      reservations: [...this.#reservations.values()],
      tombstones: [...this.#tombstones.values()],
    });
  }

  async putPermission(record: ApplicationPermissionRecord): Promise<void> { this.#put(this.#permissions, record); }
  async putRole(record: ApplicationRoleRecord): Promise<void> { this.#put(this.#roles, record); }
  async putRoleAssignment(record: ApplicationRoleAssignmentRecord): Promise<void> { this.#put(this.#roleAssignments, record); }
  async putGrant(record: ApplicationGrantRecord): Promise<void> { this.#put(this.#grants, record); }
  async putDelegation(record: ApplicationDelegationRecord): Promise<void> { this.#put(this.#delegations, record); }
  async putRequest(record: ApplicationGrantRequestRecord): Promise<void> { this.#put(this.#requests, record); }
  async putApproval(record: ApplicationApprovalRecord): Promise<void> { this.#put(this.#approvals, record); }
  async putOutcome(record: ApplicationOutcomeDefinition): Promise<void> { this.#put(this.#outcomes, record); }
  async putReservation(record: ApplicationGrantReservation): Promise<void> { this.#put(this.#reservations, record); }
  async putTombstone(record: ApplicationRevocationTombstone): Promise<void> { this.#put(this.#tombstones, record); }
  async appendAudit(event: ApplicationAuditEvent): Promise<void> {
    // Audit position is not authority state. Advancing the policy revision for
    // an authorization receipt would make that receipt invalidate every other
    // cursor and admitted principal merely by recording its own decision.
    this.#audit.push(clone(event));
  }
  async putCatalogReference(
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
    _operationIds?: readonly ApplicationOperationId[],
  ): Promise<void> {
    const key = `${revision}\0${kind}`;
    const values = this.#catalogReferences.get(key) ?? new Set<string>();
    values.add(referenceId);
    this.#catalogReferences.set(key, values);
  }
  async removeCatalogReference(
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
  ): Promise<void> {
    this.#catalogReferences.get(`${revision}\0${kind}`)?.delete(referenceId);
  }
  catalogReferences(
    revision: string,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
  ): readonly string[] {
    return [...(this.#catalogReferences.get(`${revision}\0${kind}`) ?? [])].sort();
  }

  audit(): readonly ApplicationAuditEvent[] {
    return clone(this.#audit);
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prior = this.#tail;
    this.#tail = new Promise<void>((resolve) => { release = resolve; });
    await prior;
    const checkpoint = {
      revision: this.#revision,
      permissions: cloneMap(this.#permissions),
      roles: cloneMap(this.#roles),
      grants: cloneMap(this.#grants),
      delegations: cloneMap(this.#delegations),
      requests: cloneMap(this.#requests),
      approvals: cloneMap(this.#approvals),
      outcomes: cloneMap(this.#outcomes),
      reservations: cloneMap(this.#reservations),
      tombstones: cloneMap(this.#tombstones),
      // Audit is append-only. Capturing its length preserves exact rollback
      // semantics without cloning the complete history before every
      // authorization decision (which made a sequence of decisions O(n²)).
      auditLength: this.#audit.length,
      catalogReferences: new Map(
        [...this.#catalogReferences].map(([key, values]) => [key, new Set(values)]),
      ),
    };
    this.#transactionChanged = false;
    try {
      return await work();
    } catch (error) {
      this.#revision = checkpoint.revision;
      restoreMap(this.#permissions, checkpoint.permissions);
      restoreMap(this.#roles, checkpoint.roles);
      restoreMap(this.#grants, checkpoint.grants);
      restoreMap(this.#delegations, checkpoint.delegations);
      restoreMap(this.#requests, checkpoint.requests);
      restoreMap(this.#approvals, checkpoint.approvals);
      restoreMap(this.#outcomes, checkpoint.outcomes);
      restoreMap(this.#reservations, checkpoint.reservations);
      restoreMap(this.#tombstones, checkpoint.tombstones);
      this.#audit.splice(checkpoint.auditLength);
      this.#catalogReferences.clear();
      for (const [key, values] of checkpoint.catalogReferences) {
        this.#catalogReferences.set(key, new Set(values));
      }
      throw error;
    } finally {
      this.#transactionChanged = undefined;
      release();
    }
  }

  #put<T extends { readonly id: string }>(map: Map<string, T>, record: T): void {
    const previous = map.get(record.id);
    map.set(record.id, clone(record));
    // The revision counts authority changes, once per transaction; a record restamped with new catalog and
    // authority revisions changes none.
    if (previous !== undefined && sameAuthorityContent(previous, record)) return;
    if (this.#transactionChanged === true) return;
    this.#revision += 1;
    if (this.#transactionChanged === false) this.#transactionChanged = true;
  }
}

export type ApplicationAuthorityErrorCode =
  | 'AUTHORITY_MANIFEST_REVISION_MISMATCH'
  | 'AUTHORITY_MANIFEST_IDENTITY_CONFLICT'
  | 'AUTHORITY_ORIGIN_CONFLICT'
  | 'AUTHORITY_GRANT_CONFLICT'
  | 'AUTHORITY_CATALOG_MIGRATION_INVALID'
  | 'AUTHORITY_PERMISSION_UNAVAILABLE'
  | 'AUTHORITY_PERMISSION_NOT_GRANTABLE'
  | 'AUTHORITY_OUTCOME_CONFLICT'
  | 'AUTHORITY_OUTCOME_UNAVAILABLE'
  | 'AUTHORITY_OUTCOME_SELF_VERIFICATION'
  | 'AUTHORITY_DELEGATION_UNAVAILABLE'
  | 'AUTHORITY_DELEGATION_BROADENING'
  | 'AUTHORITY_SELF_GRANT'
  | 'AUTHORITY_SELF_APPROVAL'
  | 'AUTHORITY_GRANT_UNAVAILABLE'
  | 'AUTHORITY_REQUEST_CONFLICT'
  | 'AUTHORITY_REQUEST_UNAVAILABLE'
  | 'AUTHORITY_REQUEST_INVALID_STATE'
  | 'AUTHORITY_RESERVATION_REQUIRED'
  | 'AUTHORITY_RESERVATION_NOT_FOUND'
  | 'AUTHORITY_INVALID_RESERVATION_TRANSITION'
  | 'AUTHORITY_REVOCATION_CONFLICT'
  | 'AUTHORITY_REVOCATION_UNAVAILABLE'
  | 'AUTHORITY_REVOCATION_INVALID_STATE'
  | 'AUTHORITY_REVOCATION_PENDING'
  | 'AUTHORITY_BREAK_GLASS_ACKNOWLEDGEMENT_REQUIRED'
  | 'AUTHORITY_INVALID_SCOPE';

export class ApplicationAuthorityError extends Error {
  readonly code: ApplicationAuthorityErrorCode;

  constructor(code: ApplicationAuthorityErrorCode, message: string) {
    super(message);
    this.name = 'ApplicationAuthorityError';
    this.code = code;
  }
}

export function applicationAuthorityDigest(value: unknown): string {
  return `sha256:${createHash('sha256').update(stableJson(value)).digest('hex')}`;
}

function validateScopeOrThrow(scope: ApplicationScopeExpression, path: string): void {
  const diagnostics = validateApplicationScope(scope, path);
  if (diagnostics.length > 0) {
    throw new ApplicationAuthorityError('AUTHORITY_INVALID_SCOPE', diagnostics.map((diagnostic) => diagnostic.message).join(' '));
  }
}

function assertAuthorityRecordOrigin(actual: string, expected: string, id: string): void {
  if (actual !== expected) {
    throw new ApplicationAuthorityError('AUTHORITY_ORIGIN_CONFLICT', `Authority record ${id} must have ${expected} origin; received ${actual}.`);
  }
}

function assertAuthorityCatalogRevision(revision: string, id: string): void {
  if (!revision.trim()) {
    throw new ApplicationAuthorityError('AUTHORITY_CATALOG_MIGRATION_INVALID', `Authority record ${id} must pin a catalog revision.`);
  }
}

function assertSubset<T extends string>(
  requested: readonly T[],
  maximum: readonly T[],
  kind: string,
  id: string,
): void {
  const allowed = new Set(maximum);
  const extra = requested.filter((candidate) => !allowed.has(candidate));
  if (extra.length > 0) {
    throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_BROADENING', `Authority ${id} broadens ${kind} values: ${extra.join(', ')}.`);
  }
}

function assertScopeNotBroader(
  candidate: ApplicationScopeExpression,
  maximum: ApplicationScopeExpression,
  id: string,
): void {
  const normalizedCandidate = normalizeApplicationScope(candidate);
  const normalizedMaximum = normalizeApplicationScope(maximum);
  if (!isProvableScopeSubset(normalizedCandidate, normalizedMaximum)) {
    throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_BROADENING', `Authority ${id} scope is not a provable subset of its maximum.`);
  }
}

/**
 * Conservative structural implication for the closed scope IR. Unknown
 * equivalences fail closed; authored narrowing through conjunction and unions
 * is accepted without relying on executable policy code.
 */
export function isProvableScopeSubset(
  candidate: ApplicationScopeExpression,
  maximum: ApplicationScopeExpression,
): boolean {
  if (maximum.kind === 'all' || candidate.kind === 'none') return true;
  if (stableJson(candidate) === stableJson(maximum)) return true;
  if (candidate.kind === 'or') {
    return candidate.expressions.every((branch) => isProvableScopeSubset(branch, maximum));
  }
  if (maximum.kind === 'or') {
    return maximum.expressions.some((branch) => isProvableScopeSubset(candidate, branch));
  }
  if (maximum.kind === 'and') {
    return maximum.expressions.every((restriction) => isProvableScopeSubset(candidate, restriction));
  }
  if (candidate.kind === 'and') {
    return candidate.expressions.some((restriction) => isProvableScopeSubset(restriction, maximum));
  }
  return false;
}

function assertReservationTransition(
  from: ApplicationGrantReservation['state'],
  to: ApplicationGrantReservation['state'],
): void {
  const allowed: Readonly<Record<ApplicationGrantReservation['state'], readonly ApplicationGrantReservation['state'][]>> = {
    reserved: ['consumed', 'released', 'expired'],
    consumed: ['outcome-pending'],
    'outcome-pending': ['outcome-verified', 'outcome-failed'],
    'outcome-verified': [],
    'outcome-failed': [],
    released: [],
    expired: [],
  };
  if (from === to) return;
  if (!allowed[from].includes(to)) {
    throw new ApplicationAuthorityError('AUTHORITY_INVALID_RESERVATION_TRANSITION', `Reservation cannot transition from ${from} to ${to}.`);
  }
}

function isExpired(expiresAt: string | undefined, now: Date): boolean {
  return expiresAt !== undefined && Date.parse(expiresAt) <= now.getTime();
}

/**
 * Compares two principal references by their canonical `(kind, issuer, subject)`
 * identity tuple so adapter-specific local `id` formats (such as
 * `identity:ory:<subject>` vs a CLI-derived digest id) match the same principal.
 */
function sameIdentity(
  left: ApplicationIdentityReference,
  right: ApplicationIdentityReference,
): boolean {
  return left.issuer.trim().length > 0
    && left.subject.trim().length > 0
    && left.kind === right.kind
    && left.issuer === right.issuer
    && left.subject === right.subject;
}

function activeRoleAssignmentForRole(
  state: ApplicationAuthoritySnapshot,
  roleId: string,
  identity: ApplicationIdentityReference,
  now: Date,
): ApplicationRoleAssignmentRecord | undefined {
  return (state.roleAssignments ?? []).find(
    (assignment) =>
      assignment.roleId === roleId
      && sameIdentity(assignment.identity, identity)
      && !assignment.revokedAt
      && !isExpired(assignment.expiresAt, now),
  );
}

function activeAssignedRoleIdsForIdentity(
  state: ApplicationAuthoritySnapshot,
  identity: ApplicationIdentityReference,
  now: Date,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const assignment of state.roleAssignments ?? []) {
    if (
      sameIdentity(assignment.identity, identity)
      && !assignment.revokedAt
      && !isExpired(assignment.expiresAt, now)
    ) {
      ids.add(assignment.roleId);
    }
  }
  return ids;
}

function applicationRoleBootstrapOwner(roleId: string): string {
  return `application-role-bootstrap:${roleId}`;
}

function bootstrapGrantIdPrefix(
  grant: ApplicationGrantRecord,
  lifecycleOwner: string,
): string {
  if (grant.permissionId && grant.id.endsWith(`:${grant.permissionId}`)) {
    return grant.id.slice(0, -(grant.permissionId.length + 1));
  }
  // When catalog migrations renumber positional permission IDs (e.g.
  // `permission:<app>:role-application-operator-100:<hash>` -> `-101:<hash>`),
  // the grant keeps its original `id` while `permissionId` moves forward.
  // Slice before the last `:permission:` marker so mixed shifted and unshifted
  // grants from the same bootstrap still resolve to the exact same prefix.
  if (grant.permissionId?.startsWith('permission:')) {
    const markerIndex = grant.id.lastIndexOf(':permission:');
    if (markerIndex > 0) {
      return grant.id.slice(0, markerIndex);
    }
  }
  return lifecycleOwner;
}

function isFrameworkManagedRoleLease(lifecycleOwner: string | undefined): boolean {
  return lifecycleOwner?.startsWith('application-role-bootstrap:') === true
    || lifecycleOwner?.startsWith('application-role-break-glass:') === true;
}

function frameworkRolePermissionIdsForGrant(
  grant: ApplicationGrantRecord,
  roles: readonly ApplicationRoleRecord[],
): ReadonlySet<string> {
  const lifecycleOwner = grant.lifecycleOwner;
  if (!lifecycleOwner || !isFrameworkManagedRoleLease(lifecycleOwner)) return new Set();
  const owningRoles = roles.filter((role) =>
    !role.retiredAt
    && (lifecycleOwner === applicationRoleBootstrapOwner(role.id)
      || lifecycleOwner.startsWith(`application-role-break-glass:${role.id}:`)));
  return owningRoles.length === 1
    ? new Set(owningRoles[0]?.permissionIds)
    : new Set();
}

/**
 * Compiler-generated permission ids include a presentation ordinal as well as
 * a semantic digest. Inserting an operation can therefore rename an otherwise
 * identical permission. Framework-owned role leases may follow exactly one
 * authority-equivalent successor during catalog migration; ordinary runtime
 * grants and ambiguous successors remain fail closed.
 */
function equivalentFrameworkPermissionSuccessor(
  grant: ApplicationGrantRecord,
  permissions: readonly ApplicationPermissionRecord[],
  catalogRevision: string,
  allowedPermissionIds?: ReadonlySet<string>,
  targetOperationIds?: readonly ApplicationOperationId[],
): ApplicationPermissionRecord | undefined {
  if (!grant.permissionId || !isFrameworkManagedRoleLease(grant.lifecycleOwner)) return undefined;
  if (permissions.some((permission) =>
    permission.id === grant.permissionId
    && !permission.retiredAt
    && permission.catalogRevision === catalogRevision)) return undefined;
  const predecessor = permissions.find((permission) => permission.id === grant.permissionId);
  if (!predecessor) return undefined;
  const expectedOperationIds = [...new Set(targetOperationIds ?? predecessor.operationIds)].sort();
  if (expectedOperationIds.length === 0) return undefined;
  const constraintShape = (permission: Pick<ApplicationPermissionRecord, 'authorizationUse' | 'scope' | 'transports' | 'audiences' | 'grantable'>) =>
    stableJson({
      authorizationUse: permission.authorizationUse ?? 'invoke',
      scope: permission.scope,
      transports: permission.transports === undefined
        ? undefined
        : [...permission.transports].sort(),
      audiences: permission.audiences === undefined
        ? undefined
        : [...permission.audiences].sort(),
      grantable: permission.grantable,
    });
  const predecessorConstraints = constraintShape(predecessor);
  const candidates = permissions.filter((permission) =>
    !permission.retiredAt
    && permission.catalogRevision === catalogRevision
    && (allowedPermissionIds === undefined || allowedPermissionIds.has(permission.id))
    && constraintShape(permission) === predecessorConstraints);
  const exactOperationKey = stableJson(expectedOperationIds);
  const exactMatches = candidates.filter((permission) =>
    stableJson([...permission.operationIds].sort()) === exactOperationKey);
  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length > 1) return undefined;
  const supersetMatches = candidates.filter((permission) =>
    expectedOperationIds.every((operationId) => permission.operationIds.includes(operationId)));
  return supersetMatches.length === 1 ? supersetMatches[0] : undefined;
}

function sameFrameworkGrantPermissionAuthority(
  grant: ApplicationGrantRecord,
  permission: ApplicationPermissionRecord,
): boolean {
  const sameConstraints = stableJson({
    authorizationUse: grant.authorizationUse ?? 'invoke',
    scope: grant.scope,
    transports: grant.transports === undefined
      ? undefined
      : [...grant.transports].sort(),
    audiences: grant.audiences === undefined
      ? undefined
      : [...grant.audiences].sort(),
  }) === stableJson({
    authorizationUse: permission.authorizationUse ?? 'invoke',
    scope: permission.scope,
    transports: permission.transports === undefined
      ? undefined
      : [...permission.transports].sort(),
    audiences: permission.audiences === undefined
      ? undefined
      : [...permission.audiences].sort(),
  });
  return sameConstraints
    && grant.operationIds.every((operationId) => permission.operationIds.includes(operationId));
}

function assertBootstrapIdentity(
  identity: ApplicationIdentityReference,
  label: string,
): void {
  if (
    !identity.id.trim()
    || !identity.issuer.trim()
    || !identity.subject.trim()
    || identity.kind === 'execution'
    || identity.kind === 'pre-authentication-flow'
    || identity.kind === 'oauth-authorization-flow'
    || identity.kind === 'anonymous'
  ) {
    throw new ApplicationAuthorityError(
      'AUTHORITY_GRANT_CONFLICT',
      `Application ${label} must be one exact provider-verified non-framework identity.`,
    );
  }
}

/** How long an anonymous intake receipt may wait for execution or be read back. */
const anonymousIntakeLifetimeMs = 15 * 60_000;

function deny(
  code: ApplicationAuthorizationDenialCode,
  message: string,
): Extract<ApplicationAuthorizationResult, { readonly allowed: false }> {
  return { allowed: false, code, message };
}

function stableJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Readonly<Record<string, unknown>>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, sortJson(entry)]),
  );
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function cloneMap<T>(value: ReadonlyMap<string, T>): Map<string, T> {
  return new Map([...value].map(([key, entry]) => [key, clone(entry)]));
}

function restoreMap<T>(target: Map<string, T>, source: ReadonlyMap<string, T>): void {
  target.clear();
  for (const [key, entry] of source) target.set(key, clone(entry));
}

function assertAuthorizationUse(value: unknown): void {
  if (value !== undefined && value !== 'invoke' && value !== 'result-read') {
    throw new ApplicationAuthorityError('AUTHORITY_GRANT_CONFLICT', 'Authority purpose is invalid.');
  }
}
function authorizationUseAllows(granted: unknown, requested: unknown): boolean {
  assertAuthorizationUse(granted); assertAuthorizationUse(requested);
  return (granted ?? 'invoke') === 'invoke' || (requested ?? 'invoke') === 'result-read';
}
function assertAuthorizationUseSubset(child: unknown, parent: unknown, id: string): void {
  if (!authorizationUseAllows(parent, child)) {
    throw new ApplicationAuthorityError('AUTHORITY_DELEGATION_BROADENING', `Authority ${id} cannot promote result-read to invocation.`);
  }
}

/** Lookup authority requires implication, not a nonempty symbolic conjunction. */
function isProvableResultReadScope(
  target: ApplicationScopeExpression,
  evidence: readonly ApplicationScopeExpression[],
  maximum: ApplicationScopeExpression,
): boolean {
  const concreteTarget = normalizeApplicationScope(target);
  const requested = intersectApplicationScopes(target, ...evidence);
  if (concreteTarget.kind === 'none' || requested.kind === 'none') return false;
  const prove = (bound: ApplicationScopeExpression): boolean => {
    if (bound.kind === 'none') return false;
    if (bound.kind === 'and') return bound.expressions.every(prove);
    if (bound.kind === 'or') return bound.expressions.some(prove);
    // Evidence may constrain the target; it cannot stand in for a different
    // concrete requested target or launder a contradictory target identity.
    return isProvableScopeSubset(bound.kind === 'target' ? concreteTarget : requested, bound);
  };
  return prove(normalizeApplicationScope(maximum));
}

/**
 * Whether two records grant the same authority: equal apart from their catalog and authority revision stamps and what
 * they keep for draining revisions, which is always narrowed by their own fields.
 */
function sameAuthorityContent(left: object, right: object): boolean {
  const content = (record: object) => {
    const { catalogRevision: _catalog, authorityRevision: _authority, priorRevisions: _prior, ...rest } = record as Record<string, unknown>;
    return canonicalJsonV1String(rest);
  };
  return content(left) === content(right);
}

/** The fields of a permission or grant that say what it authorizes on its catalog revision. */
type RevisionScopedAuthority = Pick<ApplicationGrantRecord,
  'catalogRevision' | 'operationIds' | 'scope' | 'audiences' | 'transports' | 'authorizationUse' | 'priorRevisions'>;

function narrowedList<T>(prior: readonly T[] | undefined, current: readonly T[] | undefined): readonly T[] | undefined {
  if (prior === undefined) return current;
  if (current === undefined) return prior;
  return prior.filter((value) => current.includes(value));
}

/**
 * A prior revision's authority narrowed by the record's current (or newly declared) authority, or undefined when
 * nothing is left. An operation stays only while the current record carries it, under its successor id when a catalog
 * migration replaced it; so any write that removes an operation removes it from every prior too. Narrowing what is
 * already narrow returns it unchanged.
 */
function narrowedRevisionAuthority(
  prior: ApplicationPriorRevisionAuthority,
  current: Omit<RevisionScopedAuthority, 'catalogRevision' | 'priorRevisions'>,
): ApplicationPriorRevisionAuthority | undefined {
  const successorOf = (operationId: ApplicationOperationId) => prior.operationSuccessors?.[operationId] ?? operationId;
  const operationIds = prior.operationIds.filter((operationId) => current.operationIds.includes(successorOf(operationId)));
  const scope = isProvableScopeSubset(prior.scope, current.scope)
    ? prior.scope
    : intersectApplicationScopes(prior.scope, current.scope);
  const audiences = narrowedList(prior.audiences, current.audiences);
  const transports = narrowedList(prior.transports, current.transports);
  if (operationIds.length === 0 || scope.kind === 'none' || audiences?.length === 0 || transports?.length === 0) return undefined;
  const authorizationUse = current.authorizationUse === 'result-read' ? 'result-read' : prior.authorizationUse;
  const successors = Object.fromEntries(operationIds.flatMap((operationId) =>
    successorOf(operationId) === operationId ? [] : [[operationId, successorOf(operationId)] as const]));
  return {
    catalogRevision: prior.catalogRevision,
    operationIds,
    scope,
    ...(audiences === undefined ? {} : { audiences }),
    ...(transports === undefined ? {} : { transports }),
    ...(authorizationUse === undefined ? {} : { authorizationUse }),
    ...(Object.keys(successors).length === 0 ? {} : { operationSuccessors: successors }),
  };
}

/**
 * What a record moving to `next.catalogRevision` keeps for the earlier revisions that are still live: what each of
 * them authorized, narrowed by the new declaration. `migrated` maps an operation id of the record's current revision
 * to its id on the next one (a catalog migration may replace it). A record no longer in force keeps nothing (a drain
 * never revives withdrawn authority), and a revision that is no longer live is dropped.
 */
function carriedPriorRevisions(
  existing: (RevisionScopedAuthority & { readonly inForce: boolean }) | undefined,
  next: RevisionScopedAuthority,
  liveCatalogRevisions: ReadonlySet<string>,
  migrated: (operationId: ApplicationOperationId) => ApplicationOperationId = (operationId) => operationId,
): readonly ApplicationPriorRevisionAuthority[] | undefined {
  if (!existing?.inForce) return undefined;
  const own: ApplicationPriorRevisionAuthority = {
    catalogRevision: existing.catalogRevision,
    operationIds: existing.operationIds,
    scope: existing.scope,
    ...(existing.audiences === undefined ? {} : { audiences: existing.audiences }),
    ...(existing.transports === undefined ? {} : { transports: existing.transports }),
    ...(existing.authorizationUse === undefined ? {} : { authorizationUse: existing.authorizationUse }),
  };
  const carried = [...(existing.priorRevisions ?? []), own]
    .filter((prior) => prior.catalogRevision !== next.catalogRevision && liveCatalogRevisions.has(prior.catalogRevision))
    .map((prior): ApplicationPriorRevisionAuthority => {
      const { operationSuccessors: _successors, ...rest } = prior;
      const successors = Object.fromEntries(prior.operationIds.flatMap((operationId) => {
        const successor = migrated(prior.operationSuccessors?.[operationId] ?? operationId);
        return successor === operationId ? [] : [[operationId, successor] as const];
      }));
      return { ...rest, ...(Object.keys(successors).length === 0 ? {} : { operationSuccessors: successors }) };
    })
    .flatMap((prior) => narrowedRevisionAuthority(prior, next) ?? []);
  return carried.length > 0 ? carried : undefined;
}

/** `record` with `priorRevisions` set, or without the field when there are none. */
function withPriorRevisions<T extends RevisionScopedAuthority>(record: T, priorRevisions: readonly ApplicationPriorRevisionAuthority[] | undefined): T {
  const { priorRevisions: _previous, ...rest } = record;
  return { ...rest, ...(priorRevisions === undefined ? {} : { priorRevisions }) } as T; // typecast: only the optional priorRevisions field changed.
}

/** A record as `revision` sees it: itself on its own revision, its narrowed prior on an earlier live one, else unchanged. */
function recordOnCatalogRevision<T extends RevisionScopedAuthority>(record: T, revision: string): T {
  if (record.catalogRevision === revision) return record;
  const prior = record.priorRevisions?.find((candidate) => candidate.catalogRevision === revision);
  const view = prior && narrowedRevisionAuthority(prior, record);
  if (!view) return record;
  const { audiences: _audiences, transports: _transports, authorizationUse: _use, ...rest } = record;
  const { operationSuccessors: _successors, ...authority } = view;
  return { ...rest, ...authority } as T; // typecast: the record with its authority fields replaced by the narrowed view of `revision`.
}

/**
 * The authority snapshot as one live catalog revision sees it. A permission or grant re-declared on a later revision
 * still authorizes on an earlier draining revision, within what that revision declared and every later declaration
 * allows. Revocation and retirement are on the record itself, so they end it on every revision at once.
 */
function authorityOnCatalogRevision(snapshot: ApplicationAuthoritySnapshot, revision: string): ApplicationAuthoritySnapshot {
  return {
    ...snapshot,
    permissions: snapshot.permissions.map((permission) => recordOnCatalogRevision(permission, revision)),
    grants: snapshot.grants.map((grant) => recordOnCatalogRevision(grant, revision)),
  };
}
