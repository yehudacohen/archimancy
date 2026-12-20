import { describe, expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

describe('per-principal schedule compilation', () => {
  it('keeps the revalidator in schedule control and the policy on the graph; fixed schedules carry none', async () => {
    const discovered = await discoverApplicationGraphWithExports(
      new URL('./fixtures/v08-schedule-principal-authority.ts', import.meta.url).pathname,
      'schedulePrincipalAuthority',
    );
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    const schedules = discovered.value.graph.nodes.filter((node) => node.kind === 'schedule');
    const principal = schedules.find((node) => node.definition.id === 'portfolio.value-history-schedule.v1');
    const fixed = schedules.find((node) => node.definition.id === 'portfolio.maintenance.v1');
    expect(principal?.definition.authority).toMatchObject({
      runAs: 'principal',
      revalidate: { source: expect.stringContaining('recorded.trustedContext.workspaceRole') },
    });
    expect(fixed?.definition.authority).toBeUndefined();

    const gateway = generatedApplicationFetchGatewayModules(discovered.value.graph, { surface: 'schedules' });
    const source = gateway?.files['gateway.generated.ts'] ?? '';
    expect(source).toMatch(/authority: \{ runAs: 'principal', revalidate: createCallback_schedule_authority_revalidate_[a-f0-9]+\(\) \}/);
    expect(source.match(/authority: \{ runAs: 'principal'/g)).toHaveLength(2);
    const generated = Object.values(gateway?.files ?? {}).join('\n');
    expect(generated).toContain('recorded.trustedContext.workspaceRole');
    expect(generated).toContain('@archimancy/start-agentic/schedule-authority');
  }, 180_000);
});
