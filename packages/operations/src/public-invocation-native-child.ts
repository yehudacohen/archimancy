import { canonicalJsonV1String, type ApplicationOperationCatalog, type ApplicationOperationId,
  type ApplicationScopeExpression, type ApplicationScopeScalar, type ApplicationScopeValue,
  type ApplicationStaticPermissionDefinition } from '@archimancy/core';

/** Compiled/current policy DATA only. No principal, issuer, execution permit,
 * native clock, child dispatch or selected SQL authority is created here. */
export interface PublicInvocationNativeChildPolicy {
  readonly operationId: ApplicationOperationId;
  readonly operationVersion: string;
  readonly authorityManifestRevision: string;
  readonly permission: ApplicationStaticPermissionDefinition;
  readonly operationScope: ApplicationScopeExpression;
}
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_UNAVAILABLE'); };
const maximumChildren = 32;
function row(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return unavailable();
  const keys = Object.keys(value);
  if (required.some(key => !Object.hasOwn(value, key)) || keys.some(key => !required.includes(key) && !optional.includes(key))) return unavailable();
  return Object.fromEntries(Object.entries(value));
}
function text(value: unknown, maximum = 256): string {
  if (typeof value !== 'string' || !value.length || value.length > maximum || value.trim() !== value || /[\p{Cc}\p{Cs}]/u.test(value)) return unavailable();
  return value;
}
function operation(value: unknown): ApplicationOperationId {
  text(value, 1024);
  const valid = (value: unknown): value is ApplicationOperationId => typeof value === 'string'
    && value.length <= 1024 && /^archimancy:\/\/[^\s?#]+$/u.test(value);
  if (!valid(value)) return unavailable();
  return value;
}
function path(value: unknown): string {
  const result = text(value);
  if (result.split('.').some(part => !part || ['__proto__', 'prototype', 'constructor'].includes(part))) return unavailable();
  return result;
}
function scalar(value: unknown): ApplicationScopeScalar {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length <= 1024 && !/[\p{Cc}\p{Cs}]/u.test(value)) return value;
  return unavailable();
}
function scopeValue(value: unknown): ApplicationScopeValue {
  const object = row(value, ['kind'], ['value', 'source', 'path']);
  if (object.kind === 'literal') { const literal = row(value, ['kind', 'value']); return Object.freeze({ kind: 'literal', value: scalar(literal.value) }); }
  const reference = row(value, ['kind', 'source', 'path']);
  // This first policy subset has no principal, trusted context, event/resource
  // callback or relationship resolver. Unsupported authority dimensions refuse.
  if (reference.kind !== 'reference' || (reference.source !== 'input' && reference.source !== 'target')) return unavailable();
  return Object.freeze({ kind: 'reference', source: reference.source, path: path(reference.path) });
}
function scope(value: unknown, budget: { nodes: number }, depth = 0): ApplicationScopeExpression {
  if (++budget.nodes > 64 || depth > 8) return unavailable();
  const object = row(value, ['kind'], ['reason', 'model', 'identity', 'expressions', 'expression', 'field', 'operator', 'value', 'values']);
  if (object.kind === 'all') { row(value, ['kind']); return Object.freeze({ kind: 'all' }); }
  if (object.kind === 'none') { row(value, ['kind', 'reason']); return Object.freeze({ kind: 'none', reason: text(object.reason) }); }
  if (object.kind === 'target') {
    row(value, ['kind', 'model', 'identity']);
    if (!object.identity || typeof object.identity !== 'object' || Array.isArray(object.identity)
      || Object.getPrototypeOf(object.identity) !== Object.prototype) return unavailable();
    const entries = Object.entries(object.identity);
    if (entries.length < 1 || entries.length > 32) return unavailable();
    return Object.freeze({ kind: 'target', model: text(object.model), identity: Object.freeze(Object.fromEntries(entries.map(([key, value]) => [path(key), scalar(value)]))) });
  }
  if (object.kind === 'and' || object.kind === 'or') {
    row(value, ['kind', 'expressions']);
    if (!Array.isArray(object.expressions) || object.expressions.length < 1 || object.expressions.length > 16) return unavailable();
    return Object.freeze({ kind: object.kind, expressions: Object.freeze(object.expressions.map(value => scope(value, budget, depth + 1))) });
  }
  if (object.kind === 'not') { row(value, ['kind', 'expression']); return Object.freeze({ kind: 'not', expression: scope(object.expression, budget, depth + 1) }); }
  if (object.kind === 'compare') {
    row(value, ['kind', 'field', 'operator', 'value']);
    const operator = object.operator;
    if (operator !== 'eq' && operator !== 'ne' && operator !== 'lt' && operator !== 'lte' && operator !== 'gt' && operator !== 'gte') return unavailable();
    return Object.freeze({ kind: 'compare', field: path(object.field), operator, value: scopeValue(object.value) });
  }
  if (object.kind === 'in') {
    row(value, ['kind', 'field', 'values']);
    if (!Array.isArray(object.values) || object.values.length < 1 || object.values.length > 64) return unavailable();
    return Object.freeze({ kind: 'in', field: path(object.field), values: Object.freeze(object.values.map(scopeValue)) });
  }
  return unavailable();
}
function permission(value: unknown): ApplicationStaticPermissionDefinition {
  const object = row(value, ['id', 'name', 'operationIds', 'scope', 'grantable'], ['authorizationUse', 'transports', 'lifecycleOwner']);
  if (!Array.isArray(object.operationIds) || object.operationIds.length !== 1 || object.grantable !== false
    || (object.authorizationUse !== undefined && object.authorizationUse !== 'invoke')) return unavailable();
  const id = text(object.id);
  if (!id.startsWith('permission:') || id.length <= 'permission:'.length) return unavailable();
  const transports: 'http'[] = ['http'];
  if (Object.hasOwn(object, 'transports') && (!Array.isArray(object.transports)
    || object.transports.length !== 1 || object.transports[0] !== 'http')) return unavailable();
  const result: ApplicationStaticPermissionDefinition = { id, name: text(object.name), operationIds: Object.freeze([operation(object.operationIds[0])]),
    scope: scope(object.scope, { nodes: 0 }), grantable: false,
    ...(object.authorizationUse === 'invoke' ? { authorizationUse: 'invoke' } : {}),
    ...(Object.hasOwn(object, 'transports') ? { transports: Object.freeze(transports) } : {}),
    ...(Object.hasOwn(object, 'lifecycleOwner') ? { lifecycleOwner: text(object.lifecycleOwner) } : {}) };
  return Object.freeze(result);
}

