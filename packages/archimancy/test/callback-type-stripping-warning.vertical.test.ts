import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const utilities = fileURLToPath(new URL('../src/application-route-source-utilities.ts', import.meta.url));
const register = fileURLToPath(new URL('../../cli/src/node-register-typescript.mjs', import.meta.url));

// A fresh Node process: Node reports an experimental feature once per process or thread.
function run(body: string) {
  const script = `import(${JSON.stringify(utilities)}).then(utilities => {\n${body}\n});`;
  return spawnSync('node', ['--import', register, '-e', script], { encoding: 'utf8' });
}

it("erases callback types without Node's stripTypeScriptTypes notice and keeps every other warning", () => {
  const result = run([
    "  const callback = utilities.transpileApplicationCallbackExpression('(input: { readonly body: string }) => input.body');",
    "  if (callback.replace(/\s/g, '') !== '(input)=>input.body') throw new Error('unexpected transform ' + callback);",
    "  process.emitWarning('a neutral deprecation', 'DeprecationWarning');",
  ].join('\n'));
  expect(result.status).toBe(0);
  expect(result.stderr).not.toContain('stripTypeScriptTypes');
  expect(result.stderr).toContain('DeprecationWarning: a neutral deprecation');
});

it("erases route module types without Node's stripTypeScriptTypes notice", () => {
  const result = run([
    "  const module = utilities.transpileApplicationRouteModuleWithOutcome('export const value: number = 1;', 'routes.ts');",
    "  if (module.transformer !== 'node-typescript' || !module.source.includes('export const value')) throw new Error('unexpected transform');",
  ].join('\n'));
  expect(result.status).toBe(0);
  expect(result.stderr).not.toContain('stripTypeScriptTypes');
});

it("leaves Node's notice in place for any other caller of stripTypeScriptTypes", () => {
  const result = run("  require('node:module').stripTypeScriptTypes('const value: number = 1;');");
  expect(result.stderr).toContain('ExperimentalWarning: stripTypeScriptTypes');
});
