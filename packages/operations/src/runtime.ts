// typecast-file-boundary: the authority runtime validates catalog, principal, envelope, and receipt identities before restoring execution contracts.
import {
  isTransientPostgresConnectionError,
  readSafePostgresErrorProperty as readSafeObservationErrorProperty,
} from '@archimancy/runtime/postgres-schema';
import { createOwnerAsyncLocalStorage } from './owner-async-local-storage.js';
import {
  type ApplicationOperationCatalogActivationMode,
  applicationOperationCatalogActivationEnvironment,
  applicationOperationCatalogActivationIntentEnvironment,
} from '@archimancy/deployment-contract';
import type {
  ApplicationAnonymousIntakePrincipal,
  ApplicationAnonymousQueryPrincipal,
  ApplicationAuthorizationBoundary,
  ApplicationAuthorizationReceipt,
  ApplicationEffectiveAuthority,
  ApplicationExecutionKind,
  ApplicationExecutionPrincipal,
  ApplicationGrantRecord,
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationOperationId,
  ApplicationOperationTransport,
  ApplicationPrincipal,
  ApplicationRoleAssignmentRecord,
  ApplicationScopeExpression,
  ApplicationStaticAuthorityManifest,
  ApplicationWorkloadAuthorityEnvelope,
  JsonObject,
} from '@archimancy/core';
import {
  createApplicationExecutionPrincipalV1,
  intersectApplicationScopes,
} from '@archimancy/core';
import {
  ApplicationAuthorityService,
  type ApplicationAuthorizationDenialCode,
  type ApplicationAuthorizationResult,
  type ApplicationBreakGlassRoleRequest,
  type ApplicationRoleBootstrapRequest,
} from './authority.js';
import {
  type ApplicationActiveOperationCatalogHeader,
  ApplicationCatalogError,
  type ApplicationCatalogTransition,
  ApplicationOperationCatalogManager,
} from './catalog.js';
import {
  isAnonymousIntakeOperation,
  sameApplicationOperationContract,
  sameCatalogValue,
} from './operation-contract-identity.js';
import {
  cachedCatalogRevisions,
  registerCatalogCacheControl,
  retainOnlyActiveCachedCatalog,
} from './catalog-cache-control.js';
import {
  type ApplicationDeploymentEvidenceReceipt,
  validateApplicationDeploymentEvidenceReceipt,
} from './deployment-receipts.js';
import {
  type ApplicationOperationalObservationInput,
  PostgresApplicationOperationalObservationRepository,
} from './observations.js';
import {
  type ApplicationStreamDeadLetterRecord,
  type CountApplicationStreamDeadLettersOptions,
  type ListApplicationStreamDeadLettersOptions,
  PostgresApplicationStreamDeadLetterRepository,
  type ReplayApplicationStreamDeadLetterOptions,
  type ReplayApplicationStreamDeadLetterResult,
} from './stream-dead-letters.js';
import {
  type ApplicationEventOutboxRefusalRecord,
  type ListApplicationEventOutboxRefusalsOptions,
  PostgresApplicationEventOutboxRefusalRepository,
} from './event-outbox-refusals.js';
import {
  type ApplicationAuthorityPostgresSql,
  type ApplicationAuthorityPostgresTransaction,
  PostgresApplicationAuthorityRepository,
  PostgresApplicationOperationCatalogRepository,
} from './postgres.js';

export interface ApplicationOperationAuthorityRuntimeOptions {
  readonly sql: ApplicationAuthorityPostgresSql;
  readonly application: string;
  readonly catalog: ApplicationOperationCatalog;
  readonly authorityManifest?: ApplicationStaticAuthorityManifest;
  /** Generated workloads validate the schema installed by the compiled migration. */
  readonly schemaMode?: 'migrate' | 'verify';
  /**
   * Optional TTL (ms) for in-process catalog header caching outside active
   * transactions. Defaults to the repository's bounded TTL; pass `0` to
   * validate headers on every call.
   */
  readonly catalogHeaderCacheTtlMs?: number;
  /**
   * The deploy intent of this process's catalog. Deployed workloads receive it
   * as `ARCHIMANCY_OPERATION_CATALOG_ACTIVATION_INTENT`, which is read when this
   * option is omitted. Without one, activation is unordered (local development).
   */
  readonly activationIntent?: number;
  /**
   * `verify` when a deploy step activates the catalog before the rollout: the
   * process then serves its revision once it is active and never stages,
   * activates or reconciles authority. Deployed workloads receive it as
   * `ARCHIMANCY_OPERATION_CATALOG_ACTIVATION`, which is read when this option is
   * omitted. Defaults to `activate` (Local).
   */
  readonly catalogActivation?: ApplicationOperationCatalogActivationMode;
  /**
   * When `true`, binds this runtime to a read-only PostgreSQL endpoint (such as a hot standby):
   * query authorization preserves normal semantics (`public`, `application-policy`, `rolePermissions`,
   * individual grants) inside a pure read-only snapshot with zero revision-row inserts, advisory locks,
   * audit inserts, or observation inserts. Mutating authority operations fail closed.
   */
  readonly readOnly?: boolean;
}

function catalogActivationFromEnvironment(): ApplicationOperationCatalogActivationMode | undefined {
  const value = process.env[applicationOperationCatalogActivationEnvironment]?.trim();
  if (!value) return undefined;
  if (value !== 'activate' && value !== 'verify') {
    throw new Error(`${applicationOperationCatalogActivationEnvironment} must be activate or verify; received ${JSON.stringify(value.slice(0, 40))}.`);
  }
  return value;
}

function activationIntentFromEnvironment(): number | undefined {
  const value = process.env[applicationOperationCatalogActivationIntentEnvironment]?.trim();
  if (!value) return undefined;
  const intent = Number(value);
  if (!Number.isSafeInteger(intent) || intent < 0) {
    throw new Error(`${applicationOperationCatalogActivationIntentEnvironment} must be a non-negative integer; received ${JSON.stringify(value.slice(0, 40))}.`);
  }
  return intent;
}

export interface ApplicationPrincipalAdmission {
  readonly id: string;
  readonly identity?: ApplicationIdentityReference;
  readonly kind?: ApplicationPrincipal['kind'];
  readonly authenticationMethod?: string;
  readonly audience?: readonly string[];
  readonly expiresAt?: string;
  readonly sessionId?: string;
  readonly clientId?: string;
  readonly flowId?: string;
  readonly roles?: readonly string[];
  readonly attributes?: JsonObject;
}

export interface ApplicationOperationAuthorizationRequest {
  readonly authorizationUse?: 'invoke' | 'result-read';
  readonly principal: ApplicationPrincipal;
  readonly operationId: ApplicationOperationId;
  readonly target: ApplicationScopeExpression;
  readonly scopeEvidence?: readonly ApplicationScopeExpression[];
  readonly audience: string;
  readonly transport: ApplicationOperationTransport;
  readonly inputDigest: string;
  readonly trustedContextDigest: string;
  readonly idempotencyKey?: string;
  readonly commandId?: string;
  readonly targetDigest?: string;
  readonly applicationPolicyAllowed?: boolean;
}

