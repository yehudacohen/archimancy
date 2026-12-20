/**
 * Admitted metadata definitions: the engine products use to keep kinds,
 * categories, mappings and similar meaning as data instead of code.
 *
 * A definition is a JSON document of one product-declared definition kind,
 * identified by a definition id and an exact version id. It goes through:
 *
 * 1. proposal: a bounded JSON-only envelope with its canonical text and digest
 *    (a document is data the product's code interprets; it never carries code);
 * 2. validation: the kind's structural check and its exact, typed references;
 * 3. admission: a generation fence, the predecessor, every reference resolved
 *    to an admitted exact version of the expected kind with intact bytes, then
 *    the kind's own cross-checks;
 * 4. dependency order: a set of proposals is admitted references first.
 *
 * Products supply their definition kinds and persist proposals, validations
 * and admissions in their own models; `AdmittedDefinitionSet` holds an
 * admitted set in memory (seeded metadata, tests, read caches).
 */
import { createHash } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core/canonical-json';

/** An exact definition version. */
export interface DefinitionRef {
  readonly definitionId: string;
  readonly versionId: string;
}

/** A reference a document makes: the exact version, the kind it must have, and where it sits (a JSON pointer). */
export interface DefinitionReference extends DefinitionRef {
  readonly kind: string;
  readonly path: string;
}

export interface DefinitionProblem {
  readonly path: string;
  readonly code: string;
}

/** What admission passes to a kind's cross-checks: dependencies resolve only to the exact admitted versions. */
export interface DefinitionAdmissionContext<TDocument> {
  readonly document: TDocument;
  readonly current: TDocument | undefined;
  dependency<TDependency = unknown>(ref: DefinitionRef, kind: string): TDependency | undefined;
}

export interface DefinitionKind<TDocument = unknown> {
  /** The product's name for this kind of definition, such as `dimension`. */
  readonly kind: string;
  /** Structural problems of one document; none means the document has this kind's shape. Pure. */
  readonly validate: (document: unknown) => readonly DefinitionProblem[];
  /** The exact references a structurally valid document makes. */
  readonly references?: (document: TDocument) => readonly DefinitionReference[];
  /** Cross-checks against the admitted dependencies and the current version; a rejection code, or undefined. */
  readonly admit?: (context: DefinitionAdmissionContext<TDocument>) => string | undefined;
}

export interface DefinitionKindRegistry {
  /** Part of every validation; a validation from another registry version is stale. */
  readonly version: string;
  readonly kinds: readonly string[];
  kind(name: string): DefinitionKind | undefined;
}

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const kindPattern = /^[a-z][a-z0-9-]{0,63}$/u;

// biome-ignore lint/suspicious/noExplicitAny: a registry holds kinds of different document types.
export function defineDefinitionKinds(input: { readonly version: string; readonly kinds: readonly DefinitionKind<any>[] }): DefinitionKindRegistry {
  if (!identifierPattern.test(input.version)) throw new TypeError('A definition kind registry needs a version identifier.');
  const byName = new Map<string, DefinitionKind>();
  for (const kind of input.kinds) {
    if (!kindPattern.test(kind.kind)) throw new TypeError(`Definition kind ${kind.kind} must be a lowercase identifier.`);
    if (byName.has(kind.kind)) throw new TypeError(`Definition kind ${kind.kind} is declared twice.`);
    byName.set(kind.kind, kind);
  }
  return Object.freeze({ version: input.version, kinds: Object.freeze([...byName.keys()].sort()), kind: (name: string) => byName.get(name) });
}

export interface DefinitionProposal extends DefinitionRef {
  readonly kind: string;
  /** The canonical copy of the proposed document. */
  readonly document: unknown;
  readonly canonicalDocument: string;
  readonly documentSha256: string;
  /** The version this one succeeds, or null for a definition's first version. */
  readonly predecessorVersionId: string | null;
}

export class DefinitionProposalError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DefinitionProposalError';
  }
}

const maximumDepth = 16;
const maximumNodes = 16_384;
const maximumBytes = 128_000;
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Bounds and checks the document before canonicalization: plain JSON objects and arrays only, no prototype keys. */
function checkDocumentShape(document: unknown): void {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new DefinitionProposalError('document-not-object', 'A definition document must be a JSON object.');
  }
  const pending: { value: unknown; depth: number }[] = [{ value: document, depth: 0 }];
  let visited = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    visited += 1;
    if (visited > maximumNodes || current.depth > maximumDepth) {
      throw new DefinitionProposalError('document-too-large', 'A definition document exceeds its node or depth budget.');
    }
    const { value } = current;
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      throw new DefinitionProposalError('document-not-json', 'A definition document holds JSON data only.');
    }
    if (value && typeof value === 'object') {
      const prototype = Object.getPrototypeOf(value);
      if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
        throw new DefinitionProposalError('document-not-json', 'A definition document holds plain JSON objects only.');
      }
      for (const key of Object.keys(value)) {
        if (forbiddenKeys.has(key)) throw new DefinitionProposalError('document-key-forbidden', 'A definition document cannot use a prototype key.');
        pending.push({ value: Reflect.get(value, key), depth: current.depth + 1 });
      }
    }
  }
}