/** Closed encoded DATA; omissions mean no children in the enclosing policy.
 * This is a deliberately bounded scope subset, not an authorization evaluator. */
export function decodePublicInvocationNativeChildren(encoded: string): readonly PublicInvocationNativeChildPolicy[] {
  if (typeof encoded !== 'string' || encoded.length > 8192 || new TextEncoder().encode(encoded).byteLength > 8192) return unavailable();
  let value: unknown; try { value = JSON.parse(encoded); } catch { return unavailable(); }
  if (!Array.isArray(value) || value.length < 1 || value.length > maximumChildren) return unavailable();
  const children = value.map(value => {
    const object = row(value, ['operationId', 'operationVersion', 'authorityManifestRevision', 'permission', 'operationScope']);
    const manifest = text(object.authorityManifestRevision);
    if (!/^sha256:[a-f0-9]{64}$/u.test(manifest)) return unavailable();
    const declaration = permission(object.permission), operationId = operation(object.operationId);
    if (declaration.operationIds[0] !== operationId) return unavailable();
    return Object.freeze({ operationId, operationVersion: text(object.operationVersion), authorityManifestRevision: manifest,
      permission: declaration, operationScope: scope(object.operationScope, { nodes: 0 }) });
  }).sort((left, right) => left.operationId < right.operationId ? -1 : left.operationId > right.operationId ? 1 : 0);
  if (new Set(children.map(value => value.operationId)).size !== children.length
    || new Set(children.map(value => value.permission.id)).size !== children.length) return unavailable();
  return Object.freeze(children);
}

