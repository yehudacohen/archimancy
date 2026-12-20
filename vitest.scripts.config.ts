import { defineConfig } from 'vitest/config';
import { workspaceAliases } from './vitest.workspace-aliases.js';

// Script tests written for Vitest; scripts/run-script-tests.mjs selects them.
export default defineConfig({
  resolve: {
    alias: workspaceAliases(),
  },
  test: {
    include: ['scripts/*.test.ts'],
    exclude: ['**/node_modules/**'],
    globals: false,
  },
});
