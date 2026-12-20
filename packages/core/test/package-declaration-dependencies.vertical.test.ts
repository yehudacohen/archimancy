import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('rejects undeclared declaration imports which a complete cohort would otherwise mask', async () => {
  const script = await readFile(resolve('scripts/package-consumer-smoke.mjs'), 'utf8');
  const sourceFile = ts.createSourceFile('package-consumer-smoke.mjs', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const audit = sourceFile.statements.find(statement => ts.isFunctionDeclaration(statement)
    && statement.name?.text === 'assertDirectPackageDependencies');
  if (!audit) throw new Error('Package consumer dependency audit is missing.');
  const sources = new Map([
    ['plain.d.ts', 'import type { Value } from "@fixture/types"; export interface Public { value: Value }'],
    ['inline.d.ts', 'export type Public = import("@fixture/types").Value;'],
    ['runtime.js', 'export { Value } from "@fixture/types";'],
  ]);
  // Exercise the actual smoke audit with inert filesystem inputs without
  // importing its install/pack entrypoint or constructing a second checker.
  const invoke = new Function('ts', 'join', 'readFile', 'readdir', `${audit.getText(sourceFile)}; return assertDirectPackageDependencies;`)(
    ts,
    (...parts: string[]) => parts.join('/'),
    async (path: string) => sources.get(path.split('/').at(-1) ?? '') ?? '',
    async () => [...sources.keys()].map(name => ({ name, isDirectory: () => false, isFile: () => true })),
  );
  const manifest = { name: '@fixture/consumer' };
  await expect(invoke('fixture', manifest)).rejects.toThrow('undeclared declaration dependency @fixture/types');
  sources.delete('plain.d.ts');
  await expect(invoke('fixture', manifest)).rejects.toThrow('undeclared declaration dependency @fixture/types');
  sources.delete('inline.d.ts');
  await expect(invoke('fixture', manifest)).rejects.toThrow('undeclared runtime dependency @fixture/types');
  await expect(invoke('fixture', { ...manifest, dependencies: { '@fixture/types': '1.0.0' } })).resolves.toBeUndefined();
});

it('typechecks a pruned portable declaration consumer in both strict optional modes', async () => {
  const repository = resolve('.');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-pruned-declarations-'));
  try {
    const config = ts.readConfigFile(join(repository, 'tsconfig.publish.json'), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repository);
    const packages = ['core', 'typetainer', 'deployment-contract'];
    const emit = join(root, 'emit');
    const program = ts.createProgram(packages.map(name => join(repository, 'packages', name, 'src/index.ts')), {
      ...parsed.options, noEmit: false, emitDeclarationOnly: true, declaration: true,
      declarationMap: false, rootDir: repository, outDir: emit,
    });
    expect(ts.getPreEmitDiagnostics(program).filter(value => value.category === ts.DiagnosticCategory.Error)).toEqual([]);
    expect(program.emit().emitSkipped).toBe(false);
    for (const name of packages) {
      const target = join(root, 'node_modules', '@archimancy', name);
      await mkdir(target, { recursive: true });
      await cp(join(emit, 'packages', name, 'src'), join(target, 'dist'), { recursive: true });
      await cp(join(repository, 'packages', name, 'package.json'), join(target, 'package.json'));
    }
    const consumer = join(root, 'consumer.mts');
    await writeFile(consumer, `import type { OperatorManifest, ObjectRef, JsonObject } from '@archimancy/core';
import type { ApplicationPostgresMigrationPhase, ApplicationPostgresMigrationCoverage, ApplicationSecretReferenceNodeSpec } from '@archimancy/deployment-contract';
export type MinimalApplication = { manifest: OperatorManifest; phase: ApplicationPostgresMigrationPhase; coverage: ApplicationPostgresMigrationCoverage };
export const reference: ObjectRef = { apiVersion: 'v1', kind: 'ConfigMap', name: 'fixture' };
export const secret: ApplicationSecretReferenceNodeSpec = { source: 'kubernetesSecret', name: 'fixture' };
// @ts-expect-error JSON values still exclude explicit undefined.
export const invalidJson: JsonObject = { invalid: undefined };
`);
    const diagnostics = (exactOptionalPropertyTypes: boolean) => ts.getPreEmitDiagnostics(ts.createProgram([consumer], {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true,
      skipLibCheck: false, noEmit: true, types: [], exactOptionalPropertyTypes,
    })).filter(value => value.category === ts.DiagnosticCategory.Error);
    for (const exact of [false, true]) expect(diagnostics(exact)).toEqual([]);
    await rm(join(root, 'node_modules', '@archimancy', 'typetainer'), { recursive: true });
    expect(diagnostics(false).some(value => value.code === 2307
      && ts.flattenDiagnosticMessageText(value.messageText, ' ').includes('@archimancy/typetainer'))).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
