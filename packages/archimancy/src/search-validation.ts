import type {
  ApplicationSearchComparison,
  ApplicationSearchRequest,
} from './application-search.js';
import {
  type NormalizedApplicationSearchFacetSpec,
  normalizeAndValidateSearchFacets,
} from './search-facets.js';
import type {
  ApplicationSearchAdmissionScope,
  ApplicationSearchCommittedChange,
} from './search-runtime.js';

export interface ApplicationSearchValidationFieldDescriptor {
  readonly kind: string;
  readonly boost?: number;
}

export type ApplicationSearchValidationFieldMap = Readonly<
  Record<string, ApplicationSearchValidationFieldDescriptor | undefined>
>;

export interface ValidateApplicationSearchRequestOptions {
  /** Include `'request'` in filter error messages (default: `true`). */
  readonly includeRequestSourceLabel?: boolean;
  /** Require at least one declared `text` field when `request.text` is supplied. */
  readonly requireTextFieldForTextQuery?: boolean;
  /** Reject sorting directly on `text` fields without a dedicated sort field. */
  readonly disallowTextSort?: boolean;
  /** Custom formatter for unsupported `textMatch` values. */
  readonly formatUnsupportedTextMatch?: (value: unknown) => string;
}

const FILTERABLE_SEARCH_FIELD_KINDS = new Set([
  'filter',
  'facet',
  'minimum',
  'maximum',
  'count',
]);

const SUPPORTED_SEARCH_COMPARISON_OPERATORS = new Set([
  'eq',
  'ne',
  'in',
  'lt',
  'lte',
  'gt',
  'gte',
]);

export function validateApplicationSearchPosition(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Search ${name} must be a non-negative safe integer.`);
  }
}

export function validateApplicationSearchCommittedChange(
  change: ApplicationSearchCommittedChange,
): void {
  if (!change.id || !change.sourceModel || !change.sourceIdentity) {
    throw new Error(
      'Search committed changes require id, sourceModel, and sourceIdentity.',
    );
  }
  validateApplicationSearchPosition(change.commitPosition, 'commitPosition');
  if (!change.transactionId || !change.schemaRevision) {
    throw new Error(
      `Search committed change ${change.id} requires transactionId and schemaRevision.`,
    );
  }
  if (!Number.isFinite(Date.parse(change.recordedAt))) {
    throw new Error(
      `Search committed change ${change.id} recordedAt must be an ISO timestamp.`,
    );
  }
}

export function validateApplicationSearchComparison(
  comparison: ApplicationSearchComparison<unknown>,
  field: string,
): void {
  if (comparison === undefined) {
    throw new Error(`Search filter field ${field} cannot be undefined.`);
  }
  if (
    comparison
    && typeof comparison === 'object'
    && !Array.isArray(comparison)
    && !(comparison instanceof Date)
  ) {
    const keys = Object.keys(comparison);
    if (
      keys.length === 0
      || keys.some((key) => !SUPPORTED_SEARCH_COMPARISON_OPERATORS.has(key))
    ) {
      throw new Error(
        `Search filter field ${field} has an empty or unsupported comparison.`,
      );
    }
  }
}

export function validateApplicationSearchWhere<TDocument extends object>(
  where: ApplicationSearchAdmissionScope<TDocument>['where'],
  fields: ApplicationSearchValidationFieldMap,
  source: 'admission' | 'request',
  options: { readonly includeRequestSourceLabel?: boolean } = {},
): void {
  const includeSource = source === 'admission' || (options.includeRequestSourceLabel ?? true);
  for (const [key, comparison] of Object.entries(where)) {
    const field = fields[key];
    if (!field) {
      throw new Error(
        includeSource
          ? `Search ${source} filter field ${key} is not indexed.`
          : `Search filter field ${key} is not indexed.`,
      );
    }
    if (!FILTERABLE_SEARCH_FIELD_KINDS.has(field.kind)) {
      throw new Error(
        includeSource
          ? `Search field ${key} is not filterable for ${source} scope.`
          : `Search field ${key} is not filterable.`,
      );
    }
    // typecast: where entries come from a validated ApplicationSearchWhere object.
    validateApplicationSearchComparison(comparison as ApplicationSearchComparison<unknown>, key);
  }
}

export function validateApplicationSearchAdmission<TDocument extends object>(
  admission: ApplicationSearchAdmissionScope<TDocument>,
  fields: ApplicationSearchValidationFieldMap,
): void {
  if (
    !admission.principalId
    || !admission.contextDigest
    || !admission.authorizationVersion
  ) {
    throw new Error(
      'Search requires an admitted principal, trusted-context digest, and authorization version.',
    );
  }
  validateApplicationSearchWhere(admission.where, fields, 'admission');
  if (admission.sharedWhen !== undefined) {
    const field = fields[admission.sharedWhen.field];
    if (!field || (field.kind !== 'filter' && field.kind !== 'facet')) {
      throw new Error(
        `Search admission sharedWhen field ${admission.sharedWhen.field} must be a filter or facet field.`,
      );
    }
    validateApplicationSearchComparison(
      // typecast: sharedWhen.equals is a field comparison value checked at runtime.
      admission.sharedWhen.equals as ApplicationSearchComparison<unknown>,
      admission.sharedWhen.field,
    );
  }
}

export function validateApplicationSearchRequest<TDocument extends object>(
  request: ApplicationSearchRequest<TDocument>,
  fields: ApplicationSearchValidationFieldMap,
  options: ValidateApplicationSearchRequestOptions = {},
): readonly NormalizedApplicationSearchFacetSpec[] {
  if (
    request.textMatch !== undefined
    && request.textMatch !== 'websearch'
    && request.textMatch !== 'substring'
  ) {
    const message = options.formatUnsupportedTextMatch
      ? options.formatUnsupportedTextMatch(request.textMatch)
      : `Search textMatch ${JSON.stringify(request.textMatch)} must be 'websearch' or 'substring'.`;
    throw new Error(message);
  }
  if (request.text !== undefined && !request.text.trim()) {
    throw new Error('Search text must not be empty when supplied.');
  }
  if (
    options.requireTextFieldForTextQuery
    && request.text !== undefined
    && !Object.values(fields).some((field) => field?.kind === 'text')
  ) {
    throw new Error('Search text requires at least one declared text field.');
  }
  validateApplicationSearchWhere(request.where ?? {}, fields, 'request', {
    ...(options.includeRequestSourceLabel !== undefined
      ? { includeRequestSourceLabel: options.includeRequestSourceLabel }
      : {}),
  });
  const normalizedFacets = normalizeAndValidateSearchFacets(request, fields);
  const order = Array.isArray(request.orderBy)
    ? request.orderBy
    : request.orderBy
      ? [request.orderBy]
      : [];
  for (const sort of order) {
    if (!(sort.field in fields)) {
      throw new Error(`Search sort field ${sort.field} is not indexed.`);
    }
    if (options.disallowTextSort && fields[sort.field]?.kind === 'text') {
      throw new Error(
        `Search text field ${sort.field} is not sortable without a dedicated sort field.`,
      );
    }
  }
  return normalizedFacets;
}

export function validateApplicationSearchRuntimeFields(
  fields: ApplicationSearchValidationFieldMap,
): void {
  for (const [name, field] of Object.entries(fields)) {
    if (
      field?.boost !== undefined
      && (
        field.kind !== 'text'
        || !Number.isFinite(field.boost)
        || field.boost <= 0
      )
    ) {
      throw new Error(
        `Search field ${name} boost must be a positive finite number on a text field.`,
      );
    }
  }
}
