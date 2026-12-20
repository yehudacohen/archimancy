import type {
  ApplicationSearchFacetMode,
  ApplicationSearchFacetRangeBand,
  ApplicationSearchFacetSelector,
  ApplicationSearchRequest,
} from './application-search.js';
import { applicationSearchDigest } from './search-integrity.js';

export interface NormalizedApplicationSearchFacetSpec {
  readonly field: string;
  readonly mode: ApplicationSearchFacetMode;
  readonly ranges?: readonly ApplicationSearchFacetRangeBand[];
}

export interface SearchFacetFieldDescriptor {
  readonly kind: string;
}

const RANGE_FACETABLE_KINDS = new Set([
  'facet',
  'filter',
  'minimum',
  'maximum',
  'count',
]);

export function normalizeAndValidateSearchFacets<TDocument extends object>(
  request: ApplicationSearchRequest<TDocument>,
  fields: Readonly<Record<string, SearchFacetFieldDescriptor | undefined>>,
): readonly NormalizedApplicationSearchFacetSpec[] {
  const defaultMode = validateFacetMode(request.facetMode, 'facetMode');
  const seen = new Set<string>();
  const specs: NormalizedApplicationSearchFacetSpec[] = [];
  for (const entry of request.facets ?? []) {
    const spec = parseFacetSelector(entry, defaultMode);
    if (seen.has(spec.field)) {
      throw new Error(
        `Search facet field ${spec.field} is requested more than once.`,
      );
    }
    seen.add(spec.field);
    const descriptor = fields[spec.field];
    if (spec.ranges !== undefined) {
      if (!descriptor || !RANGE_FACETABLE_KINDS.has(descriptor.kind)) {
        throw new Error(
          `Search field ${spec.field} does not support range faceting.`,
        );
      }
      validateFacetRanges(spec.field, spec.ranges);
    } else if (descriptor?.kind !== 'facet') {
      throw new Error(`Search field ${spec.field} is not facetable.`);
    }
    specs.push(spec);
  }
  return specs;
}

export function hasCustomSearchFacetSpecs(
  specs: readonly NormalizedApplicationSearchFacetSpec[],
  requestMode: ApplicationSearchFacetMode | undefined,
): boolean {
  const effectiveDefault = requestMode ?? 'filtered';
  if (effectiveDefault !== 'filtered') return true;
  return specs.some(
    (spec) => spec.mode !== 'filtered' || spec.ranges !== undefined,
  );
}

export function omitSearchWhereField(
  where: Readonly<Record<string, unknown>>,
  excludedField: string,
): Readonly<Record<string, unknown>> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(where)) {
    if (key !== excludedField) {
      next[key] = value;
    }
  }
  return next;
}

export function computeSearchFacetBuckets<TDocument extends object>(
  documents: readonly TDocument[],
  spec: NormalizedApplicationSearchFacetSpec,
): readonly { readonly value: unknown; readonly count: number }[] {
  if (spec.ranges !== undefined) {
    return computeRangeFacetBuckets(documents, spec.field, spec.ranges);
  }
  const counts = new Map<string, { readonly value: unknown; count: number }>();
  for (const document of documents) {
    const raw = Reflect.get(document, spec.field);
    if (raw === null || raw === undefined) {
      incrementBucket(counts, 'null:', null);
      continue;
    }
    const values = Array.isArray(raw) ? raw : [raw];
    for (const entry of values) {
      const normalized = entry === undefined ? null : normalizeBucketValue(entry);
      const key = normalized === null
        ? 'null:'
        : `${typeof normalized}:${applicationSearchDigest(normalized)}`;
      incrementBucket(counts, key, normalized);
    }
  }
  return [...counts.values()].sort(compareFacetBuckets);
}

export function compareFacetBuckets(
  left: { readonly value: unknown; readonly count: number },
  right: { readonly value: unknown; readonly count: number },
): number {
  if (left.count !== right.count) return right.count - left.count;
  if (left.value === null && right.value === null) return 0;
  if (left.value === null) return 1;
  if (right.value === null) return -1;
  const leftType = typeof left.value;
  const rightType = typeof right.value;
  if (leftType !== rightType) return leftType.localeCompare(rightType);
  return String(left.value).localeCompare(String(right.value));
}

function incrementBucket(
  counts: Map<string, { readonly value: unknown; count: number }>,
  key: string,
  value: unknown,
): void {
  const existing = counts.get(key);
  if (existing) existing.count += 1;
  else counts.set(key, { value, count: 1 });
}

function computeRangeFacetBuckets<TDocument extends object>(
  documents: readonly TDocument[],
  field: string,
  ranges: readonly ApplicationSearchFacetRangeBand[],
): readonly { readonly value: unknown; readonly count: number }[] {
  const counts = ranges.map((band) => ({ band, count: 0 }));
  let missingCount = 0;
  for (const document of documents) {
    const raw = Reflect.get(document, field);
    if (raw === null || raw === undefined) {
      missingCount += 1;
      continue;
    }
    const values = Array.isArray(raw) ? raw : [raw];
    for (const entry of counts) {
      if (values.some((candidate) => matchesRangeBand(candidate, entry.band))) {
        entry.count += 1;
      }
    }
  }
  const buckets: { readonly value: unknown; readonly count: number }[] = counts.map(
    ({ band, count }) => ({ value: band.id, count }),
  );
  if (missingCount > 0) {
    buckets.push({ value: null, count: missingCount });
  }
  return buckets;
}

