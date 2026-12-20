import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

interface Inventory {
  readonly cli: { readonly options: readonly { readonly flags: string; readonly command?: string }[] };
  readonly environmentVariables: readonly { readonly name: string }[];
  readonly diagnostics: readonly { readonly code: string }[];
}

const inventory: Inventory = JSON.parse(readFileSync(new URL('../../../docs/v0.9-public-contract.json', import.meta.url), 'utf8'));

// The generator reads options declared through `addOption(new Option(...))`, options added by a helper that takes the
// command, environment variables named by `.env(...)`, and error messages that open with their code.
it('lists builder options, helper options, option environment variables and message-led diagnostics', () => {
  expect(inventory.cli.options).toContainEqual(expect.objectContaining({ flags: '--max-parallelism <cores>', command: 'dev' }));
  expect(inventory.cli.options).toContainEqual(expect.objectContaining({ flags: '--exclude-native-port <port>', command: 'dev' }));
  expect(inventory.cli.options.filter(({ command }) => command === undefined)).toEqual([]);
  expect(inventory.cli.options).toContainEqual(expect.objectContaining({ flags: '--incident <id>', command: 'break-glass' }));
  expect(inventory.cli.options).toContainEqual(expect.objectContaining({ flags: '--issuer <issuer>', command: 'bootstrap' }));
  expect(inventory.environmentVariables.map(({ name }) => name)).toContain('ARCHIMANCY_MAX_PARALLELISM');
  expect(inventory.diagnostics.map(({ code }) => code)).toEqual(expect.arrayContaining(['V09_MIGRATION_SOURCE_STATE_MISSING', 'PROFILE_DEPLOYMENT_TARGET_LOCAL']));
});

// A typed error class declares its code as a property: `class E extends Error { readonly code = 'CODE' }`.
it('lists diagnostics typed error classes declare as their code property', () => {
  expect(inventory.diagnostics.map(({ code }) => code)).toEqual(expect.arrayContaining(['ACTOR_CALL_CYCLE', 'ARCHIMANCY_QUERY_FORBIDDEN']));
});
