// typecast-file-boundary: operation catalog activation validates revisions, schema identities, and stored JSON before restoring catalog contracts.
import type {
  ApplicationCatalogRevisionId,
  ApplicationOperationCatalog,
  ApplicationOperationCompatibilityChange,
  ApplicationOperationCompatibilityReport,
  ApplicationOperationDescriptor,
  ApplicationOperationId,
} from '@archimancy/core';
import { validateApplicationOperationCatalog } from '@archimancy/core';
import { sameApplicationOperationContract, sameCatalogValue } from './operation-contract-identity.js';

export interface ApplicationCatalogReferenceSnapshot {
  readonly grantIds: readonly string[];
  readonly envelopeIds: readonly string[];
  readonly workflowIds: readonly string[];
  readonly sessionIds: readonly string[];
  /**
   * Exact operation identities carried by a durable reference. Missing or
   * empty entries remain fail-closed because their compatibility cannot be
   * proven.
   */
  readonly operationIdsByReference?: Readonly<Record<string, readonly ApplicationOperationId[]>>;
}

export interface ApplicationActiveOperationCatalogHeader {
  readonly revision: ApplicationCatalogRevisionId;
  readonly digest: string;
}

export interface ApplicationOperationCatalogRepository {
  /**
   * Optional atomic, single-statement committed view of ALL application revisions,
   * including active and predecessors. No cached/mixed-epoch views or effects.
   * Absence or read failure preserves authoritative locked preparation.
   */
  preparationSnapshot?(application: string): Promise<readonly ApplicationOperationCatalog[]>;
  /**
   * Optional lightweight lookup returning only the revision and digest of active
   * catalog rows, avoiding full-table historical JSONB transfer on hot read paths.
   */
  activeHeaders?(application: string): Promise<readonly ApplicationActiveOperationCatalogHeader[]>;
  /**
   * Optional lightweight lookup returning only the revision, state, and digest of
   * served (`active` and `draining`) catalog rows, avoiding full-table JSONB scans.
   */
  servedHeaders?(application: string): Promise<readonly {
    readonly revision: ApplicationCatalogRevisionId;
    readonly state: 'active' | 'draining';
    readonly digest: string;
  }[]>;
  /**
   * Optional targeted lookup loading only the currently active catalog(s)
   * plus the specified revisions, avoiding full-table historical JSONB scans
   * when many retired revisions exist.
   */
  relevantCatalogs?(
    application: string,
    revisions: readonly ApplicationCatalogRevisionId[],
  ): Promise<readonly ApplicationOperationCatalog[]>;
  list(application: string): Promise<readonly ApplicationOperationCatalog[]>;
  get(application: string, revision: ApplicationCatalogRevisionId): Promise<ApplicationOperationCatalog | undefined>;
  put(catalog: ApplicationOperationCatalog): Promise<void>;
  references(application: string, revision: ApplicationCatalogRevisionId): Promise<ApplicationCatalogReferenceSnapshot>;
  putReference(
    application: string,
    revision: ApplicationCatalogRevisionId,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
    operationIds?: readonly ApplicationOperationId[],
  ): Promise<void>;
  removeReference(
    application: string,
    revision: ApplicationCatalogRevisionId,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
  ): Promise<void>;
  /** Optional same-lock single-writer preparation, with followers reading outside transactions. */
  preparationTransaction?<T>(application: string, ready: () => Promise<T | undefined>, work: () => Promise<T>): Promise<T>;
  transaction<T>(application: string, work: () => Promise<T>): Promise<T>;
}

/**
 * The deploy that started the process making a catalog transition. A deploy
 * issues a newer intent whenever it ships a different catalog revision, so
 * intents order activations by deploy, not by which process started last.
 * Processes started without one (local development, older bundles) keep the
 * unordered behavior until an intent has been recorded for the application.
 */
export interface ApplicationCatalogActivationOptions {
  readonly activationIntent?: number;
}

export interface ApplicationCatalogTransition {
  readonly catalog: ApplicationOperationCatalog;
  readonly predecessor?: ApplicationOperationCatalog;
  readonly compatibility?: ApplicationOperationCompatibilityReport;
}

export class ApplicationOperationCatalogManager {
  readonly #repository: ApplicationOperationCatalogRepository;
  readonly #now: () => string;

