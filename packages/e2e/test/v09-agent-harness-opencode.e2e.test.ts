import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentHarnessConformance } from '@archimancy/code-agent/testing';
import { createLocalProcessActorRuntime } from '@archimancy/runtime/process-actor-runtime-local';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { openCodeHarnessOnHost } from './support/opencode-harness.js';

const enabled = process.env.ARCHIMANCY_E2E_OPENCODE === '1';

describe.skipIf(!enabled)('v0.9 OpenCode AgentHarness on the Local process host', () => {
  agentHarnessConformance({ describe, it, beforeAll, afterAll }, 'opencode on local process host', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-harness-opencode-'));
    const host = createLocalProcessActorRuntime({ root: join(root, 'host') });
    return {
      workspaceRoot: join(root, 'workspace'),
      async createHarness(model) {
        return openCodeHarnessOnHost({
          host,
          actor: { id: 'conformance.v1/harness', key: 'opencode' },
          model: { baseURL: model.baseURL, modelId: model.modelId },
          modelKey: { use: async callback => callback(model.apiKey) },
        });
      },
      async cleanup() {
        await host.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  });
});