function matchesRangeBand(
  rawValue: unknown,
  band: ApplicationSearchFacetRangeBand,
): boolean {
  if (rawValue === null || rawValue === undefined) return false;
  const value = normalizeBucketValue(rawValue);
  const { min, max } = band;
  const sampleBound = min ?? max;
  if (typeof sampleBound === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (typeof min === 'number' && value < min) return false;
    if (typeof max === 'number' && value >= max) return false;
    return true;
  }
  if (typeof sampleBound === 'string') {
    if (typeof value !== 'string') return false;
    if (typeof min === 'string' && value < min) return false;
    if (typeof max === 'string' && value >= max) return false;
    return true;
  }
  return false;
}

function normalizeBucketValue(value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : value;
}

function validateFacetMode(
  mode: ApplicationSearchFacetMode | undefined,
  label: string,
): ApplicationSearchFacetMode {
  if (mode === undefined) return 'filtered';
  if (mode !== 'filtered' && mode !== 'self-excluding') {
    throw new Error(
      `Search ${label} ${JSON.stringify(mode)} must be 'filtered' or 'self-excluding'.`,
    );
  }
  return mode;
}

function parseFacetSelector<TDocument extends object>(
  entry: ApplicationSearchFacetSelector<TDocument>,
  defaultMode: ApplicationSearchFacetMode,
): NormalizedApplicationSearchFacetSpec {
  if (typeof entry === 'string') {
    return { field: entry, mode: defaultMode };
  }
  if (!entry || typeof entry !== 'object') {
    throw new Error('Search facet entry must be a field name, field handle, or facet specification.');
  }
  if ('field' in entry) {
    const fieldName = typeof entry.field === 'string'
      ? entry.field
      : entry.field && typeof entry.field === 'object' && typeof entry.field.name === 'string'
        ? entry.field.name
        : '';
    if (!fieldName) {
      throw new Error('Search facet specification requires a non-empty field name.');
    }
    const mode = entry.mode === undefined
      ? defaultMode
      : validateFacetMode(entry.mode, `facet ${fieldName} mode`);
    return {
      field: fieldName,
      mode,
      ...(entry.ranges !== undefined ? { ranges: entry.ranges } : {}),
    };
  }
  if ('name' in entry && typeof entry.name === 'string' && entry.name.length > 0) {
    return { field: entry.name, mode: defaultMode };
  }
  throw new Error('Search facet entry must be a field name, field handle, or facet specification.');
}

function validateFacetRanges(
  field: string,
  ranges: readonly ApplicationSearchFacetRangeBand[],
): void {
  if (!Array.isArray(ranges) || ranges.length === 0 || ranges.length > 64) {
    throw new Error(
      `Search range facet ${field} must declare between 1 and 64 range bands.`,
    );
  }
  const seenIds = new Set<string>();
  let expectedBoundType: 'number' | 'string' | undefined;
  for (const band of ranges) {
    if (!band || typeof band !== 'object') {
      throw new Error(`Search range facet ${field} contains an invalid range band.`);
    }
    if (typeof band.id !== 'string' || !band.id.trim()) {
      throw new Error(`Search range facet ${field} range bands require a non-empty id.`);
    }
    if (seenIds.has(band.id)) {
      throw new Error(
        `Search range facet ${field} declares duplicate range band id ${JSON.stringify(band.id)}.`,
      );
    }
    seenIds.add(band.id);
    if (band.min === undefined && band.max === undefined) {
      throw new Error(
        `Search range facet ${field} band ${JSON.stringify(band.id)} must specify min, max, or both.`,
      );
    }
    const minType = validateRangeBound(field, band.id, 'min', band.min);
    const maxType = validateRangeBound(field, band.id, 'max', band.max);
    if (minType && maxType && minType !== maxType) {
      throw new Error(
        `Search range facet ${field} band ${JSON.stringify(band.id)} min and max must have the same type.`,
      );
    }
    const bandType = minType ?? maxType;
    if (expectedBoundType === undefined) {
      expectedBoundType = bandType;
    } else if (bandType && expectedBoundType !== bandType) {
      throw new Error(
        `Search range facet ${field} must use consistent numeric or string bounds across all bands.`,
      );
    }
    if (band.min !== undefined && band.max !== undefined && band.min >= band.max) {
      throw new Error(
        `Search range facet ${field} band ${JSON.stringify(band.id)} requires min < max.`,
      );
    }
  }
}

function validateRangeBound(
  field: string,
  bandId: string,
  boundName: 'min' | 'max',
  value: unknown,
): 'number' | 'string' | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        `Search range facet ${field} band ${JSON.stringify(bandId)} ${boundName} must be a finite number.`,
      );
    }
    return 'number';
  }
  if (typeof value === 'string') {
    return 'string';
  }
  throw new Error(
    `Search range facet ${field} band ${JSON.stringify(bandId)} ${boundName} must be a finite number or string.`,
  );
}
