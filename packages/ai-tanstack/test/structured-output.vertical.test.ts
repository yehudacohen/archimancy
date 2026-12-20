// typecast-file-boundary: the provider fixture deliberately observes the
// serialized JSON-schema boundary and returns an untrusted provider result.
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';
import { chat, convertSchemaToJsonSchema, EventType } from '@tanstack/ai';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';

type StrictOutput = { readonly status: 'ok' };

/**
 * A domain-neutral Standard Schema fixture: providers receive the structural
 * view, while the original validator retains a stricter business predicate.
 */
const strictOutputSchema: StandardSchemaV1<unknown, StrictOutput> &
  StandardJSONSchemaV1<unknown, StrictOutput> = {
  '~standard': {
    version: 1,
    vendor: 'archimancy-contract-fixture',
    validate(value) {
      if (
        value
        && typeof value === 'object'
        && Reflect.get(value, 'status') === 'ok'
      ) {
        return { value: value as StrictOutput };
      }
      return {
        issues: [{ message: 'status must be the literal ok', path: [{ key: 'status' }] }],
      };
    },
    jsonSchema: {
      input: () => ({
        type: 'object',
        properties: { status: { type: 'string' } },
        required: ['status'],
        additionalProperties: false,
      }),
      output: () => ({
        type: 'object',
        properties: { status: { type: 'string' } },
        required: ['status'],
        additionalProperties: false,
      }),
    },
  },
};

describe('TanStack structured-output schema boundaries', () => {
  it('sends structural JSON Schema while validating the original stricter Standard Schema', async () => {
    let providerSchema: unknown;
    const adapter = {
      kind: 'text' as const,
      name: 'contract-fixture',
      model: 'contract-model',
      provider: 'contract-provider',
      '~types': undefined as never,
      async *chatStream() {
        yield {
          type: EventType.RUN_FINISHED,
          runId: 'run-schema',
          threadId: 'thread-schema',
          model: 'contract-model',
          timestamp: 1,
          finishReason: 'stop',
          usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 },
        };
      },
      async structuredOutput(options: { readonly outputSchema: unknown }) {
        providerSchema = options.outputSchema;
        // Structurally valid JSON, rejected by the original strict validator.
        return {
          data: { status: 'not-ok' },
          rawText: '{"status":"not-ok"}',
          usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 },
        };
      },
    } as never;

    await expect(chat({
      adapter,
      messages: [{ role: 'user', content: 'return a status' }],
      outputSchema: strictOutputSchema,
    })).rejects.toThrow('status must be the literal ok');

    expect(providerSchema).toEqual({
      type: 'object',
      properties: { status: { type: 'string' } },
      required: ['status'],
      additionalProperties: false,
    });
    expect(providerSchema).not.toHaveProperty('~standard');
  });

  it('fails closed when an unsupported raw ArkType predicate cannot produce JSON Schema', () => {
    const rawPredicate = type({ status: 'string' }).narrow(
      (value) => value.status === 'ok',
    );
    expect(() => convertSchemaToJsonSchema(rawPredicate)).toThrow(/predicate/u);
  });
});
