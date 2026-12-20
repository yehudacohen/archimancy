import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { bundleApplicationCompositionRuntimeEntrypoint } from '../src/pipeline/runtime-entrypoint.js';

const temporaryDirectories: string[] = [];
const execFileAsync = promisify(execFile);
const quietKnownDependencyWarnings = {
  env: {
    ...process.env,
    NODE_OPTIONS: [
      process.env.NODE_OPTIONS,
      '--disable-warning=ExperimentalWarning',
      '--disable-warning=DEP0040',
    ].filter(Boolean).join(' '),
  },
};

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })),
  );
});

describe('application composition runtime entrypoint', () => {
  it('does not load the optional Hatchet SDK for an application with no workflows', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'archimancy-runtime-entrypoint-'),
    );
    temporaryDirectories.push(directory);
    const entrypoint = resolve(
      process.cwd(),
      'packages/e2e/test/fixtures/v06-generated-app/app.ts',
    );
    const output = join(directory, 'dist', 'application.mjs');

    await bundleApplicationCompositionRuntimeEntrypoint(entrypoint, output);
    const source = await readFile(output, 'utf8');

    expect(source).not.toContain('@hatchet-dev/typescript-sdk');
    expect(source).not.toContain('runtime-hatchet/src');
    expect(source).not.toContain('from "@nats-io/jetstream"');
    expect(source).not.toContain('from "drizzle-orm');
    // The adapter is named, then loaded on demand through the computed import (04040832a).
    expect(source).toContain('const adapter = "@archimancy/runtime-hatchet"');
    expect(source).toContain('importProvider(adapter)');
    const loaded = await execFileAsync(process.execPath, [
      '--input-type=module',
      '--eval',
      'const loaded = await import(process.argv[1]); if (!loaded.v06GeneratedApp) process.exitCode = 2;',
      `${pathToFileURL(output).href}?proof=${Date.now()}`,
    ], quietKnownDependencyWarnings);
    expect(loaded.stderr).toBe('');
  }, 30_000);

  it('loads a maintained-module Start as one physical model graph', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'archimancy-runtime-entrypoint-maintained-'),
    );
    temporaryDirectories.push(directory);
    const entrypoint = resolve(
      process.cwd(),
      'examples/identity-start/src/application.ts',
    );
    const output = join(directory, 'dist', 'application.mjs');

    await bundleApplicationCompositionRuntimeEntrypoint(entrypoint, output);
    const source = await readFile(output, 'utf8');

    expect(source).toContain('packages/conversations/src/schema.ts');
    expect(source).not.toContain('packages/conversations/dist/schema.js');
    expect(source).toContain('packages/operations-ui/src/schema.ts');
    expect(source).not.toContain('packages/operations-ui/dist/schema.js');
    const loaded = await execFileAsync(process.execPath, [
      '--input-type=module',
      '--eval',
      'const loaded = await import(process.argv[1]); if (!loaded.application) process.exitCode = 2;',
      `${pathToFileURL(output).href}?proof=${Date.now()}`,
    ], quietKnownDependencyWarnings);
    expect(loaded.stderr).toBe('');
  }, 60_000);

  it('inspects an external provider-author package in the same framework instance', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-runtime-provider-author-'));
    temporaryDirectories.push(directory);
    const packages = join(directory, 'node_modules');
    const providerDirectory = join(packages, '@example', 'provider-author');
    await mkdir(providerDirectory, { recursive: true });
    await symlink(resolve(process.cwd(), 'node_modules', '@archimancy'), join(packages, '@archimancy'), 'dir');
    await writeFile(join(providerDirectory, 'package.json'), JSON.stringify({
      name: '@example/provider-author', type: 'module', exports: './index.mjs',
      dependencies: { '@archimancy/archimancy': '0.1.0' },
    }));
    await writeFile(join(providerDirectory, 'index.mjs'), `
      import { defineApplicationCapabilityImplementation, defineApplicationProvider } from '@archimancy/archimancy';
      const accepts = value => Boolean(value && typeof value === 'object' && typeof value.invoke === 'function');
      export const Provider = defineApplicationProvider({ interface: 'ExternalAuthorFixture', version: 'v1', accepts });
      export const create = () => defineApplicationCapabilityImplementation(Provider.named('primary'), {
        provider: { package: '@example/provider-author', export: 'create', version: '1.0.0' },
        configuration: { kind: 'external-author-fixture' }, runtimeAdapter: '@example/provider-author',
        readiness: 'external-author.ready.v1', lifecycle: 'external', migration: 'external-author.migration.v1',
        maturity: 'external', value: { kind: 'external-author-fixture', invoke: () => 'ready' },
      });
    `);
    const entrypoint = join(directory, 'application.mjs');
    const output = join(directory, 'dist', 'application.mjs');
    await writeFile(entrypoint, `
      import { app } from '@archimancy/archimancy';
      import { Provider, create } from '@example/provider-author';
      export const application = app('external-provider-author-fixture');
      application.profile('starter', profile => profile.provide(Provider.named('primary'), create()));
      export const selectedExport = application.implementationPlan('starter').implementations[0]?.identity.provider.export;
    `);

    await bundleApplicationCompositionRuntimeEntrypoint(entrypoint, output);
    const source = await readFile(output, 'utf8');
    expect(source).not.toContain('from "@example/provider-author"');
    const loaded = await execFileAsync(process.execPath, [
      '--input-type=module',
      '--eval',
      'const loaded = await import(process.argv[1]); if (loaded.selectedExport !== "create") process.exitCode = 2;',
      `${pathToFileURL(output).href}?proof=${Date.now()}`,
    ], quietKnownDependencyWarnings);
    expect(loaded.stderr).toBe('');
  }, 60_000);
});
