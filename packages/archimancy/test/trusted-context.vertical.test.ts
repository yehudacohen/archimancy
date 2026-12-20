import { trustedContext, validateTrustedContextValue } from '@archimancy/archimancy';
import { scope, type } from 'arktype';
import { describe, expect, test } from 'vitest';

describe('trusted context runtime validation', () => {
  test('uses the live ArkType schema at the authoring boundary', () => {
    const OrganizationId = trustedContext('organizationId', { schema: type('string') });

    expect(validateTrustedContextValue(OrganizationId, 'organization-1')).toBe('organization-1');
    expect(() => validateTrustedContextValue(OrganizationId, 42)).toThrow(/failed runtime validation/i);
  });

  test('uses the portable JSON Schema after managed-closure serialization', () => {
    const OrganizationId = trustedContext('organizationId', { schema: type('string') });
    // typecast: this fixture deliberately models the compiler's schema-only serialized trusted-context shape.
    const serialized = {
      ...OrganizationId,
      schema: undefined,
    } as unknown as typeof OrganizationId;

    expect(validateTrustedContextValue(serialized, 'organization-1')).toBe('organization-1');
    expect(() => validateTrustedContextValue(serialized, 42)).toThrow(/failed runtime validation/i);
  });

  test('keeps a real narrowed ArkType predicate in addition to the frozen structural contract', () => {
    const Scope = trustedContext('scope', { schema: type('string').narrow(value => value.startsWith('scope-')) });
    expect(validateTrustedContextValue(Scope, 'scope-1')).toBe('scope-1');
    expect(() => validateTrustedContextValue(Scope, 'foreign-1')).toThrow(/failed runtime validation/i);
    expect(() => validateTrustedContextValue(Scope, 42)).toThrow(/failed runtime validation/i);
  });

  test('checks callable output against the frozen portable contract as well as its input', () => {
    const actual = type('string');
    const parser = new Proxy(actual, { apply: () => 42 });
    const Scope = trustedContext('scope', { schema: parser });
    expect(() => validateTrustedContextValue(Scope, 'scope-1')).toThrow(/failed runtime validation/i);
  });

  test('refuses a parser that substitutes another valid admitted scope while a managed closure keeps the original', () => {
    const actual = type('string');
    const parser = new Proxy(actual, { apply: () => 'scope-b' });
    const Scope = trustedContext('scope', { schema: parser });
    // typecast: emulate the separately managed schema-only closure after serialization.
    const managed = { ...Scope, schema: undefined } as unknown as typeof Scope;
    expect(validateTrustedContextValue(managed, 'scope-a')).toBe('scope-a');
    expect(() => validateTrustedContextValue(Scope, 'scope-a')).toThrow(/altered admitted trusted context/i);
  });

  test('preserves the admitted value when a parser returns a canonically equal object', () => {
    const actual = type({ scope: 'string', region: 'string' });
    const parser = new Proxy(actual, {
      apply: (_target, _this, args: unknown[]) => {
        // typecast: adversarial parser fixture receives the declared object shape after portable validation.
        const input = args[0] as { scope: string; region: string };
        return { region: input.region, scope: input.scope };
      },
    });
    const Scope = trustedContext('scope', { schema: parser });
    const admitted = { scope: 'scope-a', region: 'west' };
    expect(validateTrustedContextValue(Scope, admitted)).toEqual(admitted);
    expect(validateTrustedContextValue(Scope, admitted)).not.toBe(admitted);
  });

  test('does not let a parser mutate an admitted object in place before comparison', () => {
    const actual = type({ scope: 'string' });
    const parser = new Proxy(actual, {
      apply: (_target, _this, args: unknown[]) => {
        // typecast: adversarial parser fixture mutates the declared object shape to test isolation.
        const input = args[0] as { scope: string };
        input.scope = 'scope-b';
        return input;
      },
    });
    const Scope = trustedContext('scope', { schema: parser });
    const admitted = { scope: 'scope-a' };
    expect(() => validateTrustedContextValue(Scope, admitted)).toThrow(/altered admitted trusted context/i);
    expect(admitted.scope).toBe('scope-a');
  });

  test('rejects a non-enumerable toJSON that substitutes another admitted scope', () => {
    const Scope = trustedContext('scope', { schema: type({ id: 'string' }) });
    const admitted = { id: 'scope-a' };
    Object.defineProperty(admitted, 'toJSON', { value: () => ({ id: 'scope-b' }) });
    expect(() => validateTrustedContextValue(Scope, admitted)).toThrow(/serialization altered admitted trusted context identity/i);
  });

  test('rejects an own schema-emission method that disagrees with the ArkType parser', () => {
    const actual = type('string');
    Object.defineProperty(actual, 'toJsonSchema', { value: () => ({ type: 'number' }) });
    expect(() => trustedContext('scope', { schema: actual })).toThrow(/differs from its ArkType parser declaration/);
  });

  test('retains the shared ArkType recursive nullable emission recovery', () => {
    const Envelope = scope({
      Subject: { id: 'string' },
      Tree: { subject: 'Subject', children: 'Tree[]' },
      Envelope: { tree: 'Tree', subject: 'Subject | null' },
    }).export().Envelope;
    // typecast: ArkType's exported scope carries a nonempty generic scope parameter, while the public declaration accepts Type<T> with the default empty scope.
    const Context = trustedContext('envelope', { schema: Envelope as never });
    const valid = { tree: { subject: { id: 'root' }, children: [] }, subject: null };
    expect(validateTrustedContextValue(Context, valid)).toEqual(valid);
    expect(() => validateTrustedContextValue(Context, {
      tree: { subject: { id: 42 }, children: [] }, subject: null,
    })).toThrow(/failed runtime validation/i);
  });
});
