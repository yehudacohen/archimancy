// Runs the documentation examples for real: assembles every example application graph and runs the example tests,
// against the packages' source through the workspace aliases.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { workspaceAliases } from '../vitest.workspace-aliases.js';

const root = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  resolve: { alias: workspaceAliases() },
  test: {
    root,
    include: ['docs-site/scripts/*.vertical.test.ts', 'docs-site/examples/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
    // Setup hooks import whole example applications, which is slow on a loaded machine.
    hookTimeout: 60_000,
    server: { deps: { inline: [/^typekro(?:\/|$)/] } },
  },
});
