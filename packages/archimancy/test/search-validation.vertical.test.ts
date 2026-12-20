import { describe, expect, it } from 'vitest';
import {
  validateApplicationSearchAdmission,
  validateApplicationSearchCommittedChange,
  validateApplicationSearchComparison,
  validateApplicationSearchPosition,
  validateApplicationSearchRequest,
  validateApplicationSearchRuntimeFields,
  validateApplicationSearchWhere,
} from '../src/search-validation.js';

interface SampleDocument {
  readonly title: string;
  readonly status: string;
  readonly tenantId: string;
  readonly priceCents: number;
}

const sampleFields = {
  title: { kind: 'text', boost: 2 },
  status: { kind: 'facet' },
  tenantId: { kind: 'filter' },
  priceCents: { kind: 'minimum' },
} as const;

describe('shared search validation helpers (B6)', () => {
  it('validates committed changes and non-negative integer positions fail-closed', () => {
    expect(() => validateApplicationSearchPosition(0, 'commitPosition')).not.toThrow();
    expect(() => validateApplicationSearchPosition(-1, 'commitPosition')).toThrow(/non-negative safe integer/);
    expect(() => validateApplicationSearchPosition(1.5, 'commitPosition')).toThrow(/non-negative safe integer/);

    const validChange = {
      id: 'chg-1',
      sourceModel: 'Item',
      sourceIdentity: 'item-1',
      operation: 'create' as const,
      commitPosition: 42,
      transactionId: 'tx-1',
      schemaRevision: 'v1',
      recordedAt: '2026-12-02T12:00:00.000Z',
    };
    expect(() => validateApplicationSearchCommittedChange(validChange)).not.toThrow();
    expect(() => validateApplicationSearchCommittedChange({ ...validChange, id: '' })).toThrow(/require id/);
    expect(() => validateApplicationSearchCommittedChange({ ...validChange, transactionId: '' })).toThrow(/transactionId/);
    expect(() => validateApplicationSearchCommittedChange({ ...validChange, recordedAt: 'not-a-date' })).toThrow(/ISO timestamp/);
  });

  it('validates comparisons, where clauses, and admission scopes consistently across runtimes', () => {
    expect(() => validateApplicationSearchComparison({ eq: 'active' }, 'status')).not.toThrow();
    expect(() => validateApplicationSearchComparison(undefined, 'status')).toThrow(/cannot be undefined/);
    // typecast: intentionally pass invalid comparison shapes to verify fail-closed validation.
    expect(() => validateApplicationSearchComparison({} as never, 'status')).toThrow(/empty or unsupported/);
    // typecast: intentionally pass unsupported operator to verify fail-closed validation.
    expect(() => validateApplicationSearchComparison({ regex: '.*' } as never, 'status')).toThrow(/empty or unsupported/);

    expect(() => validateApplicationSearchWhere({ status: 'active' }, sampleFields, 'request')).not.toThrow();
    expect(() => validateApplicationSearchWhere({ unknown: 'x' }, sampleFields, 'request')).toThrow(
      'Search request filter field unknown is not indexed.',
    );
    expect(() =>
      validateApplicationSearchWhere({ unknown: 'x' }, sampleFields, 'request', { includeRequestSourceLabel: false }),
    ).toThrow('Search filter field unknown is not indexed.');
    expect(() => validateApplicationSearchWhere({ title: 'x' }, sampleFields, 'admission')).toThrow(
      'Search field title is not filterable for admission scope.',
    );

    const validAdmission = {
      principalId: 'principal-1',
      contextDigest: 'sha256:abc',
      authorizationVersion: '1',
      where: { tenantId: 'tenant-1' },
      sharedWhen: { field: 'status' as const, equals: 'public' },
    };
    expect(() => validateApplicationSearchAdmission<SampleDocument>(validAdmission, sampleFields)).not.toThrow();
    expect(() => validateApplicationSearchAdmission<SampleDocument>({ ...validAdmission, principalId: '' }, sampleFields)).toThrow(
      /admitted principal/,
    );
    expect(() =>
      validateApplicationSearchAdmission<SampleDocument>(
        { ...validAdmission, sharedWhen: { field: 'title', equals: 'public' } },
        sampleFields,
      ),
    ).toThrow(/sharedWhen field title must be a filter or facet field/);
  });

  it('validates search requests, facets, sort options, and runtime field boosts', () => {
    const facets = validateApplicationSearchRequest<SampleDocument>(
      {
        text: 'ledger',
        textMatch: 'websearch',
        where: { status: 'open' },
        facets: ['status', { field: 'priceCents', mode: 'self-excluding', ranges: [{ id: 'low', max: 1000 }] }],
        orderBy: { field: 'priceCents', direction: 'asc' },
      },
      sampleFields,
      { requireTextFieldForTextQuery: true, disallowTextSort: true },
    );
    expect(facets).toHaveLength(2);

    expect(() =>
      validateApplicationSearchRequest({ text: '   ' }, sampleFields),
    ).toThrow(/must not be empty/);
    expect(() =>
      validateApplicationSearchRequest({ text: 'query' }, { status: { kind: 'facet' } }, { requireTextFieldForTextQuery: true }),
    ).toThrow(/at least one declared text field/);
    expect(() =>
      validateApplicationSearchRequest(
        { orderBy: { field: 'title', direction: 'asc' } },
        sampleFields,
        { disallowTextSort: true },
      ),
    ).toThrow(/not sortable without a dedicated sort field/);

    expect(() => validateApplicationSearchRuntimeFields(sampleFields)).not.toThrow();
    expect(() =>
      validateApplicationSearchRuntimeFields({ status: { kind: 'facet', boost: 2 } }),
    ).toThrow(/positive finite number on a text field/);
    expect(() =>
      validateApplicationSearchRuntimeFields({ title: { kind: 'text', boost: 0 } }),
    ).toThrow(/positive finite number on a text field/);
  });
});
