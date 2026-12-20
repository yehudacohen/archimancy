import { expect, it, vi } from 'vitest';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';

const lifecycle = vi.hoisted(() => ({ close: vi.fn() }));
vi.mock('@archimancy/deployment-alchemy/local-postgres', async importOriginal => ({
  ...await importOriginal<typeof import('@archimancy/deployment-alchemy/local-postgres')>(),
  createApplicationLocalFixedCapacityHostPreflight: () => ({ check: async () => {}, close: lifecycle.close }),
}));
function issuer() {
  return createApiLocalNativeCompilerIssuer({ operationId: 'neutral-development', application: 'neutral-root',
    entrypoint: '/private/neutral/application.ts', compositionName: 'composition', profile: 'local',
    privateArtifactRoot: '/private/neutral/artifacts', releasedSnapshotRoot: '/private/neutral/snapshot',
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: ['/private/neutral/supervisor.json'] });
}

it('the real issuer close joins a held probe retirement and repeated close returns the same join', async () => {
  let finish: () => void = () => {};
  lifecycle.close.mockReset().mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const owned = issuer(); const close = owned.close(); expect(owned.close()).toBe(close);
  let settled = false; const result = close.then(() => { settled = true; });
  await Promise.resolve(); await Promise.resolve(); expect(settled).toBe(false);
  expect(lifecycle.close).toHaveBeenCalledTimes(1);
  finish(); await result; expect(settled).toBe(true);
});

it('the real issuer close retains a failed probe retirement without coercing a falsy cause', async () => {
  lifecycle.close.mockReset().mockRejectedValue(false);
  await expect(issuer().close()).rejects.toBe(false);
});
