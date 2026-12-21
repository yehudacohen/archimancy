import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

it('compiles a profile-only AI binding through discovery into the agent artifact', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-profile-entrypoint-'));
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/profile-only-ai-agent.ts', import.meta.url).pathname,
      compositionName: 'profileOnlyAgent', outDir, profile: 'development',
      configuration: { PROFILE_AI_ENDPOINT: 'http://127.0.0.1:8017/v1', PROFILE_AI_MODEL: 'entrypoint-local-model' },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    expect(result.value.artifacts.agentArtifacts).toHaveLength(1);
    const artifact = result.value.artifacts.agentArtifacts[0];
    if (!artifact) throw new Error('Missing agent artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'agent.generated.ts'), 'utf8');
    const literal = source.match(/^const contract = (.+);$/mu)?.[1];
    if (!literal) throw new Error('Missing agent contract');
    const hoisted = [...source.matchAll(/^const __archimancyJson\d+ = .+;$/gmu)].map(match => match[0]).join('\n');
    // typecast: vm evaluation of the compiler-emitted contract literal returns unknown.
    const contract = runInNewContext(`${hoisted}\n(${literal})`) as {
      provider?: {
        provision?: boolean;
        models?: { assistant?: { backends?: Array<{ model?: string; endpoint?: string }> } };
      };
    };
    expect(contract.provider).toMatchObject({ provision: false, models: { assistant: { backends: [{
      model: 'entrypoint-local-model', endpoint: 'http://127.0.0.1:8017/v1',
    }] } } });
    expect(JSON.stringify(artifact.resources)).not.toContain('ARCHIMANCY_AI_GATEWAY_MANAGED_URL');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 60_000);