/** Envelope checks and the canonical form. This never validates or admits the document's meaning. */
export function proposeDefinition(input: {
  readonly definitionId: string;
  readonly versionId: string;
  readonly kind: string;
  readonly document: unknown;
  readonly predecessorVersionId?: string | null;
}): DefinitionProposal {
  if (!identifierPattern.test(input.definitionId)) throw new DefinitionProposalError('definition-id-invalid', 'A definition id is 1-256 identifier characters.');
  if (!identifierPattern.test(input.versionId)) throw new DefinitionProposalError('version-id-invalid', 'A version id is 1-256 identifier characters.');
  if (!kindPattern.test(input.kind)) throw new DefinitionProposalError('kind-invalid', 'A definition kind is a lowercase identifier.');
  const predecessor = input.predecessorVersionId ?? null;
  if (predecessor !== null && (!identifierPattern.test(predecessor) || predecessor === input.versionId)) {
    throw new DefinitionProposalError('predecessor-invalid', 'A predecessor is another version id.');
  }
  checkDocumentShape(input.document);
  let canonicalDocument: string;
  try {
    canonicalDocument = canonicalJsonV1String(input.document);
  } catch {
    throw new DefinitionProposalError('document-not-json', 'A definition document holds canonical JSON data only.');
  }
  if (new TextEncoder().encode(canonicalDocument).byteLength > maximumBytes) {
    throw new DefinitionProposalError('document-too-large', `A definition document exceeds ${maximumBytes} canonical bytes.`);
  }
  return Object.freeze({
    definitionId: input.definitionId,
    versionId: input.versionId,
    kind: input.kind,
    document: JSON.parse(canonicalDocument),
    canonicalDocument,
    documentSha256: sha256(canonicalDocument),
    predecessorVersionId: predecessor,
  });
}

export interface DefinitionValidation {
  readonly status: 'valid' | 'invalid';
  readonly definitionId: string;
  readonly versionId: string;
  readonly documentSha256: string;
  readonly registryVersion: string;
  readonly problems: readonly DefinitionProblem[];
  readonly references: readonly DefinitionReference[];
}

const refKey = (ref: DefinitionRef) => `${ref.definitionId}@${ref.versionId}`;

/** The kind's structural check plus its exact, typed references. Pure and deterministic. */
export function validateDefinition(registry: DefinitionKindRegistry, proposal: DefinitionProposal): DefinitionValidation {
  const base = { definitionId: proposal.definitionId, versionId: proposal.versionId, documentSha256: proposal.documentSha256, registryVersion: registry.version };
  const kind = registry.kind(proposal.kind);
  if (!kind) return { ...base, status: 'invalid', problems: [{ path: '/kind', code: 'kind-unknown' }], references: [] };
  const problems = [...kind.validate(proposal.document)];
  if (problems.length > 0) return { ...base, status: 'invalid', problems, references: [] };
  const references = [...(kind.references?.(proposal.document) ?? [])];
  const seen = new Map<string, string>();
  for (const reference of references) {
    if (!identifierPattern.test(reference.definitionId) || !identifierPattern.test(reference.versionId)) problems.push({ path: reference.path, code: 'reference-invalid' });
    else if (!registry.kind(reference.kind)) problems.push({ path: reference.path, code: 'reference-kind-unknown' });
    else if (reference.definitionId === proposal.definitionId) problems.push({ path: reference.path, code: 'reference-self' });
    const key = refKey(reference);
    if (seen.has(key) && seen.get(key) !== reference.kind) problems.push({ path: reference.path, code: 'reference-kind-conflict' });
    seen.set(key, reference.kind);
  }
  const unique = [...new Map(references.map(reference => [`${refKey(reference)}#${reference.kind}`, reference])).values()]
    .sort((left, right) => (refKey(left) < refKey(right) ? -1 : refKey(left) > refKey(right) ? 1 : 0));
  return problems.length > 0 ? { ...base, status: 'invalid', problems, references: [] } : { ...base, status: 'valid', problems: [], references: unique };
}

export interface AdmittedDefinition extends DefinitionRef {
  readonly kind: string;
  readonly canonicalDocument: string;
  readonly documentSha256: string;
  /** Admissions of this definition so far; the current version's generation. */
  readonly generation: number;
  readonly dependencies: readonly (DefinitionRef & { readonly kind: string; readonly documentSha256: string })[];
}

