// A private temporary Local runtime state scope: the application and profile
// that name the scope's PostgreSQL roles, and a root removed after the test.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

export function localRuntimeStateScopeFixture(plan: { readonly application: string; readonly profile: { readonly id: string } }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'neutral-state-scope-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return { root, application: plan.application, profile: plan.profile.id };
}
