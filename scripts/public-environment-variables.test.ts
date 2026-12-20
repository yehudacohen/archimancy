import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { classifyEnvironmentVariables, environmentVariableUsage } from './public-environment-variables.js';

function usage(path: string, text: string) {
  return environmentVariableUsage(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true), path);
}

describe('environment variable audience', () => {
  it('refuses a read that declares no audience, naming the variable and where to declare it', () => {
    const file = usage('packages/a/src/a.ts', 'export const value = process.env.EXAMPLE_SETTING;\n');
    expect(() => classifyEnvironmentVariables([file])).toThrow(/EXAMPLE_SETTING is read at packages\/a\/src\/a\.ts:1 without an audience.*@environment user EXAMPLE_SETTING/u);
  });

  it('refuses a user setting without a description', () => {
    const file = usage('packages/a/src/a.ts', '// @environment user EXAMPLE_SETTING\nexport const value = process.env.EXAMPLE_SETTING;\n');
    expect(() => classifyEnvironmentVariables([file])).toThrow(/EXAMPLE_SETTING is a user setting without a description.*packages\/a\/src\/a\.ts/u);
  });

  it('refuses a declaration its file does not read, and a second description', () => {
    const stale = usage('packages/a/src/a.ts', '// @environment runtime EXAMPLE_GONE\nexport {};\n');
    expect(() => classifyEnvironmentVariables([stale])).toThrow(/declares EXAMPLE_GONE, which that file does not read/u);
    const first = usage('packages/a/src/a.ts', '// @environment user EXAMPLE_SETTING: One.\nexport const a = process.env.EXAMPLE_SETTING;\n');
    const second = usage('packages/b/src/b.ts', '// @environment user EXAMPLE_SETTING: Two.\nexport const b = process.env.EXAMPLE_SETTING;\n');
    expect(() => classifyEnvironmentVariables([first, second])).toThrow(/EXAMPLE_SETTING is described more than once/u);
  });

  it('refuses a variable that generated code reads and a person also sets, naming both reads and the fix', () => {
    const generated = usage('packages/compiler/src/emit.ts', 'export const emitted = `const port = process.env.EXAMPLE_PORT;`;\n');
    const declared = usage('packages/a/src/a.ts', '// @environment user EXAMPLE_PORT: The port.\nexport const port = process.env.EXAMPLE_PORT;\n');
    expect(() => classifyEnvironmentVariables([generated, declared])).toThrow(
      /EXAMPLE_PORT is read by generated code at packages\/compiler\/src\/emit\.ts:1 and set by a person at packages\/a\/src\/a\.ts:2.*rename one of them.*write the setting into it.*@environment forwards EXAMPLE_PORT/su,
    );
    const option = usage('packages/cli/src/cli.ts',
      "program.command('dev').addOption(new Option('--port <port>', 'port to serve on').env('EXAMPLE_PORT'));\n");
    expect(() => classifyEnvironmentVariables([generated, option])).toThrow(
      /EXAMPLE_PORT is read by generated code at packages\/compiler\/src\/emit\.ts:1 and set by a person at packages\/cli\/src\/cli\.ts:1/u,
    );
  });

  it('allows a user setting that the process forwards by writing it into the environment', () => {
    const forwarded = usage('packages/cli/src/cli.ts', [
      '// @environment user EXAMPLE_PORT: The port.',
      'const port = process.env.EXAMPLE_PORT;',
      'process.env.EXAMPLE_PORT = port;',
    ].join('\n'));
    expect(classifyEnvironmentVariables([forwarded])).toEqual([
      { name: 'EXAMPLE_PORT', audience: 'user', description: 'The port.', sources: ['packages/cli/src/cli.ts'], settingSources: ['packages/cli/src/cli.ts'] },
    ]);
  });

  it('allows a user setting that generated code reads when the code building its environment forwards it', () => {
    const generated = usage('packages/compiler/src/emit.ts', 'export const emitted = `const port = process.env.EXAMPLE_PORT;`;\n');
    const declared = usage('packages/a/src/a.ts', '// @environment user EXAMPLE_PORT: The port.\nexport const port = process.env.EXAMPLE_PORT;\n');
    const forwards = usage('packages/deploy/src/plan.ts', [
      'export function environment(port: string) {',
      '  // @environment forwards EXAMPLE_PORT: the port the person set.',
      '  return { EXAMPLE_PORT: port };',
      '}',
    ].join('\n'));
    expect(classifyEnvironmentVariables([generated, declared, forwards]).map(({ name, audience }) => ({ name, audience })))
      .toEqual([{ name: 'EXAMPLE_PORT', audience: 'user' }]);
    const kubernetes = usage('packages/deploy/src/manifest.ts',
      "// @environment forwards EXAMPLE_PORT\nexport const env = (port: string) => [{ name: 'EXAMPLE_PORT', value: port }];\n");
    expect(() => classifyEnvironmentVariables([generated, declared, kubernetes])).not.toThrow();
  });

  it('refuses a forwarding declaration whose file writes nothing, or that forwards what no person sets', () => {
    const stale = usage('packages/deploy/src/plan.ts', '// @environment forwards EXAMPLE_PORT\nexport const environment = {};\n');
    const declared = usage('packages/a/src/a.ts', '// @environment user EXAMPLE_PORT: The port.\nexport const port = process.env.EXAMPLE_PORT;\n');
    expect(() => classifyEnvironmentVariables([stale, declared])).toThrow(/plan\.ts:1 declares that it forwards EXAMPLE_PORT, but that file writes no EXAMPLE_PORT/u);
    const unset = usage('packages/deploy/src/plan.ts', '// @environment forwards EXAMPLE_SLOT\nexport const environment = { EXAMPLE_SLOT: "1" };\n');
    expect(() => classifyEnvironmentVariables([unset])).toThrow(/forwards EXAMPLE_SLOT, which no person sets/u);
  });

  it('names the full command path of an option on a subcommand held in a variable', () => {
    const file = usage('packages/cli/src/cli.ts', [
      "const studio = program.command('studio').description('Studio');",
      "studio.command('branch').addOption(new Option('--source-url <url>', 'source database').env('EXAMPLE_SOURCE'));",
    ].join('\n'));
    expect(classifyEnvironmentVariables([file])[0]?.description).toBe('Sets `archimancy studio branch --source-url` when the flag is not passed: source database.');
  });

  it('takes the audience from the declaration, generated code and command-line options', () => {
    const files = [
      usage('packages/a/src/a.ts', [
        '/**',
        ' * @environment user EXAMPLE_SETTING: What the setting changes,',
        ' *   continued on the next line.',
        ' */',
        'export const setting = process.env.EXAMPLE_SETTING;',
        '// @environment runtime EXAMPLE_SLOT: written by the process that starts this one.',
        "export const slot = process.env['EXAMPLE_SLOT'];",
        // Generated source reads what its starter writes; no declaration.
        'export const generated = `const port = process.env.EXAMPLE_PORT;`;',
        // A declaration before a keyword, such as `finally`, still counts.
        'try { void 0; }',
        '// @environment runtime EXAMPLE_FLAG',
        "finally { if (process.env.EXAMPLE_FLAG === '1') void 0; }",
      ].join('\n')),
      usage('packages/cli/src/cli.ts', [
        "program.command('dev').addOption(new Option('--budget <cores>', 'core budget for compile work').env('EXAMPLE_BUDGET'));",
      ].join('\n')),
      // The same variable read as runtime elsewhere stays a user setting where a person sets it.
      usage('packages/b/src/b.ts', '// @environment runtime EXAMPLE_SETTING\nexport const inner = process.env.EXAMPLE_SETTING;\n'),
    ];
    expect(classifyEnvironmentVariables(files)).toEqual([
      { name: 'EXAMPLE_BUDGET', audience: 'user', description: 'Sets `archimancy dev --budget` when the flag is not passed: core budget for compile work.', sources: ['packages/cli/src/cli.ts'], settingSources: ['packages/cli/src/cli.ts'] },
      { name: 'EXAMPLE_FLAG', audience: 'runtime', sources: ['packages/a/src/a.ts'], settingSources: [] },
      { name: 'EXAMPLE_PORT', audience: 'runtime', sources: ['packages/a/src/a.ts'], settingSources: [] },
      { name: 'EXAMPLE_SETTING', audience: 'user', description: 'What the setting changes, continued on the next line.', sources: ['packages/a/src/a.ts', 'packages/b/src/b.ts'], settingSources: ['packages/a/src/a.ts'] },
      { name: 'EXAMPLE_SLOT', audience: 'runtime', sources: ['packages/a/src/a.ts'], settingSources: [] },
    ]);
  });
});

describe('the public contract inventory', () => {
  const inventory: {
    readonly environmentVariables: readonly { readonly name: string; readonly audience?: string; readonly description?: string }[];
  } = JSON.parse(readFileSync(new URL('../docs/v0.9-public-contract.json', import.meta.url), 'utf8'));

  it('gives every environment variable an audience and every user setting a description', () => {
    const missing = inventory.environmentVariables.filter(entry => entry.audience !== 'runtime'
      && !(entry.audience === 'user' && entry.description?.trim()));
    expect(missing.map(({ name }) => name)).toEqual([]);
    const byName = new Map(inventory.environmentVariables.map(entry => [entry.name, entry]));
    expect(byName.get('ARCHIMANCY_CONTEXT')?.audience).toBe('user');
    expect(byName.get('ARCHIMANCY_MAX_PARALLELISM')?.audience).toBe('user');
    expect(byName.get('ARCHIMANCY_HTTP_PORT')?.audience).toBe('runtime');
  });
});