export type DefinitionAdmissionDecision =
  | { readonly status: 'admitted'; readonly admitted: AdmittedDefinition }
  | { readonly status: 'rejected'; readonly code: string };

/**
 * Decides one admission. `current` is the definition's current admitted
 * version (or null); `dependencies` are admitted definitions the caller found
 * for the validation's references (extra entries are ignored).
 */
export function decideDefinitionAdmission(registry: DefinitionKindRegistry, input: {
  readonly proposal: DefinitionProposal;
  readonly validation: DefinitionValidation;
  readonly current: AdmittedDefinition | null;
  readonly dependencies: readonly AdmittedDefinition[];
  readonly expectedGeneration: number;
  readonly action: 'advance' | 'reject';
}): DefinitionAdmissionDecision {
  const { proposal, validation, current } = input;
  const reject = (code: string): DefinitionAdmissionDecision => ({ status: 'rejected', code });
  if (!Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 0) return reject('generation-invalid');
  if ((current?.generation ?? 0) !== input.expectedGeneration) return reject('stale-generation');
  if (validation.definitionId !== proposal.definitionId || validation.versionId !== proposal.versionId) return reject('validation-proposal-mismatch');
  if (input.action === 'reject') return reject('operator-rejected');
  if (current && (current.definitionId !== proposal.definitionId || current.kind !== proposal.kind)) return reject('definition-identity-mismatch');
  if (current?.versionId === proposal.versionId) return reject('already-current');
  if (proposal.predecessorVersionId !== (current?.versionId ?? null)) return reject('stale-predecessor');
  if (proposal.documentSha256 !== sha256(canonicalJsonV1String(proposal.document)) || proposal.canonicalDocument !== canonicalJsonV1String(proposal.document)) {
    return reject('proposal-integrity-conflict');
  }
  // Re-validate under this registry: a validation from another registry or another document is stale.
  const checked = validateDefinition(registry, proposal);
  if (checked.status !== 'valid') return reject('invalid-structure');
  if (validation.registryVersion !== registry.version || validation.documentSha256 !== proposal.documentSha256
    || canonicalJsonV1String(checked) !== canonicalJsonV1String(validation)) return reject('stale-validation');
  const resolved = new Map<string, AdmittedDefinition>();
  for (const reference of checked.references) {
    const admitted = input.dependencies.find(item => item.definitionId === reference.definitionId && item.versionId === reference.versionId);
    if (!admitted || admitted.kind !== reference.kind || !Number.isSafeInteger(admitted.generation) || admitted.generation < 1) return reject('dependency-not-admitted');
    if (sha256(admitted.canonicalDocument) !== admitted.documentSha256) return reject('dependency-integrity-conflict');
    resolved.set(`${refKey(reference)}#${reference.kind}`, admitted);
  }
  const code = registry.kind(proposal.kind)?.admit?.({
    document: proposal.document,
    current: current ? JSON.parse(current.canonicalDocument) : undefined,
    dependency: <TDependency>(ref: DefinitionRef, dependencyKind: string) => {
      const found = resolved.get(`${refKey(ref)}#${dependencyKind}`);
      // typecast: the caller names the document type of the kind it resolved; admission validated its structure.
      return found ? JSON.parse(found.canonicalDocument) as TDependency : undefined;
    },
  });
  if (code !== undefined) return reject(code);
  return {
    status: 'admitted',
    admitted: Object.freeze({
      definitionId: proposal.definitionId,
      versionId: proposal.versionId,
      kind: proposal.kind,
      canonicalDocument: proposal.canonicalDocument,
      documentSha256: proposal.documentSha256,
      generation: input.expectedGeneration + 1,
      dependencies: Object.freeze([...resolved.values()].map(({ definitionId, versionId, kind: dependencyKind, documentSha256 }) =>
        Object.freeze({ definitionId, versionId, kind: dependencyKind, documentSha256 }))),
    }),
  };
}

export class DefinitionOrderError extends Error {
  constructor(readonly code: 'dependency-cycle' | 'duplicate-proposal', readonly definitions: readonly string[]) {
    super(`${code}: ${definitions.join(', ')}`);
    this.name = 'DefinitionOrderError';
  }
}

/**
 * Orders proposals so every reference to another proposal in the set comes
 * first, and versions of one definition follow their predecessors. Ties keep
 * a stable order by definition id and version id. References outside the set
 * must already be admitted; admission checks that.
 */