export interface ApplicationExecutionPrincipalAdmission {
  readonly executionKind: ApplicationExecutionKind;
  readonly executionId: string;
  readonly attempt: number;
  readonly workloadIdentity: ApplicationIdentityReference;
  readonly serviceIdentity?: ApplicationIdentityReference;
  readonly executionContext?: ApplicationExecutionPrincipal['executionContext'];
  readonly causalPrincipalId?: string;
  readonly causalPrincipal?: ApplicationIdentityReference;
  readonly causalGrantIds?: readonly string[];
  readonly envelopes: readonly ApplicationWorkloadAuthorityEnvelope[];
  readonly trustedContextDigest: string;
  readonly audience: readonly string[];
  readonly deadline: string;
  readonly cancellationRevision: string;
}

export interface ApplicationExecutionAuthorizationRequest {
  readonly principal: ApplicationExecutionPrincipal;
  readonly envelope: ApplicationWorkloadAuthorityEnvelope;
  readonly target: ApplicationScopeExpression;
  readonly scopeEvidence?: readonly ApplicationScopeExpression[];
  readonly audience: string;
  readonly transport: ApplicationOperationTransport;
  readonly inputDigest: string;
  readonly trustedContextDigest: string;
  readonly currentCancellationRevision: string;
  readonly idempotencyKey?: string;
  readonly commandId?: string;
  readonly targetDigest?: string;
  /**
   * Explicit compiler policy result for operations classified as
   * application-policy. Omitted is fail-closed.
   */
  readonly applicationPolicyAllowed?: boolean;
}

/**
 * Why an execution was refused: an authorization denial of its operation, or a property of the execution itself
 * (its workload, cancellation or deadline).
 */
export type ApplicationExecutionDenialCode =
  | ApplicationAuthorizationDenialCode
  | 'AUTHORIZATION_WORKLOAD_MISMATCH'
  | 'AUTHORIZATION_EXECUTION_CANCELLED'
  | 'AUTHORIZATION_EXECUTION_DEADLINE_EXCEEDED';

export type ApplicationExecutionAuthorizationResult =
  | {
      readonly allowed: true;
      readonly principal: ApplicationExecutionPrincipal;
      readonly receipt: ApplicationAuthorizationReceipt;
    }
  | {
      readonly allowed: false;
      readonly code: ApplicationExecutionDenialCode;
      readonly message: string;
    };

/**
 * Provider-neutral runtime facade over the default PostgreSQL authority.
 *
 * Generated runtimes use this facade rather than reaching into repository
 * tables or carrying provider-specific decision shapes. The catalog is staged
 * and activated through the same compatibility manager used by deployment and
 * administrative tooling.
 */
const activeRuntimeTransactions = createOwnerAsyncLocalStorage<ApplicationAuthorityPostgresTransaction>();

