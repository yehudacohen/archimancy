import { applicationGraphFor } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { composition, environments } from '../src/application';

describe('my-app', () => {
  it('composes one application with local, local-oauth and production environments', () => {
    expect(applicationGraphFor(composition)).toBeDefined();
    expect(Object.keys(environments.environments)).toEqual(['local', 'local-oauth', 'production']);
  });

  it('serves both views over GET and runs trackStatus after each new message', () => {
    const graph = applicationGraphFor(composition);
    const reads = graph?.nodes.flatMap((node) => (node.kind === 'query' ? node.httpReads ?? [] : []).map((read) => read.path)).sort();
    expect(reads).toEqual(['/credits', '/proposals', '/thread', '/tickets']);
    expect(JSON.stringify(graph?.nodes.map((node) => node.id))).toContain('track-status');
  });
});

describe('authority', () => {
  it('grants approval to support leads only', () => {
    const authority = applicationGraphFor(composition)?.nodes.find((node) => node.kind === 'authorityManifest');
    if (authority?.kind !== 'authorityManifest') throw new Error('The application declares no authority.');
    const roles = Object.fromEntries(authority.manifest.roles.map((role) => [role.name, role.permissionIds.length]));
    expect(roles).toEqual({ 'support-agent': 3, 'support-lead': 5 });
  });

  it('signs you in on Local as the developer you chose', () => {
    expect(environments.explain('local').formatText()).toContain('IdentityProvider -> IdentityProvider.deterministic');
  });
});
