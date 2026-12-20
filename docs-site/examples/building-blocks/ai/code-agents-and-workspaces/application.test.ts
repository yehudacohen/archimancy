import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

let root = '';
let app: typeof import('./application.js');

beforeAll(async () => {
  // A throwaway reply-templates repository with its validation script.
  root = await mkdtemp(join(tmpdir(), 'support-inbox-templates-'));
  await mkdir(join(root, 'reply-templates', 'scripts'), { recursive: true });
  await writeFile(join(root, 'reply-templates', 'refund.md'), 'Your refund is on its way.\n');
  await writeFile(join(root, 'reply-templates', 'scripts', 'check-templates.mjs'), 'process.exit(0);\n');
  // Select the local profile, with its deterministic harness, and point it at the throwaway root.
  process.env.CODE_WORKSPACE_ROOT = root;
  process.env.ARCHIMANCY_PROFILE_VARIANT = 'local';
  app = await import('./application.js');
});

afterAll(async () => {
  delete process.env.ARCHIMANCY_PROFILE_VARIANT;
  await rm(root, { recursive: true, force: true });
});

it('runs one validated proposal per request ID', async () => {
  const request = { id: 'req-1', instruction: 'Make the refund reply mention the 5-day processing time.' };
  const first = await app.proposeTemplateFix(request);
  expect(first).toMatchObject({ proposed: true, summary: 'Deterministic code-agent run completed.' });
  // A retried request is the same run: same revision, and validation does not run again.
  await expect(app.proposeTemplateFix(request)).resolves.toEqual(first);
});

it('reports a failed validation as a failed run', async () => {
  await writeFile(join(root, 'reply-templates', 'scripts', 'check-templates.mjs'), 'process.exit(1);\n');
  await expect(app.proposeTemplateFix({ id: 'req-2', instruction: 'Shorten the refund reply.' })).resolves.toEqual({
    proposed: false,
    reason: 'Validation command node scripts/check-templates.mjs exited 1.',
  });
});
