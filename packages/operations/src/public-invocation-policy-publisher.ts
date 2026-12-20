import { preparePublicInvocationCapacity } from './public-invocation-capacity-postgres.js';
import { assertPublicInvocationNativePermissionsCurrent } from './public-invocation-native-child.js';
import { types } from 'node:util';
import { createOwnerAsyncLocalStorage } from './owner-async-local-storage.js';
import { canonicalJsonV1String, type ApplicationOperationCatalog } from '@archimancy/core';
import { applicationPublicInvocationOriginalKeyV2 } from '@archimancy/core/admission';
import { PostgresApplicationAuthorityRepository, PostgresApplicationOperationCatalogRepository,
  type ApplicationAuthorityPostgresSql, type ApplicationAuthorityPostgresTransaction } from './postgres.js';
import { bumpRevision } from './postgres-authority-revision.js';
import { assertPublicInvocationPolicyCatalog, decodePublicInvocationPolicyRecord,
  publicInvocationPolicyDigest, type PublicInvocationPolicyRecord } from './public-invocation-policy-record.js';
import { decodePublicInvocationPolicySet, decodePublicInvocationPreviousDigests,
  publicInvocationPolicySetLimits } from './public-invocation-policy-set.js';
import type { PostgresPublicInvocationRepository } from './public-invocation-postgres.js';

type DeploymentBinding = ConstructorParameters<typeof PostgresPublicInvocationRepository>[1];
type SetDeploymentBinding = Omit<DeploymentBinding, 'policyDigest'> & { readonly policySetDigest: string };
interface PublicationResult {
  readonly changed: boolean;
  readonly catalogRevision: string;
  readonly authorityRevision: string;
}
const policyKind = 'public-invocation-policy-v2';
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_UNAVAILABLE'); };
const activePolicyPublications = createOwnerAsyncLocalStorage<boolean>();

/** Canonical private deployment writer, reused by the owning authority
 * repository. Compiler policy DATA does not select a public route or native permission.
 * Complete set/digest DATA cannot replace those obligations. Both single and
 * set publication use the same canonical store/locks/outer transaction and
 * validate resulting application-budget coherence before AND after writes. */
export class PostgresPublicInvocationPolicyPublisher {
  readonly #binding: DeploymentBinding | SetDeploymentBinding;
  readonly #begin: ApplicationAuthorityPostgresSql['begin'];
  readonly #catalogs: PostgresApplicationOperationCatalogRepository;
  readonly #authority: PostgresApplicationAuthorityRepository;

