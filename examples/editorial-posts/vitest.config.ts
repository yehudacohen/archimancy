import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { workspaceAliases } from '../../vitest.workspace-aliases.js';

const root = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  resolve: { alias: workspaceAliases() },
  test: {
    root,
    include: ['examples/editorial-posts/test/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
    hookTimeout: 60_000,
    server: { deps: { inline: [/^typekro(?:\/|$)/] } },
  },
});
