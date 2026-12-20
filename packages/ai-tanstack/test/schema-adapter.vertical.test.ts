// typecast-file-boundary: test fixtures construct minimal TanStack text adapters to observe provider JSON Schema output and runtime validation.
import { createApplicationMutationOperation } from '@archimancy/client';
import type { ApplicationOperationId } from '@archimancy/core';
import { convertSchemaToJsonSchema, EventType, toolDefinition } from '@tanstack/ai';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import {
  ArchimancyTanStackAgent,
  adaptApplicationTanStackSchema,
  asTool,
  sanitizeApplicationTanStackJsonSchema,
} from '../src/index.js';

describe('@archimancy/ai-tanstack ArkType .narrow fallback and strict JSON Schema sanitizer (#34)', () => {
  it('adapts ArkType .narrow(...) schemas into valid draft-07 JSON Schema while preserving runtime predicate validation', async () => {
    const NarrowReport = type({
      summary: 'string >= 3',
      tags: 'string[] >= 1',
      score: '0 <= number <= 100',
    }).narrow((value, ctx) => {
      if (value.tags.includes('forbidden')) {
        return ctx.reject('tags must not contain forbidden');
      }
      return true;
    });

    // Confirm raw ArkType .narrow fails TanStack's default convertSchemaToJsonSchema.
    expect(() => convertSchemaToJsonSchema(NarrowReport)).toThrow(/predicate/u);

    const adapted = adaptApplicationTanStackSchema(NarrowReport);
    const jsonSchema = convertSchemaToJsonSchema(adapted);
    expect(jsonSchema).toMatchObject({
      type: 'object',
      properties: {
        summary: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        score: { type: 'number' },
      },
      required: ['score', 'summary', 'tags'],
    });
    // Strict-mode-unsupported constraint keywords are stripped and folded into description hints.
    const properties = jsonSchema?.properties as Record<string, Record<string, unknown>>;
    expect(properties.tags).not.toHaveProperty('minItems');
    expect(String(properties.tags?.description)).toContain('minItems=1');
    expect(properties.summary).not.toHaveProperty('minLength');
    expect(String(properties.summary?.description)).toContain('minLength=3');
    expect(properties.score).not.toHaveProperty('minimum');
    expect(properties.score).not.toHaveProperty('maximum');
    expect(String(properties.score?.description)).toContain('minimum=0');
    expect(String(properties.score?.description)).toContain('maximum=100');

    // Original .narrow(...) predicate is STILL enforced on runtime validation.
    const rejected = adapted['~standard'].validate({
      summary: 'Valid summary',
      tags: ['forbidden'],
      score: 80,
    });
    expect('issues' in rejected && rejected.issues).toBeTruthy();

    const accepted = adapted['~standard'].validate({
      summary: 'Valid summary',
      tags: ['verified'],
      score: 80,
    });
    expect('value' in accepted ? accepted.value : undefined).toEqual({
      summary: 'Valid summary',
      tags: ['verified'],
      score: 80,
    });
  });

  it('transparently adapts outputSchema and tool schemas inside ArchimancyTanStackAgent', async () => {
    const NarrowOutput = type({
      verdict: '"approved" | "rejected"',
      reasons: 'string[] >= 1',
    }).narrow((value, ctx) => (
      value.verdict === 'rejected' && value.reasons.length === 0
        ? ctx.reject('rejected verdict requires at least one reason')
        : true
    ));
    const NarrowToolInput = type({
      query: 'string >= 2',
      filters: 'string[] >= 1',
    }).narrow((value, ctx) => (
      value.query.trim().length > 0 ? true : ctx.reject('query must not be blank')
    ));
    const searchTool = toolDefinition({
      name: 'neutral_search',
      description: 'Search neutral records',
      inputSchema: NarrowToolInput,
    }).server(async () => ({ items: [] }));

    let seenOutputSchema: unknown;
    let seenToolSchemas: unknown[] = [];
    const adapter = {
      kind: 'text' as const,
      name: 'neutral-fixture',
      model: 'neutral-model',
      provider: 'neutral-provider',
      '~types': undefined as never,
      async *chatStream(options: { readonly tools?: readonly { readonly inputSchema?: unknown }[] }) {
        seenToolSchemas = (options.tools ?? []).map((tool) => tool.inputSchema);
        yield {
          type: EventType.RUN_FINISHED,
          runId: 'run-narrow-1',
          threadId: 'thread-narrow-1',
          model: 'neutral-model',
          timestamp: 1,
          finishReason: 'stop',
          usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 },
        };
      },
      async structuredOutput(options: { readonly outputSchema: unknown }) {
        seenOutputSchema = options.outputSchema;
        return {
          data: { verdict: 'approved', reasons: ['meets threshold'] },
          rawText: '{"verdict":"approved","reasons":["meets threshold"]}',
          usage: { promptTokens: 2, completionTokens: 1, totalTokens: 3 },
        };
      },
    } as never;

    const result = await ArchimancyTanStackAgent({
      adapter,
      messages: [{ role: 'user', content: 'evaluate' }],
      tools: [searchTool],
      outputSchema: NarrowOutput,
      context: {
        archimancy: { persistenceMiddleware: { name: 'fixture-persistence' } },
      },
    });

    expect(result).toEqual({ verdict: 'approved', reasons: ['meets threshold'] });
    expect(seenOutputSchema).toMatchObject({
      type: 'object',
      properties: {
        verdict: { enum: ['approved', 'rejected'] },
        reasons: { type: 'array', items: { type: 'string' } },
      },
      required: ['reasons', 'verdict'],
    });
    expect(
      (seenOutputSchema as { properties?: { reasons?: Record<string, unknown> } }).properties?.reasons,
    ).not.toHaveProperty('minItems');
    expect(seenToolSchemas).toHaveLength(1);
    expect(
      (seenToolSchemas[0] as { properties?: { filters?: Record<string, unknown> } }).properties?.filters,
    ).not.toHaveProperty('minItems');
  });

  it('transparently adapts .narrow(...) schemas in asTool while preserving original schema identity otherwise', () => {
    const NarrowInput = type({ code: 'string >= 2' }).narrow((value) => value.code !== 'xx');
    const PlainOutput = type({ accepted: 'boolean' });
    const narrowOp = createApplicationMutationOperation(
      {
        apiVersion: 'archimancy.operation/v1alpha1',
        kind: 'applicationOperation',
        id: 'archimancy://Item/verify@v1' as ApplicationOperationId,
        model: 'Item',
        name: 'verify',
        operation: 'custom',
        transport: 'command',
        version: 'v1',
      },
      async () => ({ accepted: true }),
      { input: NarrowInput, output: PlainOutput },
    );

    const tool = asTool(narrowOp);
    expect(tool.outputSchema).toBe(PlainOutput);
    expect(tool.inputSchema).not.toBe(NarrowInput);
    expect(convertSchemaToJsonSchema(tool.inputSchema)).toMatchObject({
      type: 'object',
      properties: { code: { type: 'string' } },
      required: ['code'],
    });
  });

  it('recursively sanitizes nested JSON Schema nodes without mutating the source object', () => {
    const original = {
      type: 'object',
      minProperties: 1,
      properties: {
        items: {
          type: 'array',
          description: 'Selected items',
          minItems: 1,
          maxItems: 5,
          uniqueItems: true,
          items: { type: 'string', minLength: 2, maxLength: 32 },
        },
        variant: {
          anyOf: [
            { type: 'number', minimum: 1, maximum: 10 },
            { type: 'null' },
          ],
        },
      },
      $defs: {
        Tag: { type: 'string', minLength: 1 },
      },
    };
    const snapshot = structuredClone(original);
    const sanitized = sanitizeApplicationTanStackJsonSchema(original);

    expect(original).toEqual(snapshot);
    expect(sanitized).not.toHaveProperty('minProperties');
    expect(String(sanitized.description)).toContain('minProperties=1');
    const items = (sanitized.properties as Record<string, Record<string, unknown>>).items;
    if (!items) throw new Error('Expected sanitized items property.');
    expect(items).not.toHaveProperty('minItems');
    expect(items).not.toHaveProperty('maxItems');
    expect(items).not.toHaveProperty('uniqueItems');
    expect(String(items.description)).toContain('Selected items');
    expect(String(items.description)).toContain('minItems=1');
    expect(String(items.description)).toContain('maxItems=5');
    expect(String(items.description)).toContain('uniqueItems=true');
    const itemSchema = items.items as Record<string, unknown>;
    expect(itemSchema).not.toHaveProperty('minLength');
    expect(itemSchema).not.toHaveProperty('maxLength');
    const variantAnyOf = ((sanitized.properties as Record<string, Record<string, unknown>>).variant?.anyOf ?? []) as Record<string, unknown>[];
    expect(variantAnyOf[0]).not.toHaveProperty('minimum');
    expect(variantAnyOf[0]).not.toHaveProperty('maximum');
    const defsTag = (sanitized.$defs as Record<string, Record<string, unknown>>).Tag;
    if (!defsTag) throw new Error('Expected sanitized $defs.Tag.');
    expect(defsTag).not.toHaveProperty('minLength');
  });
});
