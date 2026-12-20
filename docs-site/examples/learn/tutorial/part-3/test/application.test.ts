import { applicationGraphFor } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { composition, environments } from '../src/application';

describe('my-app', () => {
  it('composes one application with local and production environments', () => {
    expect(applicationGraphFor(composition)).toBeDefined();
    expect(Object.keys(environments.environments)).toEqual(['local', 'production']);
  });

  it('serves both views over GET and runs trackStatus after each new message', () => {
    const graph = applicationGraphFor(composition);
    const reads = graph?.nodes.flatMap((node) => (node.kind === 'query' ? node.httpReads ?? [] : []).map((read) => read.path)).sort();
    expect(reads).toEqual(['/thread', '/tickets']);
    expect(JSON.stringify(graph?.nodes.map((node) => node.id))).toContain('track-status');
  });
});