export class ApplicationOperationAuthorityRuntime {
  readonly #application: string;
  readonly #declaredCatalog: ApplicationOperationCatalog;
  readonly #authorityManifest: ApplicationStaticAuthorityManifest | undefined;
  readonly #authorityRepository: PostgresApplicationAuthorityRepository;
  readonly #catalogRepository: PostgresApplicationOperationCatalogRepository;
  readonly #catalogManager: ApplicationOperationCatalogManager;
  readonly #authority: ApplicationAuthorityService;
  readonly #observations: PostgresApplicationOperationalObservationRepository;
  readonly #streamDeadLetters: PostgresApplicationStreamDeadLetterRepository;
  readonly #eventOutboxRefusals: PostgresApplicationEventOutboxRefusalRepository;
  readonly #schemaMode: 'migrate' | 'verify';
  readonly #activationIntent: number | undefined;
  readonly #catalogActivation: ApplicationOperationCatalogActivationMode;
  readonly #readOnly: boolean;
  #prepared: Promise<ApplicationOperationCatalog> | undefined;
  #inflightActiveCatalogHeaders: Promise<readonly ApplicationActiveOperationCatalogHeader[]> | undefined;
  #inflightServedCatalogHeaders: Promise<readonly {
    readonly revision: string;
    readonly state: 'active' | 'draining';
    readonly digest: string;
  }[]> | undefined;
  #observationsPrepared: Promise<void> | undefined;
  #preparationPhase = 'idle';
  #preparationWaitPoint: Readonly<{ phase: string; point: string; sinceUnixMs: number }> | undefined;

  /** Passive current preparation frontier; it grants no authority or readiness. */
  get preparationPhase(): string { return this.#preparationPhase; }

  /** Current source-owned catalog await; no query text, connection grant or extra SQL. */
  get preparationWaitPoint(): Readonly<{ phase: string; point: string; sinceUnixMs: number }> | undefined {
    return this.#preparationWaitPoint?.phase === this.#preparationPhase ? this.#preparationWaitPoint : undefined;
  }

  constructor(options: ApplicationOperationAuthorityRuntimeOptions) {
    if (!options.application.trim()) {
      throw new Error('Application operation authority runtime requires a non-empty application name.');
    }
    if (options.catalog.application !== options.application) {
      throw new Error(`Application operation authority catalog ${options.catalog.application} does not belong to ${options.application}.`);
    }
    this.#application = options.application;
    this.#declaredCatalog = options.catalog;
    if (options.authorityManifest && options.authorityManifest.application !== options.application) {
      throw new Error(`Application authority manifest ${options.authorityManifest.application} does not belong to ${options.application}.`);
    }
    this.#authorityManifest = options.authorityManifest;
    this.#schemaMode = options.schemaMode ?? 'migrate';
    if (options.activationIntent !== undefined
      && (!Number.isSafeInteger(options.activationIntent) || options.activationIntent < 0)) {
      throw new Error('Application operation authority activationIntent must be a non-negative integer.');
    }
    this.#activationIntent = options.activationIntent ?? activationIntentFromEnvironment();
    this.#readOnly = options.readOnly === true;
    const requestedCatalogActivation = options.catalogActivation ?? catalogActivationFromEnvironment();
    if (this.#readOnly && requestedCatalogActivation === 'activate') {
      throw new Error('AUTHORITY_READ_ONLY_CATALOG_ACTIVATION_FORBIDDEN: readOnly authority runtimes cannot run catalogActivation: "activate".');
    }
    this.#catalogActivation = this.#readOnly ? 'verify' : (requestedCatalogActivation ?? 'activate');
    this.#authorityRepository = new PostgresApplicationAuthorityRepository(options.sql, options.application, point => {
      if (this.#preparationPhase === 'predecessor-authority' || this.#preparationPhase === 'static-authority') {
        this.#preparationWaitPoint = Object.freeze({ phase: this.#preparationPhase, point, sinceUnixMs: Date.now() });
      }
    }, () => { this.#preparationWaitPoint = undefined; }, { readOnly: this.#readOnly });
    this.#catalogRepository = new PostgresApplicationOperationCatalogRepository(options.sql, point => {
      if (this.#preparationPhase === 'catalog-stage' || this.#preparationPhase === 'catalog-activate') {
        this.#preparationWaitPoint = Object.freeze({ phase: this.#preparationPhase, point, sinceUnixMs: Date.now() });
      }
    }, () => { this.#preparationWaitPoint = undefined; }, {
      ...(options.catalogHeaderCacheTtlMs !== undefined ? { headerCacheTtlMs: options.catalogHeaderCacheTtlMs } : {}),
    });
    this.#catalogManager = new ApplicationOperationCatalogManager(this.#catalogRepository);
    this.#authority = new ApplicationAuthorityService(this.#authorityRepository, { readOnly: this.#readOnly });
    this.#observations = new PostgresApplicationOperationalObservationRepository(
      options.sql,
      options.application,
    );
    this.#streamDeadLetters = new PostgresApplicationStreamDeadLetterRepository(options.sql);
    this.#eventOutboxRefusals = new PostgresApplicationEventOutboxRefusalRepository(options.sql);
    registerCatalogCacheControl(this, {
      retainOnlyActive: (application, activeCatalog) =>
        retainOnlyActiveCachedCatalog(this.#catalogRepository, application, activeCatalog),
      cachedRevisions: (application) =>
        cachedCatalogRevisions(this.#catalogRepository, application),
    });
  }

  prepare(): Promise<ApplicationOperationCatalog> {
    if (!this.#prepared) {
      const attempt = this.#prepare();
      this.#prepared = attempt;
      void attempt.catch(() => {
        this.#clearFailedPreparation(attempt);
      });
    }
    return this.#prepared;
  }

  #clearFailedPreparation(attempt: Promise<ApplicationOperationCatalog>): void {
    if (this.#prepared === attempt) this.#prepared = undefined;
  }

  #prepareObservations(): Promise<void> {
    if (!this.#observationsPrepared) {
      const attempt = this.#observations.prepare(this.#schemaMode);
      this.#observationsPrepared = attempt;
      void attempt.catch(() => {
        if (this.#observationsPrepared === attempt) this.#observationsPrepared = undefined;
      });
    }
    return this.#observationsPrepared;
  }

  async admitPrincipal(
    admission: ApplicationPrincipalAdmission,
    trustedContextDigest: string,
  ): Promise<ApplicationPrincipal> {
    const catalog = await this.prepare();
    const identity = admission.identity ?? {
      id: `identity:${admission.id}`,
      kind: admission.kind ?? 'external',
      issuer: 'archimancy.identity-provider',
      subject: admission.id,
    };
    const kind = admission.kind ?? identity.kind;
    if (
      kind === 'execution'
      || kind === 'pre-authentication-flow'
      || kind === 'oauth-authorization-flow'
      || kind === 'anonymous'
    ) {
      throw new Error(
        'Runtime authority cannot admit framework-managed principal kinds through the identity admission boundary.',
      );
    }
    if (!this.#readOnly) {
      for (const bootstrap of this.#authorityManifest?.roleBootstraps ?? []) {
        await this.#authority.bootstrapDeclaredRole(bootstrap, identity);
      }
    }
    // Run sequentially so single-connection adapters (e.g., PGlite) cannot interleave
    // snapshot() between BEGIN and SET TRANSACTION ISOLATION LEVEL inside grantedRolesForIdentity().
    const authority = await this.#authorityRepository.snapshot();
    const grantedRoles = await this.#authority.grantedRolesForIdentity(identity);
    const bootstrapRoleIds = new Set(
      (this.#authorityManifest?.roleBootstraps ?? []).map(
        (bootstrap) => bootstrap.roleId,
      ),
    );
    const canonicalOnlyRoleNames = new Set(
      authority.roles
        .filter((role) => bootstrapRoleIds.has(role.id))
        .map((role) => role.name),
    );
    const roles = [...new Set([
      ...(admission.roles ?? []).filter(
        (role) => !canonicalOnlyRoleNames.has(role),
      ),
      ...grantedRoles,
    ])].sort();
    return {
      id: admission.id,
      identity,
      kind,
      authenticationMethod: admission.authenticationMethod ?? 'identity-provider-provider',
      audience: admission.audience ?? [],
      trustedContextDigest,
      catalogRevision: catalog.revision,
      authorityRevision: authority.revision,
      admittedAt: new Date().toISOString(),
      ...(roles.length > 0 ? { roles } : {}),
      ...(admission.attributes ? { attributes: admission.attributes } : {}),
      ...(admission.expiresAt ? { expiresAt: admission.expiresAt } : {}),
      ...(admission.sessionId ? { sessionId: admission.sessionId } : {}),
      ...(admission.clientId ? { clientId: admission.clientId } : {}),
      ...(admission.flowId ? { flowId: admission.flowId } : {}),
    };
  }

  async admitAnonymousQuery(request: {
    readonly operationId: ApplicationOperationId;
    readonly audience: string;
    readonly inputDigest: string;
    readonly trustedContextDigest: string;
  }): Promise<ApplicationAnonymousQueryPrincipal> {
    return this.#authority.admitAnonymousQuery({
      ...request,
      catalog: await this.#anonymousAdmissionCatalog({
        operationId: request.operationId,
        kind: 'query',
        audience: request.audience,
      }),
    });
  }

  async authorizeAnonymousQuery(request: Omit<ApplicationOperationAuthorizationRequest, 'principal'> & {
    readonly principal: ApplicationAnonymousQueryPrincipal;
  }): Promise<ApplicationAuthorizationReceipt<ApplicationAnonymousQueryPrincipal> | false> {
    const catalog = await this.#anonymousAdmissionCatalog({
      operationId: request.operationId,
      kind: 'query',
      audience: request.audience,
      transport: request.transport,
      preferredRevision: request.principal.catalogRevision,
    });
    const operation = catalog.operations.find(value => value.id === request.operationId);
    if (!operation) return false;
    return this.#authority.authorizeAnonymousQuery({ ...request, application: this.#application, catalog, operation });
  }

  async admitAnonymousIntake(request: {
    readonly operationId: ApplicationOperationId;
    readonly audience: string;
    readonly trustedContextDigest: string;
  }): Promise<ApplicationAnonymousIntakePrincipal> {
    return this.#authority.admitAnonymousIntake({
      ...request,
      catalog: await this.#anonymousAdmissionCatalog({
        operationId: request.operationId,
        kind: 'intake',
        audience: request.audience,
      }),
    });
  }

  async authorizeAnonymousIntake(request: Omit<ApplicationOperationAuthorizationRequest, 'principal'> & {
    readonly principal: ApplicationAnonymousIntakePrincipal;
  }): Promise<ApplicationAuthorizationResult> {
    const catalog = await this.#anonymousAdmissionCatalog({
      operationId: request.operationId,
      kind: 'intake',
      audience: request.audience,
      transport: request.transport,
      preferredRevision: request.principal.catalogRevision,
    });
    const operation = catalog.operations.find(value => value.id === request.operationId);
    const receipt = operation
      ? await this.#authority.authorizeAnonymousIntake({ ...request, application: this.#application, catalog, operation })
      : false;
    return receipt
      ? { allowed: true, receipt }
      : { allowed: false, code: 'AUTHORIZATION_NO_GRANT', message: 'Anonymous intake is not enabled for this operation.' };
  }

  /**
   * The catalog that decides anonymous admission of one operation. In steady
   * state it uses the single active catalog. During a rolling deploy, once a
   * newer revision activates and demotes this process's revision to `draining`,
   * the process keeps serving its own matching `draining` revision as long as
   * the active catalog still allows anonymous access for that operation (no
   * revoked access, removed operation, narrowed audience/transport, or changed
   * default scope). It also reuses the active catalog when the operation
   * contract is identical in both revisions (unless completing an in-flight
   * principal already bound to this draining revision). Corrupted digests,
   * retired/staged revisions, and revoked operations always fail closed.
   */
  async #anonymousAdmissionCatalog(request: {
    readonly operationId: ApplicationOperationId;
    readonly kind: 'query' | 'intake';
    readonly audience: string;
    readonly transport?: ApplicationOperationTransport;
    readonly preferredRevision?: string;
  }): Promise<ApplicationOperationCatalog> {
    const prepared = await this.prepare();
    const active = await this.#coalescedActiveCatalogHeaders();
    const header = active[0];
    if (!header || active.length !== 1) {
      throw new Error(`Application ${this.#application} requires exactly one active operation catalog; found ${active.length}.`);
    }
    if (header.revision === this.#declaredCatalog.revision && header.digest === this.#declaredCatalog.digest) {
      return prepared;
    }
    const current = header.revision === this.#declaredCatalog.revision
      ? undefined
      : await this.#catalogRepository.get(this.#application, header.revision);
    const activeOperation = current?.state === 'active' && current.digest === header.digest
      ? current.operations.find(operation => operation.id === request.operationId)
      : undefined;
    const declaredOperation = this.#declaredCatalog.operations.find(operation => operation.id === request.operationId);
    const sameContract = Boolean(
      current && activeOperation && declaredOperation
      && sameApplicationOperationContract(declaredOperation, activeOperation),
    );
    const prefersDeclared = request.preferredRevision === this.#declaredCatalog.revision;
    if (current && sameContract && !prefersDeclared) {
      return current;
    }
    if (header.revision !== this.#declaredCatalog.revision && declaredOperation && activeOperation
      && anonymousAccessStillEnabled(request.kind, declaredOperation, activeOperation, request.audience, request.transport)) {
      const served = await this.#coalescedServedCatalogHeaders();
      const drainingHeader = served.find(
        (candidate) => candidate.state === 'draining' && candidate.revision === this.#declaredCatalog.revision,
      );
      if (drainingHeader && drainingHeader.digest === this.#declaredCatalog.digest) {
        const drainingCatalog = await this.#catalogRepository.get(this.#application, drainingHeader.revision);
        if (drainingCatalog?.state === 'draining' && drainingCatalog.digest === this.#declaredCatalog.digest) {
          return drainingCatalog;
        }
      }
    }
    if (current && sameContract) {
      return current;
    }
    throw new Error(
      `Application ${this.#application} generated operation contract ${this.#declaredCatalog.revision}/${this.#declaredCatalog.digest} does not match active catalog ${header.revision}/${header.digest}. Redeploy the generated gateway before admitting anonymous callers.`,
    );
  }

  #coalescedActiveCatalogHeaders(): Promise<readonly ApplicationActiveOperationCatalogHeader[]> {
    if (this.#inflightActiveCatalogHeaders) return this.#inflightActiveCatalogHeaders;
    const promise = this.#catalogRepository.activeHeaders(this.#application);
    this.#inflightActiveCatalogHeaders = promise;
    return promise.finally(() => {
      if (this.#inflightActiveCatalogHeaders === promise) {
        this.#inflightActiveCatalogHeaders = undefined;
      }
    });
  }

  #coalescedServedCatalogHeaders(): Promise<readonly {
    readonly revision: string;
    readonly state: 'active' | 'draining';
    readonly digest: string;
  }[]> {
    if (this.#inflightServedCatalogHeaders) return this.#inflightServedCatalogHeaders;
    const read = async () => {
      if (this.#catalogRepository.servedHeaders) {
        return this.#catalogRepository.servedHeaders(this.#application);
      }
      return (await this.#catalogRepository.list(this.#application))
        .filter((catalog): catalog is ApplicationOperationCatalog & { readonly state: 'active' | 'draining' } =>
          catalog.state === 'active' || catalog.state === 'draining')
        .map((catalog) => ({ revision: catalog.revision, state: catalog.state, digest: catalog.digest }));
    };
    const promise = read();
    this.#inflightServedCatalogHeaders = promise;
    return promise.finally(() => {
      if (this.#inflightServedCatalogHeaders === promise) {
        this.#inflightServedCatalogHeaders = undefined;
      }
    });
  }

  async authorize(request: ApplicationOperationAuthorizationRequest, transaction?: ApplicationAuthorityPostgresTransaction): Promise<ApplicationAuthorizationResult> {
    if (transaction) return this.withinTransaction(transaction, () => this.authorize(request));
    const catalog = await this.prepare();
    const operation = catalog.operations.find((candidate) => candidate.id === request.operationId);
    if (!operation) {
      return {
        allowed: false,
        code: 'AUTHORIZATION_OPERATION_MISMATCH',
        message: `Operation ${request.operationId} is unavailable in catalog ${catalog.revision}.`,
      };
    }
    let authorization: ApplicationAuthorizationResult;
    try {
      authorization = await this.#authority.authorize({
        application: this.#application,
        catalog,
        operation,
        ...(request.authorizationUse === undefined ? {} : { authorizationUse: request.authorizationUse }),
        principal: request.principal,
        target: request.target,
        ...(request.scopeEvidence ? { scopeEvidence: request.scopeEvidence } : {}),
        audience: request.audience,
        transport: request.transport,
        inputDigest: request.inputDigest,
        trustedContextDigest: request.trustedContextDigest,
        ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
        ...(request.commandId ? { commandId: request.commandId } : {}),
        ...(request.targetDigest ? { targetDigest: request.targetDigest } : {}),
        ...(request.applicationPolicyAllowed !== undefined
          ? { applicationPolicyAllowed: request.applicationPolicyAllowed }
          : {}),
      });
    } catch (cause) {
      throw new Error(
        `Operation ${request.operationId} authority decision failed.`,
        { cause },
      );
    }
    if (this.#readOnly || request.authorizationUse === 'result-read') return authorization;
    try {
      await this.#recordAuthorization(
        request.operationId,
        request.transport,
        request.audience,
        authorization,
      );
    } catch (cause) {
      throw new Error(
        `Operation ${request.operationId} authority observation failed.`,
        { cause },
      );
    }
    return authorization;
  }

  async admitExecutionPrincipal(
    admission: ApplicationExecutionPrincipalAdmission,
  ): Promise<ApplicationExecutionPrincipal> {
    const catalog = await this.prepare();
    const authorityRevision = this.#authorityRepository.currentRevision
      ? await this.#authorityRepository.currentRevision()
      : (await this.#authorityRepository.snapshot()).revision;
    if (
      (admission.causalPrincipalId && !admission.causalPrincipal)
      || (!admission.causalPrincipalId && admission.causalPrincipal)
    ) {
      throw new Error(
        'Application execution admission causal identity is incomplete.',
      );
    }
    const {
      causalPrincipalId,
      causalPrincipal,
      causalGrantIds,
      ...executionAdmission
    } = admission;
    return createApplicationExecutionPrincipalV1({
      application: this.#application,
      ...executionAdmission,
      ...(causalPrincipalId && causalPrincipal
        ? {
            causalPrincipal: {
              id: causalPrincipalId,
              identity: causalPrincipal,
              grantIds: causalGrantIds ?? [],
            },
          }
        : {}),
      catalogRevision: catalog.revision,
      authorityRevision,
    });
  }

  async authorizeExecution(
    request: ApplicationExecutionAuthorizationRequest,
  ): Promise<ApplicationExecutionAuthorizationResult> {
    const catalog = await this.prepare();
    const operation = catalog.operations.find((candidate) => candidate.id === request.envelope.operationId);
    if (!operation) {
      return this.#executionDenied(request, 'AUTHORIZATION_OPERATION_MISMATCH', `Workload envelope ${request.envelope.id} references unavailable operation ${request.envelope.operationId}.`);
    }
    if (request.principal.catalogRevision !== catalog.revision
      || request.envelope.catalogRevision !== catalog.revision) {
      return this.#executionDenied(request, 'AUTHORIZATION_CATALOG_INACTIVE', `Execution ${request.principal.executionId} references a stale operation catalog.`);
    }
    if (request.principal.workloadIdentity.id !== request.envelope.workloadIdentity.id
      || request.principal.serviceIdentity?.id !== request.envelope.serviceIdentity?.id) {
      return this.#executionDenied(request, 'AUTHORIZATION_WORKLOAD_MISMATCH', `Execution principal ${request.principal.id} does not own workload envelope ${request.envelope.id}.`);
    }
    if (request.principal.cancellationRevision !== request.currentCancellationRevision) {
      return this.#executionDenied(request, 'AUTHORIZATION_EXECUTION_CANCELLED', `Execution ${request.principal.executionId} cancellation revision changed.`);
    }
    if (Date.now() >= new Date(request.principal.deadline).getTime()) {
      // The execution ran out of time; no grant expired. Its own code lets a caller tell a timed-out run from a
      // revoked or lapsed authority.
      return this.#executionDenied(request, 'AUTHORIZATION_EXECUTION_DEADLINE_EXCEEDED', `Execution ${request.principal.executionId} passed its deadline ${request.principal.deadline} before this step was authorized.`);
    }
    if (request.envelope.inputSchemaDigest !== operation.input.digest) {
      return this.#executionDenied(request, 'AUTHORIZATION_OPERATION_MISMATCH', `Workload envelope ${request.envelope.id} input schema is stale.`);
    }
    if (request.envelope.audiences.length > 0 && !request.envelope.audiences.includes(request.audience)) {
      return this.#executionDenied(request, 'AUTHORIZATION_AUDIENCE_DENIED', `Audience ${request.audience} is outside workload envelope ${request.envelope.id}.`);
    }
    if (!request.envelope.transports.includes(request.transport)) {
      return this.#executionDenied(request, 'AUTHORIZATION_TRANSPORT_DENIED', `Transport ${request.transport} is outside workload envelope ${request.envelope.id}.`);
    }
    const envelopeScopes = [
      ...(request.envelope.restrictions.target ? [request.envelope.restrictions.target] : []),
      ...request.envelope.restrictions.predicates,
      ...(request.envelope.restrictions.transport ? [request.envelope.restrictions.transport] : []),
      ...(request.envelope.restrictions.audience ? [request.envelope.restrictions.audience] : []),
    ];
    const authorization = await this.#authority.authorize({
      application: this.#application,
      catalog,
      operation,
      principal: request.principal,
      target: request.target,
      scopeEvidence: [...envelopeScopes, ...(request.scopeEvidence ?? [])],
      audience: request.audience,
      transport: request.transport,
      inputDigest: request.inputDigest,
      trustedContextDigest: request.trustedContextDigest,
      ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
      ...(request.commandId ? { commandId: request.commandId } : {}),
      ...(request.targetDigest ? { targetDigest: request.targetDigest } : {}),
      ...(request.applicationPolicyAllowed !== undefined
        ? { applicationPolicyAllowed: request.applicationPolicyAllowed }
        : {}),
    });
    if (!authorization.allowed) {
      await this.#recordAuthorization(
        request.envelope.operationId,
        request.transport,
        request.audience,
        authorization,
      );
      return authorization;
    }
    const effectiveScope = intersectApplicationScopes(
      operation.authority.defaultScope,
      request.target,
      ...envelopeScopes,
      ...(request.scopeEvidence ?? []),
    );
    const receipt: ApplicationAuthorizationReceipt = {
      ...authorization.receipt,
      workloadEnvelopeId: request.envelope.id,
      executionPrincipalId: request.principal.id,
    };
    const effective: ApplicationEffectiveAuthority = {
      operationId: operation.id,
      catalogRevision: catalog.revision,
      authorityRevision: receipt.authorityRevision,
      workloadEnvelopeId: request.envelope.id,
      grantIds: [...receipt.matchedGrantIds],
      inputDigest: request.inputDigest,
      target: request.target,
      scope: effectiveScope,
      audience: request.audience,
      transport: request.transport,
    };
    const result: ApplicationExecutionAuthorizationResult = {
      allowed: true,
      receipt,
      principal: {
        ...request.principal,
        effectiveAuthority: [
          ...request.principal.effectiveAuthority.filter((candidate) =>
            candidate.workloadEnvelopeId !== request.envelope.id),
          effective,
        ],
      },
    };
    await this.#recordAuthorization(
      request.envelope.operationId,
      request.transport,
      request.audience,
      { allowed: true, receipt },
    );
    return result;
  }

  /**
   * Framework runtimes use the authority database as the canonical
   * application-scoped administrative observation store. Application code
   * never receives this method and never wires an observation sink.
   */
  async observe(
    observation: ApplicationOperationalObservationInput,
    transaction?: ApplicationAuthorityPostgresTransaction,
  ): Promise<void> {
    if (this.#readOnly) return;
    const activeTransaction = transaction ?? activeRuntimeTransactions.get(this);
    if (activeTransaction) {
      await this.#prepareObservations();
      // Inside an owning transaction the observation commits with it: a second pool connection
      // would be awaited while this one holds the application's catalog and authority locks.
      await this.#observations.upsert(observation, activeTransaction);
      return;
    }
    await retryTransientPostgresObservation(async () => {
      await this.#prepareObservations();
      await this.#observations.upsert(observation);
    });
  }

  async observeDeploymentReceipt(
    receipt: ApplicationDeploymentEvidenceReceipt,
  ): Promise<void> {
    await this.#prepareObservations();
    validateApplicationDeploymentEvidenceReceipt(receipt, {
      application: this.#application,
    });
    await this.#observations.upsert({
      id: `deployment-receipt:${receipt.action}:${receipt.installation.namespace}:${receipt.installation.name}`,
      domain: 'installation',
      subject: `${receipt.installation.namespace}/${receipt.installation.name}`,
      authority: 'provider',
      state: receipt.state === 'ready'
        ? 'ready'
        : receipt.state === 'action-required'
          ? 'failed'
          : 'unknown',
      source: 'archimancy-cli-deployment-receipt',
      causalId: receipt.id,
      evidence: {
        action: receipt.action,
        sourceGraphDigest: receipt.sourceGraphDigest,
        deploymentGraphDigest: receipt.deploymentGraphDigest,
        artifactSetDigest: receipt.artifactSetDigest,
        clusterDigest: receipt.cluster.digest,
        installation: receipt.installation,
        integrityDigest: receipt.integrity.digest,
        schemaRevision: receipt.schemaRevision,
      },
      observedAt: receipt.observedAt,
      expiresAt: receipt.expiresAt,
    });
  }

  async revalidate(
    receipt: ApplicationAuthorizationReceipt,
    boundary: Extract<ApplicationAuthorizationBoundary, 'execution' | 'protected-step' | 'pre-commit' | 'result-read' | 'subscription-resume'>,
    trustedContextDigest: string,
    transaction?: ApplicationAuthorityPostgresTransaction,
  ): Promise<ApplicationAuthorizationResult> {
    if (receipt.application !== this.#application) {
      return {
        allowed: false,
        code: 'AUTHORIZATION_OPERATION_MISMATCH',
        message: `Receipt ${receipt.id} belongs to application ${receipt.application}, not ${this.#application}.`,
      };
    }
    await this.prepare();
    const work = async () => {
      const catalog = await this.#catalogRepository.get(this.#application, receipt.catalogRevision);
      if (!catalog) {
        return {
          allowed: false as const,
          code: 'AUTHORIZATION_CATALOG_INACTIVE' as const,
          message: `Receipt ${receipt.id} references unavailable catalog ${receipt.catalogRevision}.`,
        };
      }
      return this.#authority.revalidateReceipt(receipt, catalog, boundary, trustedContextDigest);
    };
    if (!transaction) return work();
    // Reuse the facade's exact owning-transaction check. Repository nesting
    // alone can otherwise retain an ambient handle while ignoring a different
    // supplied pre-commit transaction.
    return this.withinTransaction(transaction, work);
  }

  /**
   * Runs authority work in an already-open PostgreSQL transaction. Signal
   * issuance uses this seam so exact-instance grants and the issuance outbox
   * share one commit boundary rather than coordinating two databases.
   */
  async withinTransaction<T>(
    transaction: ApplicationAuthorityPostgresTransaction,
    work: () => Promise<T>,
  ): Promise<T> {
    await this.prepare();
    const current = activeRuntimeTransactions.get(this);
    if (current && current !== transaction) {
      throw new Error('AUTHORITY_TRANSACTION_MISMATCH: nested authority work must retain its owning transaction.');
    }
    return this.#catalogRepository.withinTransaction(
      this.#application,
      transaction,
      () => this.#authorityRepository.withinTransaction(transaction,
        () => activeRuntimeTransactions.run(this, transaction, work)),
    );
  }

  async assignGrant(
    record: ApplicationGrantRecord,
    transaction?: ApplicationAuthorityPostgresTransaction,
  ): Promise<ApplicationGrantRecord> {
    await this.prepare();
    if (!transaction) return this.#authority.assignGrant(record);
    return this.withinTransaction(
      transaction,
      () => this.#authority.assignGrant(record),
    );
  }

  async authorityRevision(
    transaction?: ApplicationAuthorityPostgresTransaction,
  ): Promise<string> {
    await this.prepare();
    const read = async () => this.#authorityRepository.currentRevision
      ? this.#authorityRepository.currentRevision()
      : (await this.#authorityRepository.snapshot()).revision;
    return transaction ? this.withinTransaction(transaction, read) : read();
  }

  async revokeGrant(
    grantId: string,
    reason: string,
    transaction?: ApplicationAuthorityPostgresTransaction,
  ): Promise<ApplicationGrantRecord> {
    await this.prepare();
    if (!transaction) return this.#authority.revokeGrant(grantId, reason);
    return this.withinTransaction(
      transaction,
      () => this.#authority.revokeGrant(grantId, reason),
    );
  }

  async bootstrapRole(
    request: ApplicationRoleBootstrapRequest,
  ): Promise<readonly ApplicationGrantRecord[]> {
    await this.prepare();
    return this.#authority.bootstrapRole(request);
  }

  async bootstrapRoleAssignment(
    request: ApplicationRoleBootstrapRequest,
  ): Promise<ApplicationRoleAssignmentRecord | undefined> {
    await this.prepare();
    return this.#authority.bootstrapRoleAssignment(request);
  }

  async roleAssignmentsForIdentity(
    identity: ApplicationIdentityReference,
  ): Promise<readonly ApplicationRoleAssignmentRecord[]> {
    await this.prepare();
    return this.#authority.roleAssignmentsForIdentity(identity);
  }

  async assignBreakGlassRole(
    request: ApplicationBreakGlassRoleRequest,
  ): Promise<readonly ApplicationGrantRecord[]> {
    await this.prepare();
    return this.#authority.assignBreakGlassRole(request);
  }

  async revokeRoleForIdentity(
    roleId: string,
    identity: ApplicationIdentityReference,
    reason: string,
  ): Promise<readonly ApplicationGrantRecord[]> {
    await this.prepare();
    return this.#authority.revokeRoleForIdentity(roleId, identity, reason);
  }

  async revokeRoleAssignmentForIdentity(
    roleId: string,
    identity: ApplicationIdentityReference,
    reason: string,
  ): Promise<{
    readonly roleAssignments: readonly ApplicationRoleAssignmentRecord[];
    readonly grants: readonly ApplicationGrantRecord[];
  }> {
    await this.prepare();
    return this.#authority.revokeRoleAssignmentForIdentity(roleId, identity, reason);
  }

  async releaseEnvelope(receipt: ApplicationAuthorizationReceipt, envelopeId: string): Promise<void> {
    await this.prepare();
    await this.#catalogRepository.removeReference(
      this.#application,
      receipt.catalogRevision,
      'envelope',
      envelopeId,
    );
  }

  async #prepare(): Promise<ApplicationOperationCatalog> {
    this.#preparationPhase = 'authority-schema';
    await this.#authorityRepository.prepare(this.#schemaMode);
    this.#preparationWaitPoint = undefined;
    const catalog = this.#catalogActivation === 'verify'
      ? await this.#verifyActivatedCatalog()
      : await this.#activateDeclaredCatalog();
    retainOnlyActiveCachedCatalog(this.#catalogRepository, this.#application, catalog);
    this.#preparationPhase = 'ready';
    return catalog;
  }

  async #verifyActivatedCatalog(): Promise<ApplicationOperationCatalog> {
    this.#preparationPhase = 'catalog-verify';
    const { catalog } = await this.#catalogManager.verifyActive(this.#declaredCatalog);
    if (!this.#readOnly) {
      this.#preparationPhase = 'observation-schema';
      await this.#prepareObservations();
    }
    return catalog;
  }

  /** The active and draining catalog revisions: the ones whose authority is still live. */
  async #servedCatalogRevisions(): Promise<readonly string[]> {
    const served = this.#catalogRepository.servedHeaders
      ? await this.#catalogRepository.servedHeaders(this.#application)
      : (await this.#catalogRepository.list(this.#application))
        .filter((catalog) => catalog.state === 'active' || catalog.state === 'draining');
    return served.map((catalog) => catalog.revision);
  }

  async #activateDeclaredCatalog(): Promise<ApplicationOperationCatalog> {
    const stageMigrateAndActivate = async (): Promise<ApplicationCatalogTransition> => {
      this.#preparationPhase = 'catalog-stage';
      const intent = this.#activationIntent === undefined ? {} : { activationIntent: this.#activationIntent };
      const transition = await this.#catalogManager.stage(this.#declaredCatalog, intent);
      const operationIds = new Set(transition.catalog.operations.map((operation) => operation.id));
      if (this.#authorityManifest) {
        const unknown = this.#authorityManifest.permissions
          .flatMap((permission) => permission.operationIds)
          .filter((operationId) => !operationIds.has(operationId));
        if (unknown.length > 0) {
          throw new Error(`Application authority manifest ${this.#authorityManifest.revision} references unknown catalog operations: ${[...new Set(unknown)].sort().join(', ')}.`);
        }
      }
      if (transition.predecessor
        && transition.catalog.state === 'staged'
        && transition.predecessor.revision !== transition.catalog.revision) {
        const activeHeaders = await this.#catalogRepository.activeHeaders(this.#application);
        const alreadyActive = activeHeaders.some((header) => header.revision === transition.catalog.revision);
        if (!alreadyActive) {
          // Application-owned authority is declarative, so reconcile it to the
          // staged catalog before compatibility activation. Runtime grants then
          // migrate only when every operation they carry is compatible (or has an
          // explicit compatible replacement).
          this.#preparationPhase = 'predecessor-authority';
          const liveCatalogRevisions = await this.#servedCatalogRevisions();
          if (this.#authorityManifest) {
            await this.#authority.reconcileStaticAuthorityManifest(
              this.#authorityManifest,
              transition.catalog.revision,
              liveCatalogRevisions,
            );
          }
          const authorityRevision = this.#authorityRepository.currentRevision
            ? await this.#authorityRepository.currentRevision()
            : (await this.#authorityRepository.snapshot()).revision;
          await this.#authority.migrateCatalogAuthority(
            transition.predecessor,
            transition.catalog,
            authorityRevision,
            liveCatalogRevisions,
          );
          await this.#catalogRepository.pruneTerminalCommandEnvelopeReferences(
            this.#application,
            transition.predecessor.revision,
            transition.compatibility?.compatible === false
              ? { coordinatePreparation: true, targetActiveRevision: transition.catalog.revision }
              : { skipIfLocked: true, targetActiveRevision: transition.catalog.revision },
          );
        }
      }
      this.#preparationWaitPoint = undefined;
      this.#preparationPhase = 'catalog-activate';
      return this.#catalogManager.activate(
        this.#application,
        transition.catalog.revision,
        intent,
      );
    };
    let activated: ApplicationCatalogTransition;
    try {
      activated = await stageMigrateAndActivate();
    } catch (error) {
      if (!(error instanceof ApplicationCatalogError) || error.code !== 'CATALOG_INVALID_STATE') {
        throw error;
      }
      // If a concurrent rollout demoted the target revision to draining between
      // stage() and activate(), stage once more: a newer deploy intent revives
      // it, and an older one fails with CATALOG_SUPERSEDED.
      activated = await stageMigrateAndActivate();
    }
    this.#preparationPhase = 'static-authority';
    if (this.#authorityManifest) {
      await this.#authority.reconcileStaticAuthorityManifest(
        this.#authorityManifest,
        activated.catalog.revision,
        await this.#servedCatalogRevisions(),
      );
    }
    await this.#authority.retireSupersededFrameworkRoleGrants(activated.catalog);
    if (activated.predecessor) {
      // The transition that demoted a revision ends the drain of every older one whose work is done; what their
      // authority kept for them is dropped at the next reconcile.
      await this.#catalogManager.retireDrained(this.#application, [activated.catalog.revision, activated.predecessor.revision]);
    }
    this.#preparationPhase = 'observation-schema';
    await this.#prepareObservations();
    this.#preparationPhase = 'observation-write';
    await this.#observations.upsert({
      id: 'authority:operation-catalog',
      domain: 'authority',
      subject: `operation-catalog:${activated.catalog.revision}`,
      authority: 'canonical',
      state: 'ready',
      source: 'application-operation-authority-runtime',
      evidence: {
        catalogRevision: activated.catalog.revision,
        operationCount: activated.catalog.operations.length,
      },
      observedAt: new Date().toISOString(),
    });
    await this.#observations.upsert({
      id: 'database:transactional-authority',
      domain: 'database',
      subject: 'TransactionalDatabase',
      authority: 'canonical',
      state: 'ready',
      source: 'application-operation-authority-runtime',
      evidence: {
        prepared: true,
        catalogRevision: activated.catalog.revision,
      },
      observedAt: new Date().toISOString(),
    });
    return activated.catalog;
  }

  async #recordAuthorization(
    operationId: ApplicationOperationId,
    transport: ApplicationOperationTransport,
    audience: string,
    authorization:
      | ApplicationAuthorizationResult
      | ApplicationExecutionAuthorizationResult,
  ): Promise<void> {
    await this.#observations.upsert({
      // This table is a current-state register, not the authority audit log.
      // Reusing one identity per operation prevents high-frequency queries from
      // flooding the bounded operational snapshot with their own receipts.
      // The canonical authority tables retain every receipt and denial.
      id: `authority:operation:${operationId}`,
      domain: 'authority',
      subject: operationId,
      authority: 'canonical',
      state: authorization.allowed ? 'succeeded' : 'failed',
      ...(!authorization.allowed ? { reason: authorization.code } : {}),
      source: 'application-operation-authority-runtime',
      ...(authorization.allowed
        ? { causalId: authorization.receipt.id }
        : {}),
      evidence: authorization.allowed
        ? {
            operationId,
            audience,
            transport,
            receiptId: authorization.receipt.id,
          }
        : {
            operationId,
            audience,
            transport,
            code: authorization.code,
          },
      observedAt: new Date().toISOString(),
    }, activeRuntimeTransactions.get(this), { unlessBusy: true });
  }

  listStreamDeadLetters(
    options?: ListApplicationStreamDeadLettersOptions,
  ): Promise<readonly ApplicationStreamDeadLetterRecord[]> {
    return this.#streamDeadLetters.list(options);
  }

  getStreamDeadLetter(
    processor: string,
    stream: string,
    eventId: string,
  ): Promise<ApplicationStreamDeadLetterRecord | undefined> {
    return this.#streamDeadLetters.get(processor, stream, eventId);
  }

  countStreamDeadLetters(
    options?: CountApplicationStreamDeadLettersOptions,
  ): Promise<number> {
    return this.#streamDeadLetters.count(options);
  }

  replayStreamDeadLetter(
    options: ReplayApplicationStreamDeadLetterOptions,
  ): Promise<ReplayApplicationStreamDeadLetterResult> {
    return this.#streamDeadLetters.replay(options);
  }

  dismissStreamDeadLetter(
    processor: string,
    stream: string,
    eventId: string,
  ): Promise<boolean> {
    return this.#streamDeadLetters.dismiss(processor, stream, eventId);
  }

  /** Events the event log refused permanently, oldest first; each waits for an operator to replay or dismiss it. */
  listEventOutboxRefusals(
    options?: ListApplicationEventOutboxRefusalsOptions,
  ): Promise<readonly ApplicationEventOutboxRefusalRecord[]> {
    return this.#eventOutboxRefusals.list(options);
  }

  countEventOutboxRefusals(): Promise<number> {
    return this.#eventOutboxRefusals.count();
  }

  /** Returns a refused event to the outbox relay, which delivers it under its original id once the event log takes it. */
  replayEventOutboxRefusal(eventId: string): Promise<boolean> {
    return this.#eventOutboxRefusals.replay(eventId);
  }

  /** Settles a refused event undelivered; its refusal stays on the row until retention removes it. */
  dismissEventOutboxRefusal(eventId: string): Promise<boolean> {
    return this.#eventOutboxRefusals.dismiss(eventId);
  }

  async #executionDenied(
    request: ApplicationExecutionAuthorizationRequest,
    code: ApplicationExecutionDenialCode,
    message: string,
  ): Promise<ApplicationExecutionAuthorizationResult> {
    const denied = executionDenied(code, message);
    await this.#recordAuthorization(
      request.envelope.operationId,
      request.transport,
      request.audience,
      denied,
    );
    return denied;
  }
}