  constructor(sql: ApplicationAuthorityPostgresSql, binding: DeploymentBinding | SetDeploymentBinding) {
    // Capture own DATA descriptors once; never follow a caller's accessor,
    // proxy or mutable binding again after the first driver await.
    if (!binding || typeof binding !== 'object' || types.isProxy(binding)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(binding))) unavailable();
    const keys = Reflect.ownKeys(binding), descriptors = Object.getOwnPropertyDescriptors(binding);
    if (keys.length !== 4 || keys.some(key => typeof key !== 'string'
      || !['application', 'catalogRevision', 'catalogDigest', 'policyDigest', 'policySetDigest'].includes(key)
      || !Object.hasOwn(descriptors[key] ?? {}, 'value'))) unavailable();
    const value = Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]));
    const { application, catalogRevision, catalogDigest } = value;
    if (typeof application !== 'string') unavailable();
    applicationPublicInvocationOriginalKeyV2(application, 'archimancy://http/validation/operations/validation', 'validation');
    if (typeof catalogRevision !== 'string' || !catalogRevision.length || catalogRevision.length > 256
      || catalogRevision.trim() !== catalogRevision || /[\p{Cc}\p{Cs}]/u.test(catalogRevision)) unavailable();
    const common = { application, catalogRevision, catalogDigest: publicInvocationPolicyDigest(catalogDigest) };
    if (Object.hasOwn(value, 'policyDigest') === Object.hasOwn(value, 'policySetDigest')) unavailable();
    this.#binding = Object.hasOwn(value, 'policyDigest')
      ? Object.freeze({ ...common, policyDigest: publicInvocationPolicyDigest(value.policyDigest) })
      : Object.freeze({ ...common, policySetDigest: publicInvocationPolicyDigest(value.policySetDigest) });
    this.#begin = sql.begin.bind(sql);
    this.#catalogs = new PostgresApplicationOperationCatalogRepository(sql);
    this.#authority = new PostgresApplicationAuthorityRepository(sql, application);
  }

  async publish(encodedPolicy: string, expectedPreviousDigest?: string): Promise<PublicationResult & { readonly policyDigest: string }> {
    if (activePolicyPublications.get(this) || !('policyDigest' in this.#binding)) return unavailable();
    const policy = decodePublicInvocationPolicyRecord(encodedPolicy, this.#binding.policyDigest);
    const previous = expectedPreviousDigest === undefined ? new Map<string, string>()
      : new Map([[policy.operationId, publicInvocationPolicyDigest(expectedPreviousDigest)]]);
    const result = await this.#publish([policy], previous);
    return Object.freeze({ ...result, policyDigest: policy.policyDigest });
  }

  async publishSet(encodedSet: string, encodedPreviousDigests?: string): Promise<PublicationResult & { readonly policySetDigest: string }> {
    if (activePolicyPublications.get(this) || !('policySetDigest' in this.#binding)) return unavailable();
    const set = decodePublicInvocationPolicySet(encodedSet);
    if (set.policySetDigest !== this.#binding.policySetDigest) return unavailable();
    const previous = decodePublicInvocationPreviousDigests(encodedPreviousDigests, set.policies);
    const result = await this.#publish(set.policies, previous);
    return Object.freeze({ ...result, policySetDigest: set.policySetDigest });
  }

  async #publish(policies: readonly PublicInvocationPolicyRecord[], previous: ReadonlyMap<string, string>): Promise<PublicationResult> {
    if (policies.some(policy => policy.application !== this.#binding.application
      || policy.catalogRevision !== this.#binding.catalogRevision || policy.catalogDigest !== this.#binding.catalogDigest)) return unavailable();
    return activePolicyPublications.run(this, true, () => this.#begin(transaction => {
      const owningSql = Object.freeze({ unsafe: transaction.unsafe.bind(transaction) });
      return this.#catalogs.withinTransaction(this.#binding.application, owningSql,
      () => this.#authority.withinExclusiveTransaction(owningSql, async () => {
        let catalog: import('@archimancy/core').ApplicationOperationCatalog | undefined;
        if (typeof this.#catalogs.activeHeaders === 'function') {
          const headers = await this.#catalogs.activeHeaders(this.#binding.application);
          if (headers.length !== 1 || !headers[0]) return unavailable();
          catalog = await this.#catalogs.get(this.#binding.application, headers[0].revision);
          if (catalog?.state !== 'active') return unavailable();
        } else {
          const active = (await this.#catalogs.list(this.#binding.application)).filter(entry => entry.state === 'active');
          if (active.length !== 1) return unavailable();
          catalog = active[0];
        }
        if (!catalog) return unavailable();
        for (const policy of policies) assertPublicInvocationPolicyCatalog(policy, catalog);
        const existing = await this.#stored(owningSql), prospective = new Map(existing);
        for (const policy of policies) prospective.set(policy.operationId, policy);
        await this.#coherent(prospective, catalog, owningSql);
        // Existing lock owner initializes only genuinely fresh namespaces;
        // missing retained state needs explicit migration, never zero-reset.
        await preparePublicInvocationCapacity(owningSql, this.#binding.application,
          policies.map(policy => policy.operationId), [...existing.keys()]);
        let changed = false;
        for (const policy of policies) {
          const memberChanged = await this.#write(owningSql, policy, previous.get(policy.operationId));
          changed = memberChanged || changed;
        }
        const stored = await this.#stored(owningSql);
        // Exact whole-kind equality also preserves untargeted/historical rows.
        // Matching this previously checked prospective map proves actual budget
        // coherence without treating intended replacements as observed state.
        if (stored.size !== prospective.size) return unavailable();
        for (const policy of prospective.values())
          if (stored.get(policy.operationId)?.policyDigest !== policy.policyDigest) return unavailable();
        if (changed) await bumpRevision(owningSql, this.#binding.application);
        return Object.freeze({ changed, catalogRevision: this.#binding.catalogRevision,
          authorityRevision: await this.#revision(owningSql) });
      }));
    }));
  }

  async #stored(sql: ApplicationAuthorityPostgresTransaction): Promise<Map<string, PublicInvocationPolicyRecord>> {
    const rows = await sql.unsafe(
      'SELECT id, document::text AS document FROM archimancy_authority_records WHERE application = $1 AND kind = $2 ORDER BY id LIMIT 257',
      [this.#binding.application, policyKind],
    );
    if (rows.length > publicInvocationPolicySetLimits.maximumPolicies) return unavailable();
    const policies = new Map<string, PublicInvocationPolicyRecord>();
    for (const row of rows) {
      if (typeof row.document !== 'string') return unavailable();
      const policy = decodePublicInvocationPolicyRecord(row.document);
      if (policy.application !== this.#binding.application || row.id !== policy.operationId || policies.has(policy.operationId)) return unavailable();
      policies.set(policy.operationId, policy);
    }
    return policies;
  }

  async #coherent(policies: ReadonlyMap<string, PublicInvocationPolicyRecord>, catalog: ApplicationOperationCatalog,
    sql: ApplicationAuthorityPostgresTransaction): Promise<void> {
    if (policies.size > publicInvocationPolicySetLimits.maximumPolicies) return unavailable();
    let applicationBudget: string | undefined;
    for (const policy of policies.values()) {
      // Historical/disabled rows are retained, not revived, evicted or used to
      // enlarge the active catalog's application-wide admission budget.
      if (!policy.enabled || policy.catalogRevision !== catalog.revision || policy.catalogDigest !== catalog.digest) continue;
      assertPublicInvocationPolicyCatalog(policy, catalog);
      await assertPublicInvocationNativePermissionsCurrent(sql, this.#binding.application, catalog, policy.nativeChildren);
      const budget = canonicalJsonV1String(policy.budgets.application);
      if (applicationBudget !== undefined && budget !== applicationBudget) return unavailable();
      applicationBudget = budget;
    }
  }

  async #write(sql: ApplicationAuthorityPostgresTransaction, policy: PublicInvocationPolicyRecord, previous?: string): Promise<boolean> {
    const rows = await sql.unsafe(
      'SELECT document::text AS document FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND id = $3',
      [policy.application, policyKind, policy.operationId],
    );
    if (rows.length > 1) return unavailable();
    const oldEncoded = rows[0]?.document;
    if (rows.length === 1 && typeof oldEncoded !== 'string') return unavailable();
    const encoded = canonicalJsonV1String(policy);
    if (typeof oldEncoded === 'string') {
      const old = decodePublicInvocationPolicyRecord(oldEncoded);
      if (old.application !== policy.application || old.operationId !== policy.operationId) return unavailable();
      if (old.policyDigest === policy.policyDigest) return false;
      if (previous === undefined || old.policyDigest !== previous) return unavailable();
      const updated = await sql.unsafe(
        `UPDATE archimancy_authority_records SET document = $4::text::jsonb, updated_at = now()
         WHERE application = $1 AND kind = $2 AND id = $3 AND document = $5::text::jsonb RETURNING id`,
        [policy.application, policyKind, policy.operationId, encoded, oldEncoded],
      );
      if (updated.length !== 1 || updated[0]?.id !== policy.operationId) return unavailable();
    } else {
      if (previous !== undefined) return unavailable();
      const inserted = await sql.unsafe(
        `INSERT INTO archimancy_authority_records (application, kind, id, document, updated_at)
         VALUES ($1, $2, $3, $4::text::jsonb, now())
         ON CONFLICT (application, kind, id) DO NOTHING RETURNING id`,
        [policy.application, policyKind, policy.operationId, encoded],
      );
      if (inserted.length !== 1 || inserted[0]?.id !== policy.operationId) return unavailable();
    }
    return true;
  }

  async #revision(sql: ApplicationAuthorityPostgresTransaction): Promise<string> {
    const rows = await sql.unsafe('SELECT revision::text AS revision FROM archimancy_authority_revisions WHERE application = $1', [this.#binding.application]);
    const revision = rows[0]?.revision;
    if (rows.length !== 1 || typeof revision !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/u.test(revision)
      || BigInt(revision) > 9_223_372_036_854_775_807n) return unavailable();
    return revision;
  }
}
