import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-discovery.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

describe('optional chaining and guarded property hoisting in callback discovery', () => {
  it('omits Node runtime globals (process, Buffer) and preserves optional chaining for guarded property accesses', () => {
    const source = `
import { type } from 'arktype';
import { app } from '@archimancy/archimancy';

const runtimeOptions: { endpoint?: string; nested?: { label?: string } } = {};
const optionalHelper: { run?: (value: string) => string } = {};

export const SyncWorkflow = app('neutral-optional-chain-app').workflow(
  'sync',
  type({ id: 'string' }),
  async (input) => {
    const fromEnv = process.env.NEUTRAL_ENDPOINT?.trim()
      ? process.env.NEUTRAL_ENDPOINT.trim()
      : 'default-env';
    const fromBuffer = Buffer.from(fromEnv).toString('utf8');
    const fromOptions = runtimeOptions.endpoint?.trim()
      ? runtimeOptions.endpoint.trim()
      : 'default-option';
    const fromNested = runtimeOptions.nested ? runtimeOptions.nested.label?.trim() : undefined;
    const formatted = optionalHelper.run?.(fromBuffer);
    await RecordModel.create({ id: input.id, endpoint: fromOptions, label: fromNested ?? formatted ?? '' });
  },
);
`;

    const instrumented = instrumentApplicationCallbackRegistrations(
      source,
      '/workspace/src/sync.ts',
    );

    expect(instrumented).not.toContain('identifier: "process.env.NEUTRAL_ENDPOINT.trim"');
    expect(instrumented).not.toContain('identifier: "process.env.NEUTRAL_ENDPOINT?.trim"');
    expect(instrumented).not.toContain('value: process.env.NEUTRAL_ENDPOINT');
    expect(instrumented).not.toContain('identifier: "Buffer.from"');
    expect(instrumented).not.toContain('value: Buffer.from');
    expect(instrumented).toContain('value: runtimeOptions?.endpoint?.trim');
    expect(instrumented).not.toContain('value: runtimeOptions.endpoint.trim');
    expect(instrumented).not.toContain('__generatedCalls: [runtimeOptions.endpoint.trim');
    expect(instrumented).toContain('value: optionalHelper?.run');
    expect(instrumented).toContain('value: RecordModel.create');
  });

  it('discovers workflow exports without throwing TypeError when process.env or nullable module properties are unset', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-opt-chain-hoist-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const entrypoint = join(dir, 'app.ts');
    const unsetEnvVar = 'ARCHIMANCY_NEUTRAL_OPTIONAL_CHAIN_UNSET_VAR';
    const previousValue = process.env[unsetEnvVar];
    delete process.env[unsetEnvVar];
    cleanups.push(async () => {
      if (previousValue === undefined) delete process.env[unsetEnvVar];
      else process.env[unsetEnvVar] = previousValue;
    });

    await writeFile(
      entrypoint,
      `
import { type } from 'arktype';
import { app } from '@archimancy/archimancy';

const application = app('neutral-optional-chain-discovery');
const nullableConfig: { endpoint?: string; format?: (value: string) => string } = {};

function readEnvFallback(): string {
  return process.env.${unsetEnvVar}?.trim()
    ? process.env.${unsetEnvVar}.trim()
    : 'https://example.invalid';
}

const api = application.http('edge');
export const ReadEndpointRoute = api.post(
  'read-endpoint',
  '/endpoint',
  {
    input: type({ value: 'string' }),
    output: type({ value: 'string' }),
  },
  async ({ input }) => {
    const envEndpoint = process.env.${unsetEnvVar}?.trim()
      ? process.env.${unsetEnvVar}.trim()
      : readEnvFallback();
    const configuredEndpoint = nullableConfig.endpoint?.trim()
      ? nullableConfig.endpoint.trim()
      : envEndpoint;
    const formatted = nullableConfig.format?.(configuredEndpoint) ?? configuredEndpoint;
    return { value: input.value + ':' + formatted };
  },
);

export const NormalizeWorkflow = application.workflow(
  'normalize.v1',
  {
    input: type({ value: 'string' }),
    output: type({ value: 'string' }),
  },
  async (input) => {
    const configuredEndpoint = nullableConfig.endpoint?.trim()
      ? nullableConfig.endpoint.trim()
      : 'https://example.invalid';
    const formatted = nullableConfig.format?.(configuredEndpoint) ?? configuredEndpoint;
    return { value: input.value + ':' + formatted };
  },
);

export const neutralApp = application;
`,
      'utf8',
    );

    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'neutralApp');
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;

    expect(
      discovered.value.graph.nodes.some(
        (node) => node.kind === 'workflow' && node.name === 'normalize.v1',
      ),
    ).toBe(true);
  }, 30_000);
});