async function retryTransientPostgresObservation(operation: () => Promise<void>): Promise<void> {
  const maxElapsedMs = 30_000;
  const maxDelayMs = 2_000;
  const startedAt = Date.now();
  let baseDelayMs = 250;
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      await operation();
      return;
    } catch (error) {
      if (!isTransientPostgresConnectionError(error)) {
        throw error;
      }
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const remainingMs = maxElapsedMs - elapsedMs;
      if (remainingMs <= 0) {
        throw error;
      }
      const jittered = Math.max(1, Math.round(baseDelayMs * (0.5 + Math.random() * 0.5)));
      const delayMs = Math.min(jittered, maxDelayMs, remainingMs);
      const code = error && typeof error === 'object'
        ? readSafeObservationErrorProperty(error, 'code') ?? readSafeObservationErrorProperty(error, 'sqlState')
        : undefined;
      console.warn(JSON.stringify({
        event: 'archimancy-postgres-observation-retry',
        attempt,
        delayMs,
        elapsedMs,
        ...(typeof code === 'string' && /^[0-9A-Z_]+$/u.test(code) ? { code } : {}),
      }));
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      baseDelayMs = Math.min(maxDelayMs, baseDelayMs * 2);
    }
  }
}

export interface ApplicationOperatorAuthorityAdminOptions {
  readonly sql: ApplicationAuthorityPostgresSql;
  readonly application: string;
  readonly schemaMode?: 'migrate' | 'verify';
}

