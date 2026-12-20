import { scope, type } from 'arktype';
import { expect, it } from 'vitest';
import { stableArkTypeSchemaReferences } from '../src/arktype-schema-reference-identity.js';
import { emitArkTypeStructuralJsonSchema, toRuntimeSchema } from '../src/schema-runtime.js';

const recursive = () => scope({ Node: { label: 'string', 'children?': 'Node[]' } }).export().Node;

it('gives identical recursive wire schemas after unrelated allocations while retaining validation', () => {
  const first = recursive(), before = emitArkTypeStructuralJsonSchema(first);
  for (let index = 0; index < 12; index++) type({ [`padding${index}`]: 'string' });
  const second = recursive(), after = emitArkTypeStructuralJsonSchema(second);
  expect(after).toEqual(before);
  expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  expect(first.allows({ label: 'root', children: [{ label: 'child' }] })).toBe(true);
  expect(second.allows({ label: 'root', children: [{ label: 42 }] })).toBe(false);
  for (const schema of [before, after]) {
    const runtime = toRuntimeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: 'NeutralTree' }, schema });
    expect(runtime.validate({ label: 'root', children: [{ label: 'child' }] }).ok).toBe(true);
    expect(runtime.validate({ label: 'root', children: [{ label: 42 }] }).ok).toBe(false);
  }
  expect(emitArkTypeStructuralJsonSchema(scope({ Node: { label: 'number', 'children?': 'Node[]' } }).export().Node)).not.toEqual(before);
});

it('preserves cycles, pointer tails, root IDs, annotation literals, unreachable definitions and nested resource scopes', () => {
  const schema = {
    $id: 'https://neutral.invalid/tree',
    $ref: '#/$defs/object91',
    examples: [{ $ref: '#/$defs/object91' }],
    $defs: {
      object91: { type: 'object', properties: { child: { $ref: '#/$defs/object91' }, label: { $ref: '#/$defs/value34/properties/text' } } },
      value34: { type: 'object', properties: { text: { type: 'string' } } },
      unused: { const: { $ref: '#/$defs/object91' } },
      resource: { $id: 'https://neutral.invalid/other', $ref: '#/$defs/object91' },
    },
  };
  const result = stableArkTypeSchemaReferences(schema, new Set(['object91', 'value34']));
  expect(result.$id).toBe(schema.$id);
  expect(result.examples).toEqual(schema.examples);
  expect(result.$ref).toBe('#/$defs/archimancyDefinition0');
  expect(result.$defs).toEqual({
    archimancyDefinition0: { type: 'object', properties: { child: { $ref: '#/$defs/archimancyDefinition0' }, label: { $ref: '#/$defs/archimancyDefinition1/properties/text' } } },
    archimancyDefinition1: schema.$defs.value34, unused: schema.$defs.unused, resource: schema.$defs.resource,
  });
  expect(schema.$ref).toBe('#/$defs/object91');
});

it('keeps non-recursive and external-reference schemas unchanged and does not collide with unreachable names', () => {
  const plain = { type: 'object', properties: { literal: { const: { $ref: '#/$defs/private' } } } };
  expect(stableArkTypeSchemaReferences(plain, new Set())).toBe(plain);
  const external = { $ref: 'https://neutral.invalid/other', $defs: { unused: { type: 'string' } } };
  expect(stableArkTypeSchemaReferences(external, new Set())).toBe(external);
  const result = stableArkTypeSchemaReferences({ $ref: '#/definitions/object23', definitions: {
    object23: { type: 'string' }, archimancyDefinition0: { type: 'number' },
  } }, new Set(['object23']));
  expect(result.$ref).toBe('#/definitions/archimancyDefinition1');
  expect(result.definitions).toEqual({ archimancyDefinition0: { type: 'number' }, archimancyDefinition1: { type: 'string' } });
});


it('stabilizes unused registry leaves without dropping bodies or guessing unresolved generated cycles', () => {
  const make = (root: string, orphan: string) => ({
    $ref: `#/$defs/${root}`,
    $defs: {
      [orphan]: { type: 'object', properties: { nested: { $ref: `#/$defs/${root}` } }, examples: [{ $ref: '#/$defs/authored-literal' }] },
      [root]: { type: 'string', minLength: 3 },
      authored: { const: 'preserved' },
      disconnected: { $ref: '#/$defs/disconnected' },
    },
  });
  const first = stableArkTypeSchemaReferences(make('type19', 'type21'), new Set(['type19', 'type21', 'disconnected']));
  const second = stableArkTypeSchemaReferences(make('type105', 'type120'), new Set(['type105', 'type120', 'disconnected']));
  expect(second).toEqual(first);
  expect(first.$defs).toEqual({
    archimancyDefinition0: { type: 'string', minLength: 3 },
    archimancyDefinition1: { type: 'object', properties: { nested: { $ref: '#/$defs/archimancyDefinition0' } }, examples: [{ $ref: '#/$defs/authored-literal' }] },
    authored: { const: 'preserved' },
    disconnected: { $ref: '#/$defs/disconnected' },
  });
  const reverse = { ...make('type19', 'type21'), $defs: Object.fromEntries(Object.entries(make('type19', 'type21').$defs).reverse()) };
  expect(stableArkTypeSchemaReferences(reverse, new Set(['type19', 'type21', 'disconnected']))).toEqual(first);
});