export function definitionAdmissionOrder(registry: DefinitionKindRegistry, proposals: readonly DefinitionProposal[]): readonly DefinitionProposal[] {
  const byKey = new Map<string, DefinitionProposal>();
  for (const proposal of proposals) {
    const key = refKey(proposal);
    if (byKey.has(key)) throw new DefinitionOrderError('duplicate-proposal', [key]);
    byKey.set(key, proposal);
  }
  const edges = new Map<string, Set<string>>();
  for (const [key, proposal] of byKey) {
    const before = new Set<string>();
    const validation = validateDefinition(registry, proposal);
    for (const reference of validation.references) if (byKey.has(refKey(reference))) before.add(refKey(reference));
    if (proposal.predecessorVersionId) {
      const predecessor = refKey({ definitionId: proposal.definitionId, versionId: proposal.predecessorVersionId });
      if (byKey.has(predecessor)) before.add(predecessor);
    }
    edges.set(key, before);
  }
  const ordered: DefinitionProposal[] = [];
  const done = new Set<string>();
  const remaining = [...byKey.keys()].sort();
  while (remaining.length > 0) {
    const index = remaining.findIndex(key => [...(edges.get(key) ?? [])].every(dependency => done.has(dependency)));
    if (index < 0) throw new DefinitionOrderError('dependency-cycle', remaining);
    const [key = ''] = remaining.splice(index, 1);
    done.add(key);
    const proposal = byKey.get(key);
    if (proposal) ordered.push(proposal);
  }
  return ordered;
}

/** An admitted set in memory: current versions by definition, and every admitted exact version. */
export class AdmittedDefinitionSet {
  readonly #registry: DefinitionKindRegistry;
  readonly #current = new Map<string, AdmittedDefinition>();
  readonly #versions = new Map<string, AdmittedDefinition>();

  constructor(registry: DefinitionKindRegistry) {
    this.#registry = registry;
  }

  get registry(): DefinitionKindRegistry {
    return this.#registry;
  }

  /** Validates and admits one proposal as the next version of its definition. */
  admit(proposal: DefinitionProposal): DefinitionAdmissionDecision {
    const validation = validateDefinition(this.#registry, proposal);
    if (validation.status !== 'valid') return { status: 'rejected', code: 'invalid-structure' };
    const current = this.#current.get(proposal.definitionId) ?? null;
    const dependencies = validation.references.flatMap(reference => {
      const found = this.#versions.get(refKey(reference));
      return found ? [found] : [];
    });
    const decision = decideDefinitionAdmission(this.#registry, {
      proposal, validation, current, dependencies, expectedGeneration: current?.generation ?? 0, action: 'advance',
    });
    if (decision.status === 'admitted') {
      this.#current.set(proposal.definitionId, decision.admitted);
      this.#versions.set(refKey(decision.admitted), decision.admitted);
    }
    return decision;
  }

  /** The current admitted version of one definition. */
  current(definitionId: string): AdmittedDefinition | undefined {
    return this.#current.get(definitionId);
  }

  /** The exact admitted version of the expected kind; anything else is undefined. */
  resolve(ref: DefinitionRef, kind: string): AdmittedDefinition | undefined {
    const found = this.#versions.get(refKey(ref));
    return found?.kind === kind ? found : undefined;
  }

  /** The parsed document of an exact admitted version of the expected kind. */
  document<TDocument>(ref: DefinitionRef, kind: string): TDocument | undefined {
    const found = this.resolve(ref, kind);
    // typecast: the caller names the document type of the kind it resolved; admission validated its structure.
    return found ? JSON.parse(found.canonicalDocument) as TDocument : undefined;
  }

  /** Current versions of one kind, by definition id. */
  list(kind: string): readonly AdmittedDefinition[] {
    return [...this.#current.values()].filter(item => item.kind === kind).sort((left, right) => (left.definitionId < right.definitionId ? -1 : 1));
  }
}

/**
 * Admits a whole set in dependency order on top of `base` (or an empty set).
 * Returns the set and every decision; `rejected` lists the proposals refused.
 */
export function admitDefinitionSet(registry: DefinitionKindRegistry, proposals: readonly DefinitionProposal[], base?: AdmittedDefinitionSet): {
  readonly set: AdmittedDefinitionSet;
  readonly rejected: readonly (DefinitionRef & { readonly code: string })[];
} {
  if (base && base.registry !== registry) throw new TypeError('The base set was admitted under another registry.');
  const set = base ?? new AdmittedDefinitionSet(registry);
  const rejected: (DefinitionRef & { readonly code: string })[] = [];
  for (const proposal of definitionAdmissionOrder(registry, proposals)) {
    const decision = set.admit(proposal);
    if (decision.status === 'rejected') rejected.push({ definitionId: proposal.definitionId, versionId: proposal.versionId, code: decision.code });
  }
  return { set, rejected };
}
