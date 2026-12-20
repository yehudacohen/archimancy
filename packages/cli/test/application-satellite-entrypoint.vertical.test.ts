import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import { resolveApplicationEntrypoint } from '../src/application-project-config.js';

const hub = fileURLToPath(new URL('../../compiler/test/fixtures/satellite-hub/', import.meta.url));
const plain = mkdtempSync(join(tmpdir(), 'archimancy-plain-app-'));

afterAll(() => rmSync(plain, { recursive: true, force: true }));

describe('entrypoint resolution for a hub with satellites', () => {
  test('compiles a hub with satellites from its generated entry, beside the hub entry', async () => {
    expect(await resolveApplicationEntrypoint(join(hub, 'src/index.ts'), {})).toBe(join(hub, 'src/index.satellite-hub.ts'));
  });

  test('resolves a relative hub entrypoint against the provided cwd rather than process.cwd', async () => {
    expect(await resolveApplicationEntrypoint('src/index.ts', {}, hub)).toBe(join(hub, 'src/index.satellite-hub.ts'));
  });

  test('leaves an application without satellites unchanged', async () => {
    writeFileSync(join(plain, 'package.json'), '{"name":"plain","version":"0.0.0"}');
    writeFileSync(join(plain, 'app.ts'), 'export {};\n');
    expect(await resolveApplicationEntrypoint(join(plain, 'app.ts'), {})).toBe(join(plain, 'app.ts'));
    expect(await resolveApplicationEntrypoint('relative/app.ts', {}, plain)).toBe('relative/app.ts');
  });
});
