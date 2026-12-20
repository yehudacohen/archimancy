// typecast-file-boundary: Definition tests read fixture documents and refusal errors at the boundary they verify.
import { describe, expect, it } from 'vitest';
import {
  type AdmittedDefinition,
  AdmittedDefinitionSet,
  admitDefinitionSet,
  type DefinitionKind,
  DefinitionOrderError,
  type DefinitionProposalError,
  decideDefinitionAdmission,
  defineDefinitionKinds,
  definitionAdmissionOrder,
  proposeDefinition,
  validateDefinition,
} from '../src/index.js';
import { findNamedTerms, neutralityWords } from '../src/neutrality.js';

// Two neutral fixture kinds: a field declares a value kind; a form references exact field versions.
interface FieldDocument { readonly label: string; readonly valueKind: 'text' | 'number' }
interface FormDocument { readonly label: string; readonly fields: readonly { readonly definitionId: string; readonly versionId: string; readonly required: boolean }[] }

const field: DefinitionKind<FieldDocument> = {
  kind: 'field',
  validate: (document) => {
    const value = document as Partial<FieldDocument>;
    const problems = [];
    if (typeof value.label !== 'string' || !value.label) problems.push({ path: '/label', code: 'label-required' });
    if (value.valueKind !== 'text' && value.valueKind !== 'number') problems.push({ path: '/valueKind', code: 'value-kind-invalid' });
    return problems;
  },
  // A successor keeps its value kind: stored values were read under it.
  admit: ({ document, current }) => (current && current.valueKind !== document.valueKind ? 'value-kind-migration-required' : undefined),
};
const form: DefinitionKind<FormDocument> = {
  kind: 'form',
  validate: (document) => {
    const value = document as Partial<FormDocument>;
    return typeof value.label === 'string' && Array.isArray(value.fields) ? [] : [{ path: '', code: 'form-shape' }];
  },
  references: (document) => document.fields.map((item, index) => ({ definitionId: item.definitionId, versionId: item.versionId, kind: 'field', path: `/fields/${index}` })),
  admit: ({ document, dependency }) => (document.fields.some(item => item.required && dependency<FieldDocument>(item, 'field')?.valueKind === undefined) ? 'field-unresolved' : undefined),
};
const registry = defineDefinitionKinds({ version: 'fixture.v1', kinds: [field, form] });

const name = proposeDefinition({ definitionId: 'field.name', versionId: 'v1', kind: 'field', document: { valueKind: 'text', label: 'Name' } });
const size = proposeDefinition({ definitionId: 'field.size', versionId: 'v1', kind: 'field', document: { label: 'Size', valueKind: 'number' } });
const order = proposeDefinition({ definitionId: 'form.order', versionId: 'v1', kind: 'form', document: {
  label: 'Order', fields: [{ definitionId: 'field.name', versionId: 'v1', required: true }, { definitionId: 'field.size', versionId: 'v1', required: false }],
} });