export interface ApplicationOperatorAuthorityAdmin {
  bootstrapRole(request: ApplicationRoleBootstrapRequest): Promise<readonly ApplicationGrantRecord[]>;
  bootstrapRoleAssignment?(request: ApplicationRoleBootstrapRequest): Promise<ApplicationRoleAssignmentRecord | undefined>;
  assignBreakGlassRole(request: ApplicationBreakGlassRoleRequest): Promise<readonly ApplicationGrantRecord[]>;
  revokeRoleForIdentity(
    roleId: string,
    identity: ApplicationIdentityReference,
    reason: string,
  ): Promise<readonly ApplicationGrantRecord[]>;
  revokeRoleAssignmentForIdentity?(
    roleId: string,
    identity: ApplicationIdentityReference,
    reason: string,
  ): Promise<{
    readonly roleAssignments: readonly ApplicationRoleAssignmentRecord[];
    readonly grants: readonly ApplicationGrantRecord[];
  }>;
  loadOperatorContext(): Promise<{
    readonly roleId: string;
    readonly issuer: ApplicationIdentityReference;
  }>;
}

/**
 * Administrative authority client for operator role lifecycle commands
 * (`bootstrap`, `revoke`, `break-glass`). Touches only `archimancy_authority_records`
 * and `archimancy_authority_audit`; never stages, activates, or demotes rows in
 * `archimancy_operation_catalogs`.
 */