  constructor(repository: ApplicationOperationCatalogRepository, options: { readonly now?: () => string } = {}) {
    this.#repository = repository;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  async stage(
    catalog: ApplicationOperationCatalog,
    options: ApplicationCatalogActivationOptions = {},
  ): Promise<ApplicationCatalogTransition> {
    const diagnostics = validateApplicationOperationCatalog(catalog);
    if (diagnostics.length > 0) {
      throw new ApplicationCatalogError(
        'CATALOG_INVALID',
        `Operation catalog ${catalog.revision} is invalid: ${diagnostics.map((diagnostic) => diagnostic.message).join(' ')}`,
      );
    }
    if (catalog.state !== 'proposed') {
      throw new ApplicationCatalogError('CATALOG_INVALID_STATE', `Only proposed catalogs can be staged; ${catalog.revision} is ${catalog.state}.`);
    }
    const requestedRevisions = [
      catalog.revision,
      ...(catalog.predecessor ? [catalog.predecessor] : []),
    ];
    const readPrepared = async (): Promise<ApplicationCatalogTransition | undefined> => {
      const snapshot = this.#repository.relevantCatalogs
        ? await relevantCatalogSnapshot(this.#repository, catalog.application, requestedRevisions)
        : await preparationSnapshot(this.#repository, catalog.application);
      const prepared = snapshot?.find(existing => existing.revision === catalog.revision);
      const active = snapshot?.find(existing => existing.state === 'active');
      if (prepared && prepared.digest === catalog.digest
        && sameCatalogOperations(prepared.operations, catalog.operations)
        && (prepared.state === 'active'
          || (prepared.state === 'staged' && !intentSuperseded(prepared.revision, active, options.activationIntent)))) {
        const predecessor = prepared.state === 'staged' && active && active.revision !== prepared.revision
          ? active
          : (prepared.predecessor ? snapshot?.find(existing => existing.revision === prepared.predecessor) : active);
        return { catalog: prepared, ...(predecessor ? { predecessor,
          compatibility: compareApplicationOperationCatalogs(predecessor, prepared) } : {}) };
      }
      return undefined;
    };
    const work = async (): Promise<ApplicationCatalogTransition> => {
      // Load only active + candidate + explicit predecessor under the canonical lock
      // instead of transferring every historical retired catalog document.
      const catalogs = this.#repository.relevantCatalogs
        ? await this.#repository.relevantCatalogs(catalog.application, requestedRevisions)
        : await this.#repository.list(catalog.application);
      const existing = catalogs.find(candidate => candidate.revision === catalog.revision);
      if (existing) {
        const active = catalogs.find((candidate) => candidate.state === 'active');
        if (existing.state === 'draining' || existing.state === 'retired') {
          assertIntentMayRevive(existing, active, options.activationIntent);
          if (existing.application !== catalog.application
            || !sameCatalogOperations(existing.operations, catalog.operations)) {
            throw new ApplicationCatalogError('CATALOG_REVISION_CONFLICT', `Catalog revision ${catalog.revision} already exists with digest ${existing.digest}.`);
          }
          const predecessor = catalog.predecessor
            ? catalogs.find(candidate => candidate.revision === catalog.predecessor)
            : active;
          if (active && predecessor?.revision !== active.revision) {
            throw new ApplicationCatalogError(
              'CATALOG_PREDECESSOR_MISMATCH',
              `Catalog ${catalog.revision} must name active revision ${active.revision} as its predecessor.`,
            );
          }
          const compatibility = predecessor ? compareApplicationOperationCatalogs(predecessor, catalog) : undefined;
          const { drainingAt: _drainingAt, retiredAt: _retiredAt, predecessor: _priorPredecessor, ...rest } = existing;
          const restaged: ApplicationOperationCatalog = {
            ...rest,
            digest: catalog.digest,
            operations: catalog.operations,
            ...(predecessor ? { predecessor: predecessor.revision } : {}),
            state: 'staged',
            stagedAt: this.#now(),
          };
          await this.#repository.put(restaged);
          return {
            catalog: restaged,
            ...(predecessor ? { predecessor } : {}),
            ...(compatibility ? { compatibility } : {}),
          };
        }
        if (existing.digest !== catalog.digest || !sameCatalogOperations(existing.operations, catalog.operations)) {
          throw new ApplicationCatalogError('CATALOG_REVISION_CONFLICT', `Catalog revision ${catalog.revision} already exists with digest ${existing.digest}.`);
        }
        if (existing.state === 'staged') assertIntentMayActivate(existing.revision, active, options.activationIntent);
        const predecessor = existing.state === 'staged' && active && active.revision !== existing.revision
          ? active
          : (existing.predecessor
            ? catalogs.find(candidate => candidate.revision === existing.predecessor)
            : active);
        return {
          catalog: existing,
          ...(predecessor ? { predecessor } : {}),
          ...(predecessor
            ? { compatibility: compareApplicationOperationCatalogs(predecessor, existing) }
            : {}),
        };
      }
      const active = catalogs.find((candidate) => candidate.state === 'active');
      assertIntentMayActivate(catalog.revision, active, options.activationIntent);
      const predecessor = catalog.predecessor
        ? catalogs.find(candidate => candidate.revision === catalog.predecessor)
        : active;
      if (active && predecessor?.revision !== active.revision) {
        throw new ApplicationCatalogError(
          'CATALOG_PREDECESSOR_MISMATCH',
          `Catalog ${catalog.revision} must name active revision ${active.revision} as its predecessor.`,
        );
      }
      const compatibility = predecessor ? compareApplicationOperationCatalogs(predecessor, catalog) : undefined;
      const staged: ApplicationOperationCatalog = {
        ...catalog,
        state: 'staged',
        stagedAt: this.#now(),
      };
      await this.#repository.put(staged);
      return {
        catalog: staged,
        ...(predecessor ? { predecessor } : {}),
        ...(compatibility ? { compatibility } : {}),
      };
    };
    return prepareCatalog(this.#repository, catalog.application, readPrepared, work);
  }

  async activate(
    application: string,
    revision: ApplicationCatalogRevisionId,
    options: ApplicationCatalogActivationOptions = {},
  ): Promise<ApplicationCatalogTransition> {
    const intent = options.activationIntent;
    const readPrepared = async (): Promise<ApplicationCatalogTransition | undefined> => {
      const snapshot = this.#repository.relevantCatalogs
        ? await relevantCatalogSnapshot(this.#repository, application, [revision])
        : await preparationSnapshot(this.#repository, application);
      const active = snapshot?.find(candidate => candidate.revision === revision && candidate.state === 'active');
      return active && !newerIntent(intent, active.activationIntent) ? { catalog: active } : undefined;
    };
    const work = async (): Promise<ApplicationCatalogTransition> => {
      const catalogs = this.#repository.relevantCatalogs
        ? await this.#repository.relevantCatalogs(application, [revision])
        : await this.#repository.list(application);
      const candidate = catalogs.find(value => value.revision === revision);
      if (!candidate) throw new ApplicationCatalogError('CATALOG_NOT_FOUND', `Operation catalog ${application}/${revision} does not exist.`);
      if (candidate.state === 'active') {
        if (!newerIntent(intent, candidate.activationIntent)) return { catalog: candidate };
        // A later deploy of the active revision raises the application's
        // intent, so processes of the deploys before it cannot revive theirs.
        const raised: ApplicationOperationCatalog = { ...candidate, activationIntent: intent };
        await this.#repository.put(raised);
        return { catalog: raised };
      }
      if (candidate.state !== 'staged') {
        throw new ApplicationCatalogError('CATALOG_INVALID_STATE', `Catalog ${revision} must be staged before activation; it is ${candidate.state}.`);
      }
      const active = catalogs.find((catalog) => catalog.state === 'active');
      assertIntentMayActivate(revision, active, intent);
      const activeReferences = active
        ? await this.#repository.references(application, active.revision)
        : undefined;
      const compatibility = active
        ? compareApplicationOperationCatalogs(active, candidate, activeReferences)
        : undefined;
      const blockingReferences = compatibility
        ? [...compatibility.blockingGrantIds, ...compatibility.blockingEnvelopeIds]
        : [];
      const otherBlockingReferences = compatibility
        ? [...compatibility.blockingWorkflowIds, ...compatibility.blockingSessionIds]
        : [];
      if (compatibility && !compatibility.compatible
        && (blockingReferences.length > 0 || otherBlockingReferences.length > 0)) {
        throw new ApplicationCatalogError(
          'CATALOG_INCOMPATIBLE',
          `Catalog ${revision} cannot activate while incompatible operations remain referenced: ${[
            ...blockingReferences,
            ...otherBlockingReferences,
          ].join(', ')}. Migrate or drain those durable references before activation.`,
        );
      }
      const activatedAt = this.#now();
      if (active) {
        await this.#repository.put({ ...active, state: 'draining', drainingAt: activatedAt });
      }
      const recordedIntent = laterIntent(laterIntent(active?.activationIntent, candidate.activationIntent), intent);
      const activated: ApplicationOperationCatalog = {
        ...candidate,
        state: 'active',
        activatedAt,
        ...(recordedIntent === undefined ? {} : { activationIntent: recordedIntent }),
      };
      await this.#repository.put(activated);
      return {
        catalog: activated,
        ...(active ? { predecessor: active } : {}),
        ...(compatibility ? { compatibility } : {}),
      };
    };
    return prepareCatalog(this.#repository, application, readPrepared, work);
  }

  /**
   * The declared catalog as a deploy step activated it, for a process that
   * serves it but never stages or activates it. Refuses while the revision is
   * not active, so the process stays unready instead of moving the application.
   */
  async verifyActive(catalog: ApplicationOperationCatalog): Promise<ApplicationCatalogTransition> {
    const existing = await this.#repository.get(catalog.application, catalog.revision);
    if (existing?.state !== 'active') {
      throw new ApplicationCatalogError(
        'CATALOG_NOT_ACTIVE',
        `Operation catalog ${catalog.application}/${catalog.revision} is ${existing?.state ?? 'not staged'}; its deploy activates it before this process serves it.`,
      );
    }
    if (existing.digest !== catalog.digest || !sameCatalogOperations(existing.operations, catalog.operations)) {
      throw new ApplicationCatalogError('CATALOG_REVISION_CONFLICT', `Catalog revision ${catalog.revision} already exists with digest ${existing.digest}.`);
    }
    return { catalog: existing };
  }

  async retire(application: string, revision: ApplicationCatalogRevisionId): Promise<ApplicationOperationCatalog> {
    return this.#repository.transaction(application, async () => {
      const catalog = await requiredCatalog(this.#repository, application, revision);
      if (catalog.state === 'retired') return catalog;
      if (catalog.state !== 'draining') {
        throw new ApplicationCatalogError('CATALOG_INVALID_STATE', `Only a draining catalog can retire; ${revision} is ${catalog.state}.`);
      }
      const references = await this.#repository.references(application, revision);
      const blocking = [
        ...references.grantIds,
        ...references.envelopeIds,
        ...references.workflowIds,
        ...references.sessionIds,
      ];
      if (blocking.length > 0) {
        throw new ApplicationCatalogError('CATALOG_REFERENCED', `Catalog ${revision} still has ${blocking.length} live reference(s): ${blocking.join(', ')}.`);
      }
      const retired: ApplicationOperationCatalog = {
        ...catalog,
        state: 'retired',
        retiredAt: this.#now(),
      };
      await this.#repository.put(retired);
      return retired;
    });
  }

  /**
   * Retires every draining revision of `application` except those in `keep` that no durable reference (grant,
   * envelope, workflow or session) still holds; a referenced revision keeps draining. The deploy that demotes a
   * revision keeps it and the new one, so an older revision's drain ends at the next deploy once its work is done.
   */
  async retireDrained(application: string, keep: readonly ApplicationCatalogRevisionId[]): Promise<readonly ApplicationCatalogRevisionId[]> {
    const retired: ApplicationCatalogRevisionId[] = [];
    for (const catalog of await this.#repository.list(application)) {
      if (catalog.state !== 'draining' || keep.includes(catalog.revision)) continue;
      try {
        await this.retire(application, catalog.revision);
        retired.push(catalog.revision);
      } catch (error) {
        if (!(error instanceof ApplicationCatalogError) || error.code !== 'CATALOG_REFERENCED') throw error;
      }
    }
    return retired;
  }

  async resolve(
    application: string,
    operationId: ApplicationOperationId,
    revision?: ApplicationCatalogRevisionId,
  ): Promise<ApplicationOperationDescriptor> {
    let catalogs: readonly ApplicationOperationCatalog[];
    if (revision) {
      catalogs = [await requiredCatalog(this.#repository, application, revision)];
    } else if (this.#repository.servedHeaders) {
      const headers = await this.#repository.servedHeaders(application);
      const loaded = await Promise.all(headers.map((header) => this.#repository.get(application, header.revision)));
      catalogs = loaded.filter((catalog): catalog is ApplicationOperationCatalog => catalog !== undefined);
    } else {
      catalogs = await this.#repository.list(application);
    }
    const eligible = catalogs.filter((catalog) => catalog.state === 'active' || catalog.state === 'draining');
    const operation = eligible.flatMap((catalog) => catalog.operations).find((candidate) => candidate.id === operationId);
    if (!operation) {
      throw new ApplicationCatalogError(
        'CATALOG_OPERATION_UNAVAILABLE',
        `Operation ${operationId} is unknown or retired${revision ? ` in catalog ${revision}` : ''}.`,
      );
    }
    return operation;
  }
}

function newerIntent(intent: number | undefined, recorded: number | undefined): intent is number {
  return intent !== undefined && (recorded === undefined || intent > recorded);
}

function laterIntent(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.max(left, right);
}

/**
 * A deploy intent older than the active revision's comes from a superseded
 * deploy, so its revision never activates. Staging checks this as well as
 * activation: the runtime reconciles application authority to a staged
 * revision before activating it, and static grants are one record per id, so a
 * process that stages a revision it cannot activate would leave the active
 * revision's grants pointing at a catalog nothing serves.
 */
function intentSuperseded(
  revision: ApplicationCatalogRevisionId,
  active: ApplicationOperationCatalog | undefined,
  intent: number | undefined,
): active is ApplicationOperationCatalog {
  return active !== undefined && active.revision !== revision && intent !== undefined
    && active.activationIntent !== undefined && intent < active.activationIntent;
}

function assertIntentMayActivate(
  revision: ApplicationCatalogRevisionId,
  active: ApplicationOperationCatalog | undefined,
  intent: number | undefined,
): void {
  if (!intentSuperseded(revision, active, intent)) return;
  throw new ApplicationCatalogError(
    'CATALOG_SUPERSEDED',
    `Catalog ${revision} comes from deploy intent ${intent}, older than active revision ${active.revision} (intent ${active.activationIntent}); it does not activate.`,
  );
}

/**
 * A draining or retired revision was superseded. Once the application has
 * recorded a deploy intent, only a newer deploy of that revision (for example
 * a deliberate rollback) may bring it back; a restarted process of an older
 * deploy, or a process without an intent, may not.
 */
function assertIntentMayRevive(
  existing: ApplicationOperationCatalog,
  active: ApplicationOperationCatalog | undefined,
  intent: number | undefined,
): void {
  if (!active || active.revision === existing.revision || active.activationIntent === undefined) return;
  if (newerIntent(intent, active.activationIntent)) return;
  throw new ApplicationCatalogError(
    'CATALOG_SUPERSEDED',
    `Catalog ${existing.revision} is ${existing.state}: active revision ${active.revision} came from deploy intent ${active.activationIntent}, and this process ${intent === undefined ? 'carries no deploy intent' : `carries intent ${intent}`}. Only a newer deploy of ${existing.revision} activates it again.`,
  );
}

// This private marker is created only around the optional read optimization.
// Validation, locked reads, conflicts and writes never enter this catch scope.
class CatalogPreparationSnapshotUnavailable extends Error {}

function sameCatalogOperations(
  left: readonly ApplicationOperationDescriptor[],
  right: readonly ApplicationOperationDescriptor[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftOp = left[index];
    const rightOp = right[index];
    if (!leftOp || !rightOp || !sameApplicationOperationContract(leftOp, rightOp)) return false;
  }
  return true;
}

async function preparationSnapshot(repository: ApplicationOperationCatalogRepository, application: string) {
  try { return await repository.preparationSnapshot?.(application); }
  catch { throw new CatalogPreparationSnapshotUnavailable(); }
}
async function relevantCatalogSnapshot(
  repository: ApplicationOperationCatalogRepository,
  application: string,
  revisions: readonly ApplicationCatalogRevisionId[],
) {
  try { return await repository.relevantCatalogs?.(application, revisions); }
  catch { throw new CatalogPreparationSnapshotUnavailable(); }
}
async function prepareCatalog<T>(repository: ApplicationOperationCatalogRepository, application: string,
  ready: () => Promise<T | undefined>, work: () => Promise<T>): Promise<T> {
  try {
    const prepared = await ready();
    if (prepared !== undefined) return prepared;
    return await (repository.preparationTransaction
      ? repository.preparationTransaction(application, ready, work)
      : repository.transaction(application, work));
  } catch (cause) {
    if (!(cause instanceof CatalogPreparationSnapshotUnavailable)) throw cause;
    // One fallback only. The original canonical lock and authoritative reread
    // prove the transition; their exact failure remains the failure returned.
    return repository.transaction(application, work);
  }
}

export class InMemoryApplicationOperationCatalogRepository implements ApplicationOperationCatalogRepository {
  readonly #catalogs = new Map<string, ApplicationOperationCatalog>();
  readonly #references = new Map<string, ApplicationCatalogReferenceSnapshot>();
  #tail = Promise.resolve();

  async list(application: string): Promise<readonly ApplicationOperationCatalog[]> {
    return [...this.#catalogs.values()]
      .filter((catalog) => catalog.application === application)
      .sort((left, right) => left.revision.localeCompare(right.revision))
      .map(clone);
  }

  async get(application: string, revision: ApplicationCatalogRevisionId): Promise<ApplicationOperationCatalog | undefined> {
    const catalog = this.#catalogs.get(catalogKey(application, revision));
    return catalog ? clone(catalog) : undefined;
  }

  async put(catalog: ApplicationOperationCatalog): Promise<void> {
    this.#catalogs.set(catalogKey(catalog.application, catalog.revision), clone(catalog));
  }

  async references(application: string, revision: ApplicationCatalogRevisionId): Promise<ApplicationCatalogReferenceSnapshot> {
    return clone(this.#references.get(catalogKey(application, revision)) ?? {
      grantIds: [],
      envelopeIds: [],
      workflowIds: [],
      sessionIds: [],
      operationIdsByReference: {},
    });
  }

  setReferences(application: string, revision: ApplicationCatalogRevisionId, references: ApplicationCatalogReferenceSnapshot): void {
    this.#references.set(catalogKey(application, revision), clone(references));
  }

  async putReference(
    application: string,
    revision: ApplicationCatalogRevisionId,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
    operationIds: readonly ApplicationOperationId[] = [],
  ): Promise<void> {
    const key = catalogKey(application, revision);
    const current = await this.references(application, revision);
    const field = referenceKindField(kind);
    this.#references.set(key, {
      ...current,
      [field]: [...new Set([...current[field], referenceId])].sort(),
      operationIdsByReference: {
        ...(current.operationIdsByReference ?? {}),
        [referenceOperationKey(kind, referenceId)]: [...new Set(operationIds)].sort(),
      },
    });
  }

  async removeReference(
    application: string,
    revision: ApplicationCatalogRevisionId,
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    referenceId: string,
  ): Promise<void> {
    const key = catalogKey(application, revision);
    const current = await this.references(application, revision);
    const field = referenceKindField(kind);
    this.#references.set(key, {
      ...current,
      [field]: current[field].filter((candidate) => candidate !== referenceId),
      operationIdsByReference: Object.fromEntries(
        Object.entries(current.operationIdsByReference ?? {})
          .filter(([key]) => key !== referenceOperationKey(kind, referenceId)),
      ),
    });
  }

  async transaction<T>(_application: string, work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prior = this.#tail;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prior;
    try {
      return await work();
    } finally {
      release();
    }
  }
}

export type ApplicationCatalogErrorCode =
  | 'CATALOG_INVALID'
  | 'CATALOG_INVALID_STATE'
  | 'CATALOG_REVISION_CONFLICT'
  | 'CATALOG_PREDECESSOR_MISMATCH'
  | 'CATALOG_INCOMPATIBLE'
  | 'CATALOG_REFERENCED'
  | 'CATALOG_NOT_FOUND'
  | 'CATALOG_OPERATION_UNAVAILABLE'
  | 'CATALOG_SUPERSEDED'
  | 'CATALOG_NOT_ACTIVE';

export class ApplicationCatalogError extends Error {
  readonly code: ApplicationCatalogErrorCode;

  constructor(code: ApplicationCatalogErrorCode, message: string) {
    super(message);
    this.name = 'ApplicationCatalogError';
    this.code = code;
  }
}

export function compareApplicationOperationCatalogs(
  from: ApplicationOperationCatalog,
  to: ApplicationOperationCatalog,
  references: {
    readonly grantIds?: readonly string[];
    readonly envelopeIds?: readonly string[];
    readonly workflowIds?: readonly string[];
    readonly sessionIds?: readonly string[];
    readonly operationIdsByReference?: Readonly<Record<string, readonly ApplicationOperationId[]>>;
  } = {},
): ApplicationOperationCompatibilityReport {
  const changes: ApplicationOperationCompatibilityChange[] = [];
  const fromById = new Map(from.operations.map((operation) => [operation.id, operation]));
  const toById = new Map(to.operations.map((operation) => [operation.id, operation]));
  const replacementsByPriorId = new Map(
    to.operations
      .filter((operation) => operation.replaces)
      .map((operation) => [operation.replaces!.operationId, operation] as const),
  );
  for (const operation of from.operations) {
    const next = toById.get(operation.id);
    if (!next) {
      const replacement = replacementsByPriorId.get(operation.id);
      changes.push({
        operationId: operation.id,
        kind: replacement?.replaces?.compatible ? 'replaced' : 'removed',
        message: replacement?.replaces?.compatible
          ? `Operation ${operation.id} is replaced by ${replacement.id}.`
          : `Operation ${operation.id} was removed without a compatible replacement.`,
        ...(replacement?.replaces
          ? {
              replacement: {
                ...replacement.replaces,
                operationId: replacement.id,
              },
            }
          : {}),
      });
      continue;
    }
    const compatibility = compareOperation(operation, next);
    changes.push({
      operationId: operation.id,
      kind: compatibility.kind,
      message: compatibility.message,
    });
  }
  for (const operation of to.operations) {
    if (!fromById.has(operation.id) && !operation.replaces) {
      changes.push({ operationId: operation.id, kind: 'added', message: `Operation ${operation.id} was added.` });
    }
  }
  const incompatibleOperationIds = new Set(
    changes
      .filter((change) => change.kind === 'removed' || change.kind === 'incompatible')
      .map((change) => change.operationId),
  );
  const incompatible = incompatibleOperationIds.size > 0;
  const blocking = (
    kind: 'grant' | 'envelope' | 'workflow' | 'session',
    ids: readonly string[] | undefined,
  ) => incompatible
    ? [...(ids ?? [])].filter((id) => {
        const operationIds = references.operationIdsByReference?.[referenceOperationKey(kind, id)];
        return !operationIds || operationIds.length === 0
          || operationIds.some((operationId) => incompatibleOperationIds.has(operationId));
      })
    : [];
  return {
    fromRevision: from.revision,
    toRevision: to.revision,
    compatible: !incompatible,
    changes,
    blockingGrantIds: blocking('grant', references.grantIds),
    blockingEnvelopeIds: blocking('envelope', references.envelopeIds),
    blockingWorkflowIds: blocking('workflow', references.workflowIds),
    blockingSessionIds: blocking('session', references.sessionIds),
  };
}

function referenceOperationKey(
  kind: 'grant' | 'envelope' | 'workflow' | 'session',
  referenceId: string,
): string {
  return `${kind}:${referenceId}`;
}

function compareOperation(
  from: ApplicationOperationDescriptor,
  to: ApplicationOperationDescriptor,
): { readonly kind: ApplicationOperationCompatibilityChange['kind']; readonly message: string } {
  if (from.kind !== to.kind || from.target?.identity.digest !== to.target?.identity.digest) {
    return { kind: 'incompatible', message: `Operation ${from.id} changed kind or target identity.` };
  }
  if (from.input.digest !== to.input.digest
    && (sameCatalogValue(from.input.schema, to.input.schema)
      || !isCompatibleSchemaEvolution(from.input.schema, to.input.schema, 'input'))) {
    return { kind: 'incompatible', message: `Operation ${from.id} changed its input or output schema.` };
  }
  if (from.output.digest !== to.output.digest
    && (sameCatalogValue(from.output.schema, to.output.schema)
      || !isCompatibleSchemaEvolution(from.output.schema, to.output.schema, 'output'))) {
    return { kind: 'incompatible', message: `Operation ${from.id} changed its input or output schema.` };
  }
  if (from.authority.classification !== to.authority.classification
    || from.authority.delegable !== to.authority.delegable
    || from.authority.grantable !== to.authority.grantable) {
    return { kind: 'incompatible', message: `Operation ${from.id} changed its authority classification.` };
  }
  return { kind: 'compatible', message: `Operation ${from.id} remains compatible.` };
}

type SchemaObject = Readonly<Record<string, unknown>>;

function isSchemaObject(value: unknown): value is SchemaObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveSchemaRef(
  node: unknown,
  root: SchemaObject,
  seenRefs: Set<string> = new Set(),
): unknown {
  if (!isSchemaObject(node) || typeof node.$ref !== 'string') return node;
  const ref = node.$ref;
  if (!ref.startsWith('#/$defs/') || seenRefs.has(ref)) return node;
  const defs = root.$defs;
  if (!isSchemaObject(defs)) return node;
  const segments = ref
    .slice('#/$defs/'.length)
    .split('/')
    .map((segment) => segment.replace(/~1/gu, '/').replace(/~0/gu, '~'));
  let current: unknown = defs;
  for (const segment of segments) {
    if (!isSchemaObject(current) || !Object.hasOwn(current, segment)) return node;
    current = current[segment];
  }
  seenRefs.add(ref);
  return resolveSchemaRef(current, root, seenRefs);
}

function isUnconstrainedSchema(node: SchemaObject): boolean {
  const constraintKeys = [
    'type', 'const', 'enum', 'properties', 'required', 'additionalProperties',
    'patternProperties', 'items', 'prefixItems', 'anyOf', 'oneOf', 'allOf',
    'not', '$ref', 'if', 'then', 'else', 'minLength', 'maxLength', 'pattern',
    'format', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
    'multipleOf', 'minItems', 'maxItems', 'uniqueItems', 'minProperties',
    'maxProperties',
  ];
  return constraintKeys.every((key) => node[key] === undefined);
}

function isNullableSchema(
  rawNode: unknown,
  root: SchemaObject,
  seen: Set<unknown> = new Set(),
): boolean {
  const node = resolveSchemaRef(rawNode, root);
  if (!isSchemaObject(node)) return node === true;
  if (seen.has(node)) return false;
  seen.add(node);
  if (isUnconstrainedSchema(node)) return true;
  if (node.type === 'null') return true;
  if (Array.isArray(node.type) && node.type.includes('null')) return true;
  if (node.const === null) return true;
  if (Array.isArray(node.enum) && node.enum.includes(null)) return true;
  if (Array.isArray(node.anyOf) && node.anyOf.some((branch) => isNullableSchema(branch, root, seen))) {
    return true;
  }
  if (Array.isArray(node.oneOf) && node.oneOf.some((branch) => isNullableSchema(branch, root, seen))) {
    return true;
  }
  return false;
}

function isCompatibleSchemaEvolution(
  fromRoot: unknown,
  toRoot: unknown,
  direction: 'input' | 'output',
): boolean {
  if (!isSchemaObject(fromRoot) || !isSchemaObject(toRoot)) {
    return sameCatalogValue(fromRoot, toRoot);
  }
  const visited = new Set<string>();
  const objectIds = new WeakMap<object, number>();
  let nextId = 1;
  const idOf = (value: object): number => {
    const existing = objectIds.get(value);
    if (existing !== undefined) return existing;
    const assigned = nextId++;
    objectIds.set(value, assigned);
    return assigned;
  };

  const compare = (rawFrom: unknown, rawTo: unknown): boolean => {
    const from = resolveSchemaRef(rawFrom, fromRoot);
    const to = resolveSchemaRef(rawTo, toRoot);
    if (!isSchemaObject(from) || !isSchemaObject(to)) {
      return sameCatalogValue(from, to);
    }
    const pairKey = `${idOf(from)}:${idOf(to)}`;
    if (visited.has(pairKey)) return true;
    visited.add(pairKey);

    // Input widening: allowing null in addition to the prior schema is backward-compatible.
    if (direction === 'input' && !Array.isArray(from.anyOf) && Array.isArray(to.anyOf)) {
      const nonNullBranches = to.anyOf.filter((branch) => !isPureNullSchema(branch, toRoot));
      const hasNullBranch = to.anyOf.some((branch) => isPureNullSchema(branch, toRoot));
      if (hasNullBranch && nonNullBranches.length === 1 && compare(from, nonNullBranches[0])) {
        return true;
      }
    }
    if (direction === 'input' && !Array.isArray(from.oneOf) && Array.isArray(to.oneOf)) {
      const nonNullBranches = to.oneOf.filter((branch) => !isPureNullSchema(branch, toRoot));
      const hasNullBranch = to.oneOf.some((branch) => isPureNullSchema(branch, toRoot));
      if (hasNullBranch && nonNullBranches.length === 1 && compare(from, nonNullBranches[0])) {
        return true;
      }
    }

    const ignoredKeys = new Set(['$defs', 'description', 'title']);
    const structuralKeys = new Set([
      ...Object.keys(from).filter((key) => !ignoredKeys.has(key) && from[key] !== undefined),
      ...Object.keys(to).filter((key) => !ignoredKeys.has(key) && to[key] !== undefined),
    ]);

    const handledKeys = new Set(['properties', 'required', 'items', 'prefixItems', 'anyOf', 'oneOf', 'allOf', 'type']);
    for (const key of structuralKeys) {
      if (handledKeys.has(key)) continue;
      if (!sameCatalogValue(from[key], to[key])) return false;
    }

    if (from.type !== undefined || to.type !== undefined) {
      if (!sameCatalogValue(from.type, to.type)) {
        if (direction === 'input') {
          const fromTypes = Array.isArray(from.type) ? from.type : (typeof from.type === 'string' ? [from.type] : undefined);
          const toTypes = Array.isArray(to.type) ? to.type : (typeof to.type === 'string' ? [to.type] : undefined);
          if (!fromTypes || !toTypes || !fromTypes.every((typeName) => toTypes.includes(typeName))) {
            return false;
          }
          if (toTypes.some((typeName) => !fromTypes.includes(typeName) && typeName !== 'null')) {
            return false;
          }
        } else {
          return false;
        }
      }
    }

    if (from.properties !== undefined || to.properties !== undefined || from.required !== undefined || to.required !== undefined) {
      if ((from.properties !== undefined && !isSchemaObject(from.properties))
        || (to.properties !== undefined && !isSchemaObject(to.properties))) {
        return false;
      }
      const fromProps: SchemaObject = isSchemaObject(from.properties) ? from.properties : {};
      const toProps: SchemaObject = isSchemaObject(to.properties) ? to.properties : {};
      const fromReq = new Set(Array.isArray(from.required) ? from.required.filter((item): item is string => typeof item === 'string') : []);
      const toReq = new Set(Array.isArray(to.required) ? to.required.filter((item): item is string => typeof item === 'string') : []);

      // Every previously declared property must remain present with a compatible schema.
      for (const [propName, fromPropSchema] of Object.entries(fromProps)) {
        if (!Object.hasOwn(toProps, propName)) return false;
        if (!compare(fromPropSchema, toProps[propName])) return false;
        if (direction === 'input') {
          // Existing optional input field cannot become required.
          if (!fromReq.has(propName) && toReq.has(propName)) return false;
        } else {
          // Existing output field must preserve its required guarantee.
          if (fromReq.has(propName) && !toReq.has(propName)) return false;
          if (!fromReq.has(propName) && toReq.has(propName) && !isNullableSchema(toProps[propName], toRoot)) {
            return false;
          }
        }
      }

      // Every newly added property must be optional (for inputs) or optional/nullable (for outputs).
      for (const [propName, toPropSchema] of Object.entries(toProps)) {
        if (Object.hasOwn(fromProps, propName)) continue;
        if (direction === 'input') {
          if (toReq.has(propName)) return false;
        } else {
          if (toReq.has(propName) && !isNullableSchema(toPropSchema, toRoot)) return false;
        }
      }

      // Reject any newly required key that does not even appear in toProps.
      for (const reqName of toReq) {
        if (!Object.hasOwn(toProps, reqName) && !fromReq.has(reqName)) return false;
      }
    }

    if (from.items !== undefined || to.items !== undefined) {
      if (from.items === undefined || to.items === undefined) return false;
      if (!compare(from.items, to.items)) return false;
    }

    if (from.prefixItems !== undefined || to.prefixItems !== undefined) {
      if (!Array.isArray(from.prefixItems) || !Array.isArray(to.prefixItems)
        || from.prefixItems.length !== to.prefixItems.length) {
        return false;
      }
      for (let index = 0; index < from.prefixItems.length; index += 1) {
        if (!compare(from.prefixItems[index], to.prefixItems[index])) return false;
      }
    }

    for (const combinator of ['anyOf', 'oneOf'] as const) {
      if (from[combinator] !== undefined || to[combinator] !== undefined) {
        const fromBranches = from[combinator];
        const toBranches = to[combinator];
        if (!Array.isArray(fromBranches) || !Array.isArray(toBranches)) return false;
        if (direction === 'output' && fromBranches.length !== toBranches.length) return false;
        if (direction === 'input' && toBranches.length < fromBranches.length) return false;
        const usedToIndices = new Set<number>();
        for (const fromBranch of fromBranches) {
          let matched = false;
          for (let index = 0; index < toBranches.length; index += 1) {
            if (usedToIndices.has(index)) continue;
            if (compare(fromBranch, toBranches[index])) {
              usedToIndices.add(index);
              matched = true;
              break;
            }
          }
          if (!matched) return false;
        }
      }
    }

    if (from.allOf !== undefined || to.allOf !== undefined) {
      if (!Array.isArray(from.allOf) || !Array.isArray(to.allOf) || from.allOf.length !== to.allOf.length) {
        return false;
      }
      for (let index = 0; index < from.allOf.length; index += 1) {
        if (!compare(from.allOf[index], to.allOf[index])) return false;
      }
    }

    return true;
  };

  return compare(fromRoot, toRoot);
}

function isPureNullSchema(rawNode: unknown, root: SchemaObject): boolean {
  const node = resolveSchemaRef(rawNode, root);
  if (!isSchemaObject(node)) return false;
  return node.type === 'null' || node.const === null;
}

async function requiredCatalog(
  repository: ApplicationOperationCatalogRepository,
  application: string,
  revision: ApplicationCatalogRevisionId,
): Promise<ApplicationOperationCatalog> {
  const catalog = await repository.get(application, revision);
  if (!catalog) throw new ApplicationCatalogError('CATALOG_NOT_FOUND', `Operation catalog ${application}/${revision} does not exist.`);
  return catalog;
}

function catalogKey(application: string, revision: ApplicationCatalogRevisionId): string {
  return `${application}\u0000${revision}`;
}

function referenceKindField(
  kind: 'grant' | 'envelope' | 'workflow' | 'session',
): 'grantIds' | 'envelopeIds' | 'workflowIds' | 'sessionIds' {
  switch (kind) {
    case 'grant': return 'grantIds';
    case 'envelope': return 'envelopeIds';
    case 'workflow': return 'workflowIds';
    case 'session': return 'sessionIds';
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