export function assertPublicInvocationNativeChildrenCatalog(children: readonly PublicInvocationNativeChildPolicy[] | undefined,
  catalog: ApplicationOperationCatalog): void {
  for (const child of children ?? []) {
    const operation = catalog.operations.find(value => value.id === child.operationId);
    if (!operation || !['model.create', 'model.update', 'model.delete', 'model.operation'].includes(operation.kind)
      || operation.version !== child.operationVersion || operation.placement.runtime !== 'command-processor'
      || operation.authority.classification !== 'assigned' || operation.authority.anonymousAccess !== undefined
      || operation.authority.grantable || operation.authority.delegable
      || !['admission', 'execution', 'pre-commit'].every(point => operation.authority.checks.some(value => value === point))
      || !operation.transports.some(value => value.transport === 'http')
      || canonicalJsonV1String(operation.authority.defaultScope) !== canonicalJsonV1String(child.operationScope)) unavailable();
  }
}

/** Same existing authority table/locks, read only. No grant/role/principal is
 * synthesized and no policy row is written. Exact current application-owned
 * permission must still match the compiler-selected immutable definition. */
export async function assertPublicInvocationNativePermissionsCurrent(
  sql: { unsafe(query: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]> },
  application: string, catalog: ApplicationOperationCatalog, children: readonly PublicInvocationNativeChildPolicy[] | undefined,
): Promise<void> {
  assertPublicInvocationNativeChildrenCatalog(children, catalog);
  for (const child of children ?? []) {
    const rows = await sql.unsafe('SELECT document::text AS document FROM archimancy_authority_records WHERE application = $1 AND kind = $2 AND id = $3',
      [application, 'permission', child.permission.id]);
    const field = rows.length === 1 && rows[0] ? Object.getOwnPropertyDescriptor(rows[0], 'document') : undefined;
    const encoded: unknown = field && 'value' in field ? field.value : undefined;
    if (typeof encoded !== 'string' || encoded.length > 8192 || new TextEncoder().encode(encoded).byteLength > 8192) return unavailable();
    let parsed: unknown; try { parsed = JSON.parse(encoded); } catch { return unavailable(); }
    const object = row(parsed, ['apiVersion', 'id', 'name', 'origin', 'manifestRevision', 'catalogRevision', 'operationIds', 'scope', 'grantable', 'createdAt'],
      ['authorizationUse', 'transports', 'lifecycleOwner', 'retiredAt', 'audiences']);
    if (object.apiVersion !== 'archimancy.permission/v1alpha1' || object.origin !== 'application' || Object.hasOwn(object, 'retiredAt')
      || Object.hasOwn(object, 'audiences') || object.manifestRevision !== child.authorityManifestRevision
      || object.catalogRevision !== catalog.revision || typeof object.createdAt !== 'string' || !Number.isFinite(Date.parse(object.createdAt))) return unavailable();
    const projected = permission({ id: object.id, name: object.name, operationIds: object.operationIds, scope: object.scope, grantable: object.grantable,
      ...(Object.hasOwn(object, 'authorizationUse') ? { authorizationUse: object.authorizationUse } : {}),
      ...(Object.hasOwn(object, 'transports') ? { transports: object.transports } : {}),
      ...(Object.hasOwn(object, 'lifecycleOwner') ? { lifecycleOwner: object.lifecycleOwner } : {}) });
    if (canonicalJsonV1String(projected) !== canonicalJsonV1String(child.permission)) return unavailable();
  }
}