describe('proposals', () => {
  it('canonicalizes the document and pins its digest', () => {
    expect(name.canonicalDocument).toBe('{"label":"Name","valueKind":"text"}');
    expect(name.documentSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(proposeDefinition({ definitionId: 'field.name', versionId: 'v1', kind: 'field', document: { label: 'Name', valueKind: 'text' } }).documentSha256).toBe(name.documentSha256);
  });

  it.each([
    ['a non-object document', { document: ['x'] }, 'document-not-object'],
    ['code in a document', { document: { label: 'x', run: () => 1 } }, 'document-not-json'],
    ['a class instance', { document: { at: new Date(0) } }, 'document-not-json'],
    ['a prototype key', { document: JSON.parse('{"__proto__":{"x":1}}') }, 'document-key-forbidden'],
    ['a deep document', { document: JSON.parse(`${'{"a":'.repeat(20)}1${'}'.repeat(20)}`) }, 'document-too-large'],
    ['an invalid id', { definitionId: 'has space' }, 'definition-id-invalid'],
    ['a self predecessor', { predecessorVersionId: 'v1' }, 'predecessor-invalid'],
  ])('refuses %s', (_label, override, code) => {
    expect(() => proposeDefinition({ definitionId: 'field.x', versionId: 'v1', kind: 'field', document: { label: 'x' }, ...override }))
      .toThrow(expect.objectContaining({ code }) as DefinitionProposalError);
  });
});

describe('validation', () => {
  it('returns exact typed references of a valid document', () => {
    const validation = validateDefinition(registry, order);
    expect(validation.status).toBe('valid');
    expect(validation.references.map(item => `${item.definitionId}@${item.versionId}:${item.kind}`)).toEqual(['field.name@v1:field', 'field.size@v1:field']);
  });

  it('reports structural problems, unknown kinds and self references', () => {
    expect(validateDefinition(registry, proposeDefinition({ definitionId: 'field.bad', versionId: 'v1', kind: 'field', document: { label: '' } })).problems)
      .toEqual([{ path: '/label', code: 'label-required' }, { path: '/valueKind', code: 'value-kind-invalid' }]);
    expect(validateDefinition(registry, proposeDefinition({ definitionId: 'x', versionId: 'v1', kind: 'other', document: {} })).problems).toEqual([{ path: '/kind', code: 'kind-unknown' }]);
    const self = proposeDefinition({ definitionId: 'form.self', versionId: 'v1', kind: 'form', document: { label: 'Self', fields: [{ definitionId: 'form.self', versionId: 'v0', required: false }] } });
    expect(validateDefinition(registry, self).problems).toEqual([{ path: '/fields/0', code: 'reference-self' }]);
  });
});

describe('admission', () => {
  it('admits in dependency order and resolves exact versions only', () => {
    const { set, rejected } = admitDefinitionSet(registry, [order, size, name]);
    expect(rejected).toEqual([]);
    expect(set.current('form.order')?.dependencies.map(item => item.definitionId)).toEqual(['field.name', 'field.size']);
    expect(set.document<FieldDocument>({ definitionId: 'field.size', versionId: 'v1' }, 'field')?.valueKind).toBe('number');
    expect(set.resolve({ definitionId: 'field.size', versionId: 'v2' }, 'field')).toBeUndefined();
    expect(set.resolve({ definitionId: 'field.size', versionId: 'v1' }, 'form')).toBeUndefined();
    expect(set.list('field').map(item => item.definitionId)).toEqual(['field.name', 'field.size']);
  });

  it('refuses a reference that is not admitted', () => {
    const { rejected } = admitDefinitionSet(registry, [order, name]);
    expect(rejected).toEqual([{ definitionId: 'form.order', versionId: 'v1', code: 'dependency-not-admitted' }]);
  });

  it('fences generations and predecessors, and runs the kind cross-checks on successors', () => {
    const set = new AdmittedDefinitionSet(registry);
    expect(set.admit(name).status).toBe('admitted');
    expect(set.admit(proposeDefinition({ definitionId: 'field.name', versionId: 'v2', kind: 'field', document: { label: 'Full name', valueKind: 'text' } })))
      .toEqual({ status: 'rejected', code: 'stale-predecessor' });
    const renamed = proposeDefinition({ definitionId: 'field.name', versionId: 'v2', kind: 'field', document: { label: 'Full name', valueKind: 'text' }, predecessorVersionId: 'v1' });
    const retyped = proposeDefinition({ definitionId: 'field.name', versionId: 'v3', kind: 'field', document: { label: 'Name', valueKind: 'number' }, predecessorVersionId: 'v2' });
    expect(set.admit(renamed)).toMatchObject({ status: 'admitted', admitted: { generation: 2 } });
    expect(set.admit(retyped)).toEqual({ status: 'rejected', code: 'value-kind-migration-required' });
    // The superseded exact version stays resolvable for documents that pinned it.
    expect(set.resolve({ definitionId: 'field.name', versionId: 'v1' }, 'field')).toBeDefined();
  });

  it('refuses stale generations, stale validations, tampered dependencies and operator rejections', () => {
    const validation = validateDefinition(registry, name);
    const decide = (overrides: Partial<Parameters<typeof decideDefinitionAdmission>[1]>) =>
      decideDefinitionAdmission(registry, { proposal: name, validation, current: null, dependencies: [], expectedGeneration: 0, action: 'advance', ...overrides });
    expect(decide({})).toMatchObject({ status: 'admitted' });
    expect(decide({ expectedGeneration: 1 })).toEqual({ status: 'rejected', code: 'stale-generation' });
    expect(decide({ action: 'reject' })).toEqual({ status: 'rejected', code: 'operator-rejected' });
    expect(decide({ validation: { ...validation, registryVersion: 'fixture.v0' } })).toEqual({ status: 'rejected', code: 'stale-validation' });
    expect(decide({ proposal: { ...name, canonicalDocument: '{}' } })).toEqual({ status: 'rejected', code: 'proposal-integrity-conflict' });

    const admittedName = decide({}) as { admitted: AdmittedDefinition };
    const admittedSize = decideDefinitionAdmission(registry, { proposal: size, validation: validateDefinition(registry, size), current: null, dependencies: [], expectedGeneration: 0, action: 'advance' }) as { admitted: AdmittedDefinition };
    const formValidation = validateDefinition(registry, order);
    const tampered = { ...admittedName.admitted, canonicalDocument: '{"label":"Name","valueKind":"number"}' };
    expect(decideDefinitionAdmission(registry, { proposal: order, validation: formValidation, current: null, dependencies: [tampered, admittedSize.admitted], expectedGeneration: 0, action: 'advance' }))
      .toEqual({ status: 'rejected', code: 'dependency-integrity-conflict' });
  });

  it('refuses cycles and duplicate proposals when ordering', () => {
    const a = proposeDefinition({ definitionId: 'form.a', versionId: 'v1', kind: 'form', document: { label: 'A', fields: [{ definitionId: 'form.b', versionId: 'v1', required: false }] } });
    const loopRegistry = defineDefinitionKinds({ version: 'fixture.loop', kinds: [{ ...form, references: (document: FormDocument) => document.fields.map((item, index) => ({ ...item, kind: 'form', path: `/fields/${index}` })) }] });
    const b = proposeDefinition({ definitionId: 'form.b', versionId: 'v1', kind: 'form', document: { label: 'B', fields: [{ definitionId: 'form.a', versionId: 'v1', required: false }] } });
    expect(() => definitionAdmissionOrder(loopRegistry, [a, b])).toThrow(DefinitionOrderError);
    expect(() => definitionAdmissionOrder(registry, [name, name])).toThrow(expect.objectContaining({ code: 'duplicate-proposal' }) as DefinitionOrderError);
  });

  it('refuses a duplicate kind or a malformed registry', () => {
    expect(() => defineDefinitionKinds({ version: 'v1', kinds: [field, field] })).toThrow(/twice/u);
    expect(() => defineDefinitionKinds({ version: 'v1', kinds: [{ ...field, kind: 'Field' }] })).toThrow(/lowercase/u);
  });
});

describe('neutrality check', () => {
  it('finds named terms as whole words and identifier parts, honoring neutrality-ignore', () => {
    expect([...neutralityWords('fixtureVendorClient café-menu')]).toEqual(expect.arrayContaining(['fixturevendorclient', 'vendor', 'cafe-menu', 'cafe', 'menu']));
    const files = [{ path: 'src/a.ts', text: 'const fixtureVendorClient = 1;\nconst purchase = 2;\n// fixturevendor neutrality-ignore' }];
    expect(findNamedTerms(files, ['Vendor', 'chase'])).toEqual([{ file: 'src/a.ts', line: 1, term: 'vendor' }]);
  });
});
