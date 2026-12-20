// typecast-file-boundary: Schema-runtime tests use deliberately partial ArkType-like objects to exercise the guarded structural adapter boundary.
import type { JsonSchemaSource, JsonValue } from '@archimancy/core';
import { type as arkType, scope } from 'arktype';
import { describe, expect, it } from 'vitest';
import {
  emitArkTypeStructuralJsonSchema,
  toRuntimeSchema,
} from '../src/schema-runtime.js';

interface MapSpec {
  readonly labels: Readonly<Record<string, string>>;
  readonly settings?: Readonly<Record<string, { readonly enabled: boolean; readonly weight?: number | null }>>;
}

const mapSpecSchema: JsonSchemaSource<MapSpec> = {
  kind: 'jsonSchema',
  ref: { kind: 'jsonSchema', exportName: 'MapSpec' },
  schema: {
    type: 'object',
    required: ['labels'],
    additionalProperties: false,
    properties: {
      labels: { type: 'object', additionalProperties: { type: 'string' } },
      settings: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          required: ['enabled'],
          additionalProperties: false,
          properties: {
            enabled: { type: 'boolean' },
            weight: { type: 'integer', nullable: true },
          },
        },
      },
    },
  },
};

describe('schema runtime', () => {
  describe('JSON Schema conditionals', () => {
    const runtime = (schema: JsonSchemaSource<object>['schema']) => toRuntimeSchema({
      kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'NeutralConditional' }, schema,
    });

    it('enforces only the selected branch of an emitted allOf schema', () => {
      const schema = runtime({
        type: 'object',
        required: ['mode'],
        properties: {
          mode: { enum: ['inside', 'outside'] },
          marker: { type: 'string' },
        },
        additionalProperties: false,
        allOf: [{
          if: { properties: { mode: { const: 'inside' } } },
          // biome-ignore lint/suspicious/noThenProperty: the test deliberately builds a thenable or hostile value.
          then: { required: ['marker'] },
          else: { not: { required: ['marker'] } },
        }],
      });

      expect(schema.validate({ mode: 'inside', marker: 'm' }).ok).toBe(true);
      expect(schema.validate({ mode: 'outside' }).ok).toBe(true);
      expect(schema.validate({ mode: 'inside' })).toMatchObject({
        ok: false, error: { code: 'SCHEMA_INVALID', message: '$.marker is required.' },
      });
      expect(schema.validate({ mode: 'outside', marker: 'm' })).toMatchObject({
        ok: false, error: { code: 'SCHEMA_INVALID' },
      });
      expect(schema.validate({ mode: 'inside', marker: 'm', extra: true }).ok).toBe(false);
      expect(schema.emitJsonSchema()).toMatchObject({ ok: true, value: { diagnostics: [] } });
      // Kubernetes CRD schemas keep their existing structural subset.
      const openApi = schema.emitOpenApiSchema();
      if (!openApi.ok) throw new Error('Expected structural diagnostics from OpenAPI emission.');
      expect(openApi.value.diagnostics.map(d => d.message)).toEqual([
        '$.allOf[0] uses unsupported JSON Schema keyword if.',
        '$.allOf[0] uses unsupported JSON Schema keyword then.',
        '$.allOf[0] uses unsupported JSON Schema keyword else.',
      ]);
      expect(schema.contract).toMatchObject({
        runtimeValidation: { diagnostics: [] },
        jsonSchema: { structural: { checked: true, valid: true, diagnostics: [] } },
        kubernetesOpenApi: {
          structural: { checked: true, valid: false, diagnostics: openApi.value.diagnostics },
          diagnostics: openApi.value.diagnostics,
        },
        equivalence: {
          typeScriptRuntimeAligned: true, runtimeOpenApiAligned: false, openApiJsonSchemaAligned: false,
          discrepancies: openApi.value.diagnostics.map(({ severity, code, message }) => ({
            layer: 'kubernetesOpenApi', severity, code, message,
          })),
        },
      });
    });

    it('keeps missing branches optional and does not join adjacent allOf children', () => {
      // biome-ignore lint/suspicious/noThenProperty: the test deliberately builds a thenable or hostile value.
      const thenOnly = runtime({ if: { required: ['enabled'] }, then: { required: ['label'] } });
      expect(thenOnly.validate({}).ok).toBe(true);
      expect(thenOnly.validate({ enabled: true }).ok).toBe(false);
      const elseOnly = runtime({ if: { required: ['enabled'] }, else: { required: ['label'] } });
      expect(elseOnly.validate({ enabled: false }).ok).toBe(true);
      expect(elseOnly.validate({}).ok).toBe(false);
      // biome-ignore lint/suspicious/noThenProperty: the test deliberately builds a thenable or hostile value.
      expect(runtime({ allOf: [{ if: {} }, { then: { required: ['label'] } }] }).validate({}).ok).toBe(true);
    });

    it('applies local references and untyped object and array keywords inside branches', () => {
      const schema = runtime({
        $defs: { limits: { minItems: 2, items: { type: 'number' } } },
        if: { type: 'array' },
        // biome-ignore lint/suspicious/noThenProperty: the test deliberately builds a thenable or hostile value.
        then: { $ref: '#/$defs/limits' },
        else: { required: ['toString'], additionalProperties: { type: 'string' } },
      });
      expect(schema.validate([1, 2]).ok).toBe(true);
      expect(schema.validate([1]).ok).toBe(false);
      expect(schema.validate([1, 'two']).ok).toBe(false);
      expect(schema.validate({}).ok).toBe(false);
      expect(schema.validate({ toString: 'label' }).ok).toBe(true);
      expect(schema.validate({ toString: 'label', extra: false }).ok).toBe(false);
    });

    it('rejects malformed and unsupported schemas even in inactive branches', () => {
      // biome-ignore lint/suspicious/noThenProperty: the test deliberately builds a thenable or hostile value.
      expect(runtime({ if: {}, then: {}, else: { patternProperties: {} } }).validate({})).toMatchObject({
        ok: false, error: { code: 'SCHEMA_UNSUPPORTED', message: '$.else uses unsupported JSON Schema keyword patternProperties.' },
      });
      // biome-ignore lint/suspicious/noThenProperty: the test deliberately builds a thenable or hostile value.
      expect(runtime({ if: {}, then: true }).validate({})).toMatchObject({
        ok: false, error: { code: 'SCHEMA_UNSUPPORTED', message: '$.then must be a schema object.' },
      });
    });
  });

  it('rejects undeclared empty keys in closed objects and accepts declared empty keys', () => {
    const runtime = (schema: JsonSchemaSource<object>['schema']) => toRuntimeSchema({
      kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'ClosedObject' }, schema,
    });
    const closed = {
      type: 'object', properties: { label: { type: 'string' } },
      required: ['label'], additionalProperties: false,
    };
    const root = runtime(closed);
    expect(root.validate({ label: 'fixture' }).ok).toBe(true);
    expect(root.validate({ label: 'fixture', unexpected: 'fixture' })).toMatchObject({
      ok: false, error: { code: 'SCHEMA_INVALID', message: '$.unexpected is not allowed by additionalProperties: false.' },
    });
    expect(root.validate({ label: 'fixture', '': 'fixture' })).toMatchObject({
      ok: false, error: { code: 'SCHEMA_INVALID', message: '$. is not allowed by additionalProperties: false.' },
    });

    const nested = runtime({
      type: 'object', properties: { item: closed }, additionalProperties: false,
    });
    expect(nested.validate({ item: { label: 'fixture', '': 'fixture' } })).toMatchObject({
      ok: false, error: { code: 'SCHEMA_INVALID', message: '$.item. is not allowed by additionalProperties: false.' },
    });

    const declared = runtime({
      ...closed, properties: { ...closed.properties, '': { type: 'string' } },
    });
    expect(declared.validate({ label: 'fixture', '': 'fixture' }).ok).toBe(true);
    expect(declared.validate({ label: 'fixture', '': 1 }).ok).toBe(false);

    const map = runtime({ type: 'object', additionalProperties: { type: 'string' } });
    expect(map.validate({ '': 'fixture' }).ok).toBe(true);
    expect(map.validate({ '': 1 }).ok).toBe(false);
  });

  it('preserves a root schema identifier while validating local references and constraints', () => {
    const schema: JsonSchemaSource<{ name: string }> = {
      kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'IdentifiedResult' },
      schema: { $id: 'https://schemas.example.test/result.v1.json', type: 'object',
        required: ['name'], additionalProperties: false,
        properties: { name: { $ref: '#/$defs/Name' } },
        $defs: { Name: { type: 'string', minLength: 2 } },
      },
    };
    const runtime = toRuntimeSchema(schema);
    expect(runtime.validate({ name: 'valid' }).ok).toBe(true);
    expect(runtime.validate({ name: 'x' }).ok).toBe(false);
    expect(runtime.validate({ name: 'valid', extra: true }).ok).toBe(false);
    expect(runtime.emitJsonSchema()).toMatchObject({ ok: true,
      value: { schema: { $id: 'https://schemas.example.test/result.v1.json' } },
    });
  });

  it('rejects unsupported schema resource boundaries and malformed identifiers', () => {
    const schemas: readonly JsonSchemaSource<object>['schema'][] = [
      { $id: 42, type: 'object' },
      { $id: 'relative.json', type: 'object' },
      { $id: 'https://schemas.example.test/result#anchor', type: 'object' },
      { type: 'object', properties: { nested: { $id: 'https://schemas.example.test/nested', type: 'string' } } },
      { $id: 'https://schemas.example.test/root', $ref: 'https://schemas.example.test/other' },
    ];
    for (const schema of schemas) {
      const runtime = toRuntimeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'UnsupportedResource' }, schema });
      expect(runtime.validate({ nested: 'value' }).ok).toBe(false);
    }
  });

  it('emits narrowed predicates as their structural base while retaining runtime validation', () => {
    const structural = arkType({
      objectiveId: 'string',
      generation: 'number.integer >= 1',
    });
    const narrowed = structural.narrow((value) =>
      value.objectiveId.startsWith('objective_'),
    );

    expect(emitArkTypeStructuralJsonSchema(narrowed)).toEqual(
      structural.toJsonSchema(),
    );
    const runtime = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'NarrowedObjective' },
      arktype: narrowed,
    });
    expect(runtime.emitJsonSchema()).toMatchObject({
      ok: true,
      value: {
        schema: {
          type: 'object',
          required: ['generation', 'objectiveId'],
        },
      },
    });
    expect(
      runtime.validate({ objectiveId: 'objective_1', generation: 1 }).ok,
    ).toBe(true);
    expect(
      runtime.validate({ objectiveId: 'other_1', generation: 1 }).ok,
    ).toBe(false);
  });

  it('does not broaden structural emission beyond predicates', () => {
    const morphed = arkType({ value: 'string' }).pipe((value) => ({
      value: value.value.trim(),
    }));
    expect(() => emitArkTypeStructuralJsonSchema(morphed)).toThrow();
  });

  it('preserves recursive shared references when a sibling property is nullable', () => {
    const Envelope = scope({
      Subject: { id: 'string' },
      Tree: { subject: 'Subject', children: 'Tree[]' },
      Envelope: { tree: 'Tree', subject: 'Subject | null' },
    }).export().Envelope;

    const emitted = emitArkTypeStructuralJsonSchema(Envelope);
    expect(emitted.type).toBe('object');
    expect(emitted.properties).toMatchObject({
      subject: { anyOf: [{ $ref: expect.stringMatching(/^#\/\$defs\//) }, { type: 'null' }] },
      tree: { $ref: expect.stringMatching(/^#\/\$defs\//) },
    });
    const subjectRef = (emitted.properties as Record<string, { anyOf: Array<{ $ref?: string }> }>).subject?.anyOf[0]?.$ref;
    const treeRef = (emitted.properties as Record<string, { $ref: string }>).tree?.$ref;
    const treeDefinition = (emitted.$defs as Record<string, { properties: Record<string, { $ref?: string }> }>)[treeRef?.slice('#/$defs/'.length) ?? ''];
    expect(subjectRef).toBe(treeDefinition?.properties.subject?.$ref);
    expect(emitted.$defs).toBeDefined();
    const runtime = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'RecursiveNullableEnvelope' },
      arktype: Envelope,
    });
    expect(runtime.emitJsonSchema()).toMatchObject({
      ok: true,
      value: { schema: { type: 'object', properties: { subject: { nullable: true }, tree: { $ref: expect.any(String) } } } },
    });
    expect(runtime.validate({ tree: { subject: { id: 'root' }, children: [] }, subject: null }).ok).toBe(true);
    expect(runtime.validate({ tree: { subject: { id: 'root' }, children: [{ subject: { id: 'child' }, children: [] }] }, subject: { id: 'selected' } }).ok).toBe(true);
    expect(runtime.validate({ tree: { subject: { id: 'root' }, children: [{ subject: { id: 7 }, children: [] }] }, subject: null }).ok).toBe(false);
  });

  it('covers adjacent recursive and nullable schema combinations in one emission batch', () => {
    const emission = <TValue, TScope extends object>(schema: import('arktype').Type<TValue, TScope>) =>
      () => emitArkTypeStructuralJsonSchema(schema);
    const cases = [
      { root: 'Tree', emit: emission(scope({ Tree: { children: 'Tree[]' } }).export().Tree) },
      { root: 'Envelope/shared', emit: emission(scope({ Subject: { id: 'string' }, Envelope: { left: 'Subject', right: 'Subject' } }).export().Envelope) },
      { root: 'Envelope/nullable', emit: emission(scope({ Subject: { id: 'string' }, Envelope: { subject: 'Subject | null' } }).export().Envelope) },
      { root: 'Envelope/recursive', emit: emission(scope({ Subject: { id: 'string' }, Tree: { subject: 'Subject', children: 'Tree[]' }, Envelope: { tree: 'Tree', subject: 'Subject | null' } }).export().Envelope) },
    ];
    for (const { emit, root } of cases) {
      expect(emit, root).not.toThrow();
      expect(JSON.stringify(emit())).toBe(JSON.stringify(emit()));
    }
  });

  it('recovers a recursive nullable branch when composed with an outer union sibling', () => {
    const schemas = scope({
      Subject: { id: 'string' },
      Tree: { subject: 'Subject', children: 'Tree[]' },
      Envelope: { tree: 'Tree', subject: 'Subject | null' },
      inactive: { status: '"inactive"' },
    }).export();
    const root = schemas.inactive.or(schemas.Envelope);

    const emitted = emitArkTypeStructuralJsonSchema(root);
    expect(emitted).toMatchObject({
      anyOf: [
        { type: 'object', required: ['status'] },
        { type: 'object', properties: { subject: { anyOf: [{ $ref: expect.any(String) }, { type: 'null' }] } } },
      ],
      $defs: expect.any(Object),
    });
    expect(JSON.stringify(emitted)).toBe(JSON.stringify(emitArkTypeStructuralJsonSchema(root)));

    const runtime = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'OuterUnionRecursiveNullableEnvelope' },
      arktype: root,
    });
    expect(runtime.validate({ status: 'inactive' }).ok).toBe(true);
    expect(runtime.validate({ tree: { subject: { id: 'root' }, children: [] }, subject: null }).ok).toBe(true);
    expect(runtime.validate({ tree: { subject: { id: 7 }, children: [] }, subject: null }).ok).toBe(false);
    expect(runtime.validate({ status: 'active' }).ok).toBe(false);
  });

  it('recovers nested recursive nullable definitions inside an intersection union branch', () => {
    const schemas = scope({
      Subject: { id: 'string', label: 'string' },
      Node: { subject: 'Subject', children: 'Node[]', selected: 'Subject | null' },
      Result: { root: 'Node', history: 'Node[]', note: 'string | null' },
      ready: { status: '"ready"', result: 'Result', warnings: 'string[]' },
      rejected: { status: '"rejected"', reason: 'string' },
    }).export();
    const root = schemas.ready.or(schemas.rejected);

    const emitted = emitArkTypeStructuralJsonSchema(root);
    expect(emitted.anyOf).toHaveLength(2);
    expect(JSON.stringify(emitted)).toBe(JSON.stringify(emitArkTypeStructuralJsonSchema(root)));

    const runtime = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'NestedIntersectionUnion' },
      arktype: root,
    });
    expect(runtime.validate({ status: 'rejected', reason: 'blocked' }).ok).toBe(true);
    expect(runtime.validate({
      status: 'ready',
      warnings: [],
      result: { root: { subject: { id: 'root', label: 'Root' }, children: [], selected: null }, history: [], note: null },
    }).ok).toBe(true);
    expect(runtime.validate({
      status: 'ready',
      warnings: [],
      result: { root: { subject: { id: 7, label: 'Root' }, children: [], selected: null }, history: [], note: null },
    }).ok).toBe(false);
  });

  it('preserves fixed tuple boundaries when structural recovery is required', () => {
    const schema = arkType(['string', 'number']);
    const { $schema: _schema, ...original } = schema.toJsonSchema();
    Object.defineProperty(schema, 'toJsonSchema', { value: () => { throw new Error('forced tuple fallback'); } });

    expect(emitArkTypeStructuralJsonSchema(schema)).toEqual(original);
  });

  it('preserves variadic tuple boundaries when structural recovery is required', () => {
    const schema = arkType(['string', '...', 'number[]']);
    const { $schema: _schema, ...original } = schema.toJsonSchema();
    Object.defineProperty(schema, 'toJsonSchema', { value: () => { throw new Error('forced variadic fallback'); } });

    expect(emitArkTypeStructuralJsonSchema(schema)).toEqual(original);
  });

  it('validates emitted tuple schemas (prefixItems with items false or a rest schema)', () => {
    const fixed = emitArkTypeStructuralJsonSchema(arkType({ kinds: arkType(['"set"', '"series"']).or('"node"[]') }));
    const fixedRuntime = toRuntimeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'TupleInput' }, schema: fixed });
    expect(fixedRuntime.validate({ kinds: ['set', 'series'] }).ok).toBe(true);
    expect(fixedRuntime.validate({ kinds: ['node', 'node'] }).ok).toBe(true);
    expect(fixedRuntime.validate({ kinds: ['series', 'set'] }).ok).toBe(false);
    expect(fixedRuntime.validate({ kinds: ['set', 'series', 'set'] }).ok).toBe(false);
    expect(fixedRuntime.validate({ kinds: ['set'] }).ok).toBe(false);

    const variadic = emitArkTypeStructuralJsonSchema(arkType(['string', '...', 'number[]']));
    const variadicRuntime = toRuntimeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'VariadicTuple' }, schema: variadic });
    expect(variadicRuntime.validate(['a']).ok).toBe(true);
    expect(variadicRuntime.validate(['a', 1, 2]).ok).toBe(true);
    expect(variadicRuntime.validate(['a', 1, 'b']).ok).toBe(false);
    expect(variadicRuntime.validate([1]).ok).toBe(false);
  });

  it('validates an ArkType input whose optional field is a union of fixed tuples', () => {
    const ordered = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'NeutralOrderedPair' },
      arktype: arkType({ 'pair?': arkType.or(arkType(["'left'"]), arkType(["'left'", "'right'"]), arkType(["'right'", "'left'"])), '+': 'reject' }),
    });
    expect(ordered.validate({ pair: ['left'] })).toMatchObject({ ok: true });
    expect(ordered.validate({ pair: ['right', 'left'] })).toMatchObject({ ok: true });
    expect(ordered.validate({})).toMatchObject({ ok: true });
    expect(ordered.validate({ pair: ['right'] })).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    expect(ordered.validate({ pair: ['left', 'right', 'left'] })).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    expect(ordered.emitJsonSchema()).toMatchObject({ ok: true, value: { diagnostics: [] } });
  });

  it('covers outer-union branch order, discriminated siblings, nullable roots, and fail-closed morphs', () => {
    const schemas = scope({
      Subject: { id: 'string' },
      Tree: { subject: 'Subject', children: 'Tree[]' },
      Envelope: { tree: 'Tree', subject: 'Subject | null' },
      inactive: { status: '"inactive"' },
      ready: { status: '"ready"', tag: 'string' },
    }).export();
    const check = <T extends object, TScope extends object>(name: string, root: import('arktype').Type<T, TScope>, valid: JsonValue) => {
      const emitted = emitArkTypeStructuralJsonSchema(root);
      expect(emitted, name).toBeDefined();
      expect(JSON.stringify(emitted), name).toBe(JSON.stringify(emitArkTypeStructuralJsonSchema(root)));
      const runtime = toRuntimeSchema({ kind: 'arktype', ref: { kind: 'arktype', exportName: `OuterUnion_${name}` }, arktype: root });
      expect(runtime.validate(valid).ok, name).toBe(true);
      expect(runtime.validate({ status: 'invalid' }).ok, name).toBe(false);
    };
    check('plain-forward', schemas.inactive.or(schemas.Envelope), { status: 'inactive' });
    check('plain-reverse', schemas.Envelope.or(schemas.inactive), { status: 'inactive' });
    check('discriminated', schemas.inactive.or(schemas.ready), { status: 'ready', tag: 'active' });
    const nullable = schemas.inactive.or(schemas.Envelope.or('null'));
    const emittedNullable = emitArkTypeStructuralJsonSchema(nullable);
    expect(JSON.stringify(emittedNullable)).toBe(JSON.stringify(emitArkTypeStructuralJsonSchema(nullable)));
    const nullableRuntime = toRuntimeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'OuterUnion_nullable-branch' }, schema: emittedNullable });
    expect(nullableRuntime.validate(null).ok).toBe(true);
    expect(nullableRuntime.validate({ status: 'invalid' }).ok).toBe(false);

    const unsupported = schemas.inactive.or(arkType({ status: '"active"' }).pipe((value) => ({ status: value.status })));
    expect(() => emitArkTypeStructuralJsonSchema(unsupported)).toThrow();
  });

  it('recursively lowers draft-2020 definitions into the supported Draft-7 subset', () => {
    const arktypeLike = {
      toJsonSchema: () => ({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        $defs: {
          State: {
            type: 'object',
            properties: {
              phase: { const: 'ready' },
              detail: {
                anyOf: [{ type: 'string' }, { type: 'null' }],
              },
            },
          },
        },
        properties: {
          state: { $ref: '#/$defs/State' },
        },
      }),
    } as never;
    const runtime = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'DefinitionFixture' },
      arktype: arktypeLike,
    });

    expect(runtime.emitJsonSchema()).toMatchObject({
      ok: true,
      value: {
        schema: {
          $defs: {
            State: {
              properties: {
                phase: { enum: ['ready'] },
                detail: { type: 'string', nullable: true },
              },
            },
          },
        },
      },
    });
  });

  it('validates recursive local references, composed null, escaped pointers, and explicit undefined', () => {
    const schema = toRuntimeSchema<{ readonly payload: unknown; readonly maybeCount: number | null; readonly label: string }>({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'RecursiveJsonValue' },
      schema: {
        $ref: '#/$defs/root',
        $defs: {
          root: {
            type: 'object',
            required: ['label', 'maybeCount', 'payload'],
            properties: {
              label: { $ref: '#/$defs/a~1b~0c', minLength: 3 },
              maybeCount: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'null' }] },
              payload: { $ref: '#/$defs/json' },
            },
          },
          'a/b~c': { type: 'string' },
          json: {
            anyOf: [
              { type: 'null' },
              { type: 'boolean' },
              { type: 'number' },
              { type: 'string' },
              { type: 'array', items: { $ref: '#/$defs/json' } },
              { type: 'object', additionalProperties: { $ref: '#/$defs/json' } },
            ],
          },
        },
      },
    });

    expect(schema.validate({
      label: 'valid',
      maybeCount: null,
      payload: [1, { nested: ['value', null] }],
    }).ok).toBe(true);
    expect(schema.validate({ label: 'no', maybeCount: 1, payload: [] }).ok).toBe(false);
    expect(schema.validate({ label: 'valid', maybeCount: -1, payload: [] }).ok).toBe(false);
    expect(schema.validate({ label: 'valid', maybeCount: 1, payload: [undefined] } as never).ok).toBe(false);
    expect(schema.validate({ label: 'valid', maybeCount: 1, payload: [new Date()] } as never).ok).toBe(false);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(schema.validate({ label: 'valid', maybeCount: 1, payload: cyclic } as never).ok).toBe(false);
    const emitted = schema.emitJsonSchema();
    expect(emitted.ok).toBe(true);
    if (emitted.ok) expect(emitted.value.diagnostics).toEqual([]);
  });

  it('fails closed for unresolved and non-descending circular local references', () => {
    const unresolved = toRuntimeSchema<{ readonly value: string }>({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'UnresolvedReference' },
      schema: { type: 'object', properties: { value: { $ref: '#/$defs/missing' } } },
    });
    const unresolvedResult = unresolved.validate({ value: 'hello' });
    expect(unresolvedResult.ok).toBe(false);
    if (!unresolvedResult.ok) expect(unresolvedResult.error.code).toBe('SCHEMA_UNSUPPORTED');

    const circular = toRuntimeSchema<{ readonly value: string }>({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'CircularReference' },
      schema: {
        $ref: '#/$defs/loop',
        $defs: { loop: { $ref: '#/$defs/loop' } },
      },
    });
    const circularResult = circular.validate({ value: 'hello' });
    expect(circularResult.ok).toBe(false);
    if (!circularResult.ok) {
      expect(circularResult.error.message).toContain('circular JSON Schema reference');
    }
  });
  it('validates supported ArkType optional, enum, nullable, literal, array, map, and nested object shapes', () => {
    const schema = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'ArkParitySpec' },
      arktype: arkType({
        sourceUrl: 'string',
        priority: "'low' | 'normal' | 'high'",
        enabled: 'true',
        weight: 'number | null',
        message: 'string?',
        formats: 'string[]',
        labels: 'Record<string, string>',
        settings: {
          enabled: 'boolean',
          weight: 'number?',
        },
      }),
    });

    expect(
      schema.validate({
        sourceUrl: 's3://bucket/hero.png',
        priority: 'normal',
        enabled: true,
        weight: null,
        formats: ['webp'],
        labels: { env: 'prod' },
        settings: { enabled: true },
      }).ok
    ).toBe(true);

    const invalidEnum = schema.validate({
      sourceUrl: 's3://bucket/hero.png',
      priority: 'urgent',
      enabled: true,
      weight: 2,
      formats: ['webp'],
      labels: { env: 'prod' },
      settings: { enabled: true },
    });
    expect(invalidEnum.ok).toBe(false);
    if (!invalidEnum.ok) {
      expect(invalidEnum.error.code).toBe('SCHEMA_INVALID');
    }

    const openApi = schema.emitOpenApiSchema();
    expect(openApi.ok).toBe(true);
    if (openApi.ok) {
      expect(openApi.value.schema).toMatchObject({
        type: 'object',
        required: ['enabled', 'formats', 'labels', 'priority', 'settings', 'sourceUrl', 'weight'],
        properties: {
          priority: { enum: ['high', 'low', 'normal'] },
          enabled: { type: 'boolean', enum: [true] },
          weight: { type: 'number', nullable: true },
          formats: { type: 'array', items: { type: 'string' } },
          labels: { type: 'object', additionalProperties: { type: 'string' } },
          settings: {
            type: 'object',
            required: ['enabled'],
            properties: {
              enabled: { type: 'boolean' },
              weight: { type: 'number' },
            },
          },
        },
      });
      expect(openApi.value.diagnostics).toEqual([]);
    }
  });

  it('validates ArkType unions through the same structural runtime boundary', () => {
    const mixedUnion = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'MixedUnionArkSpec' },
      arktype: arkType({ value: 'string | number' }),
    });

    expect(mixedUnion.validate({ value: 'hero' }).ok).toBe(true);
    expect(mixedUnion.validate({ value: 42 }).ok).toBe(true);
    expect(mixedUnion.validate({ value: false }).ok).toBe(false);
  });

  it('does not erase malformed ArkType-emitted property schemas before diagnostics', () => {
    const schema = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'MalformedArkSpec' },
      // typecast: this fixture intentionally simulates a malformed ArkType emitter that cannot be expressed by the public Type type.
      arktype: {
        toJsonSchema: () => ({
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: {
            name: true,
          },
        }),
      } as never,
    });

    const validation = schema.validate({ name: 'hero' });

    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.error.code).toBe('SCHEMA_UNSUPPORTED');
      expect(validation.error.message).toContain('$.properties must be an object whose values are schemas');
    }
  });

  it('fails closed instead of calling non-callable ArkType adapters during validation', () => {
    const schema = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'EmitterOnlyArkSpec' },
      // typecast: this fixture intentionally simulates a JSON-Schema-only ArkType-like object to prove validation does not call it.
      arktype: {
        toJsonSchema: () => ({
          type: 'object',
          properties: {
            name: { type: 'string' },
          },
          required: ['name'],
        }),
      } as never,
    });

    const validation = schema.validate({ name: 'hero' });

    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.error.code).toBe('SCHEMA_UNSUPPORTED');
      expect(validation.error.message).toContain('runtime validation');
    }
  });

  it('validates schema-valued additionalProperties as maps', () => {
    const schema = toRuntimeSchema(mapSpecSchema);

    expect(schema.validate({ labels: { env: 'prod' }, settings: { primary: { enabled: true, weight: null } } }).ok).toBe(true);

    const invalidLabel = schema.validate({ labels: { env: 1 } });
    expect(invalidLabel.ok).toBe(false);
    if (!invalidLabel.ok) {
      expect(invalidLabel.error.message).toContain('$.labels.env must be string');
    }

    const invalidSetting = schema.validate({ labels: { env: 'prod' }, settings: { primary: { enabled: true, extra: 'nope' } } });
    expect(invalidSetting.ok).toBe(false);
    if (!invalidSetting.ok) {
      expect(invalidSetting.error.message).toContain('$.settings.primary.extra is not allowed');
    }
  });

  it('preserves ArkType string refinements when normalized JSON Schema is dispatched at runtime', () => {
    const schema = toRuntimeSchema<{ readonly id: string }>({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'UuidRow' },
      schema: {
        type: 'object',
        properties: { id: { type: 'string', pattern: '^[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}$' } },
        required: ['id'],
      },
    });

    expect(schema.validate({ id: '10000000-0000-0000-0000-000000000001' }).ok).toBe(true);
    const invalid = schema.validate({ id: 'not-a-uuid' });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.message).toContain('must match pattern');
  });

  it('validates compiler-emitted UUID and RFC 3339 formats through nested JSON Schema branches', () => {
    const schema = toRuntimeSchema<{
      readonly requestId: string;
      readonly metadata: { readonly admittedAt: string };
    }>({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'FormattedWorkflowAdmission' },
      schema: {
        type: 'object',
        required: ['metadata', 'requestId'],
        properties: {
          requestId: {
            description: 'a UUID',
            format: 'uuid',
            anyOf: [
              { type: 'string', format: 'uuid', pattern: '[\\da-f]{8}-[\\da-f]{4}-[1-8][\\da-f]{3}-[89ab][\\da-f]{3}-[\\da-f]{12}' },
              { type: 'string', format: 'uuid', enum: ['00000000-0000-0000-0000-000000000000'] },
              { type: 'string', format: 'uuid', enum: ['ffffffff-ffff-ffff-ffff-ffffffffffff'] },
            ],
          },
          metadata: {
            type: 'object',
            required: ['admittedAt'],
            properties: {
              admittedAt: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
    });

    expect(schema.validate({
      requestId: '6430855f-9bdd-4a38-aaf9-5be6c9c0bc2e',
      metadata: { admittedAt: '2026-08-30T06:00:37.384Z' },
    }).ok).toBe(true);
    expect(schema.validate({
      requestId: 'not-a-uuid',
      metadata: { admittedAt: '2026-08-30T06:00:37.384Z' },
    }).ok).toBe(false);
    expect(schema.validate({
      requestId: '6430855f-9bdd-4a38-aaf9-5be6c9c0bc2e',
      metadata: { admittedAt: '2026-02-31T06:00:37Z' },
    }).ok).toBe(false);
  });

  it('fails closed on JSON Schema formats without a runtime-equivalent validator', () => {
    const schema = toRuntimeSchema<{ readonly value: string }>({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'UnsupportedFormat' },
      schema: {
        type: 'object',
        required: ['value'],
        properties: { value: { type: 'string', format: 'custom-identifier' } },
      },
    });

    const result = schema.validate({ value: 'apparently-valid' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('SCHEMA_UNSUPPORTED');
      expect(result.error.message).toContain('custom-identifier');
    }
  });

  it('normalizes compiler-emitted nullable shapes and enforces scalar and collection bounds', () => {
    const schema = toRuntimeSchema<{ readonly limit: number; readonly label: string; readonly tags: readonly string[]; readonly optional: string | null }>({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'GeneratedBoundedQuery' },
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        required: ['label', 'limit', 'optional', 'tags'],
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          label: { type: 'string', minLength: 2, maxLength: 8 },
          tags: { type: 'array', minItems: 1, maxItems: 2, uniqueItems: true, items: { type: 'string' } },
          optional: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        },
      },
    });

    expect(schema.validate({ limit: 20, label: 'chirp', tags: ['live'], optional: null }).ok).toBe(true);
    for (const value of [
      { limit: 0, label: 'chirp', tags: ['live'], optional: null },
      { limit: 20, label: 'x', tags: ['live'], optional: null },
      { limit: 20, label: 'chirp', tags: ['live', 'live'], optional: null },
    ]) expect(schema.validate(value).ok).toBe(false);

    const emitted = schema.emitJsonSchema();
    expect(emitted.ok).toBe(true);
    if (emitted.ok) expect(emitted.value.schema).toMatchObject({
      properties: { optional: { type: 'string', nullable: true } },
    });
  });

  it('validates composition recursively inside maps and preserves exact oneOf semantics', () => {
    const schema = toRuntimeSchema<MapSpec>({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'ComposedMapSpec' },
      schema: {
        type: 'object',
        properties: {
          labels: {
            type: 'object',
            additionalProperties: {
              oneOf: [{ type: 'string' }, { type: 'integer' }],
            },
          },
        },
      },
    });

    expect(schema.validate({ labels: { env: 'prod', replicas: 3 } }).ok).toBe(true);
    expect(schema.validate({ labels: { enabled: true } }).ok).toBe(false);
  });

  it('validates discriminated anyOf results plus allOf and not constraints', () => {
    const schema = toRuntimeSchema({
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', exportName: 'DiscriminatedResult' },
      schema: {
        anyOf: [
          {
            type: 'object',
            required: ['registered', 'id', 'handle'],
            properties: {
              registered: { enum: [true] },
              id: { type: 'string' },
              handle: { type: 'string' },
            },
          },
          {
            type: 'object',
            required: ['registered', 'id'],
            properties: {
              registered: { enum: [false] },
              id: { type: 'string' },
            },
          },
        ],
        allOf: [{ not: { type: 'object', required: ['secret'] } }],
      },
    });

    expect(schema.validate({ registered: true, id: 'account-1', handle: 'ada' }).ok).toBe(true);
    expect(schema.validate({ registered: false, id: 'account-2' }).ok).toBe(true);
    expect(schema.validate({ registered: true, id: 'account-3' }).ok).toBe(false);
    expect(schema.validate({ registered: false, id: 'account-4', secret: 'hidden' }).ok).toBe(false);
  });
});