export function createApplicationOperatorAuthorityAdmin(
  options: ApplicationOperatorAuthorityAdminOptions,
): ApplicationOperatorAuthorityAdmin {
  const repository = new PostgresApplicationAuthorityRepository(options.sql, options.application);
  const authority = new ApplicationAuthorityService(repository);
  const schemaMode = options.schemaMode ?? 'verify';
  const prepare = () => repository.prepare(schemaMode);
  return {
    async bootstrapRole(request) {
      await prepare();
      return authority.bootstrapRole(request);
    },
    async bootstrapRoleAssignment(request) {
      await prepare();
      return authority.bootstrapRoleAssignment(request);
    },
    async assignBreakGlassRole(request) {
      await prepare();
      return authority.assignBreakGlassRole(request);
    },
    async revokeRoleForIdentity(roleId, identity, reason) {
      await prepare();
      return authority.revokeRoleForIdentity(roleId, identity, reason);
    },
    async revokeRoleAssignmentForIdentity(roleId, identity, reason) {
      await prepare();
      return authority.revokeRoleAssignmentForIdentity(roleId, identity, reason);
    },
    async loadOperatorContext() {
      await prepare();
      const snapshot = await repository.snapshot();
      const role = snapshot.roles.find((candidate) => candidate.name === 'application-operator' && !candidate.retiredAt);
      if (!role) {
        throw new Error(`Application ${options.application} has no active application-operator role in archimancy_authority_records.`);
      }
      const issuer = (snapshot.roleAssignments ?? []).find(
        (assignment) => assignment.issuedBy.kind === 'service' && assignment.issuedBy.subject === 'application-authority',
      )?.issuedBy ?? snapshot.grants.find(
        (grant) => grant.issuedBy.kind === 'service' && grant.issuedBy.subject === 'application-authority',
      )?.issuedBy ?? {
        id: `identity:${options.application}:application`,
        kind: 'service' as const,
        issuer: `archimancy://${options.application}`,
        subject: 'application-authority',
      };
      return { roleId: role.id, issuer };
    },
  };
}

