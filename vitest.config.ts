import { defineConfig } from 'vitest/config';
import {
  LOCAL_RUNTIME_MAX_PARALLELISM_ENVIRONMENT,
  parseLocalRuntimeMaxParallelism,
} from './packages/compiler/src/pipeline/local-runtime-preflight-host-policy.js';
import { workspaceAliases } from './vitest.workspace-aliases.js';

// The host core budget (ARCHIMANCY_MAX_PARALLELISM, the same setting Local
// preflight reads) bounds test workers too; a bad value is refused. Unset
// keeps Vitest's default of one worker per available core.
const coreBudget = process.env[LOCAL_RUNTIME_MAX_PARALLELISM_ENVIRONMENT];
const maxWorkers = coreBudget === undefined ? undefined : parseLocalRuntimeMaxParallelism(coreBudget);

export default defineConfig({
  resolve: {
    alias: workspaceAliases(),
  },
  test: {
    include: ['packages/**/*.proxy.test.ts', 'packages/**/*.vertical.test.ts'],
    exclude: ['**/node_modules/**', 'packages/internal-research/**'],
    globals: false,
    testTimeout: 30_000,
    ...(maxWorkers === undefined ? {} : { maxWorkers }),
    setupFiles: ['./test-support/canonical-tmpdir.ts'],
    server: {
      // TypeKro consumes authored value trees by prototype identity. Keep it in
      // Vitest's transformed realm so source-authored Kubernetes objects are
      // not mistaken for cross-realm class instances by strict plan lowering.
      deps: { inline: [/^typekro(?:\/|$)/] },
    },
  },
});