/**
 * Discovers application names currently recorded in `archimancy_authority_records`
 * when operator CLI commands run without local compiled artifacts.
 */
export async function listAuthorityApplications(
  sql: ApplicationAuthorityPostgresSql,
): Promise<readonly string[]> {
  const rows = await sql.unsafe(
    'SELECT DISTINCT application FROM archimancy_authority_records ORDER BY application ASC',
  );
  return rows
    .map((row) => row.application)
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
}

export function createApplicationOperationAuthorityRuntime(
  options: ApplicationOperationAuthorityRuntimeOptions,
): ApplicationOperationAuthorityRuntime {
  return new ApplicationOperationAuthorityRuntime(options);
}

function anonymousAccessStillEnabled(
  kind: 'query' | 'intake',
  declaredOperation: ApplicationOperationDescriptor,
  activeOperation: ApplicationOperationDescriptor,
  audience: string,
  transport: ApplicationOperationTransport | undefined,
): boolean {
  if (kind === 'query') {
    if (declaredOperation.kind !== 'query'
      || declaredOperation.authority.classification !== 'public'
      || declaredOperation.authority.anonymousAccess !== true
      || activeOperation.kind !== 'query'
      || activeOperation.authority.classification !== 'public'
      || activeOperation.authority.anonymousAccess !== true) {
      return false;
    }
  } else if (!isAnonymousIntakeOperation(declaredOperation) || !isAnonymousIntakeOperation(activeOperation)) {
    return false;
  }
  if (activeOperation.authority.audiences && !activeOperation.authority.audiences.includes(audience)) {
    return false;
  }
  if (transport !== undefined && activeOperation.authority.transports
    && !activeOperation.authority.transports.includes(transport)) {
    return false;
  }
  const declaredChecks = new Set(declaredOperation.authority.checks);
  if (activeOperation.authority.checks.some((check) => !declaredChecks.has(check))) {
    return false;
  }
  const relevantDeclared = transport === undefined
    ? declaredOperation.transports
    : declaredOperation.transports.filter((binding) => binding.transport === transport);
  if (relevantDeclared.length === 0
    || !relevantDeclared.every((declaredBinding) =>
      activeOperation.transports.some((activeBinding) => sameCatalogValue(declaredBinding, activeBinding)))) {
    return false;
  }
  return sameCatalogValue(declaredOperation.authority.defaultScope, activeOperation.authority.defaultScope);
}

function executionDenied(code: ApplicationExecutionDenialCode, message: string): ApplicationExecutionAuthorizationResult {
  return { allowed: false, code, message };
}
