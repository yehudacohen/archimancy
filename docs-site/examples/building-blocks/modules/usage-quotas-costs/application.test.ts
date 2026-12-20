import { applicationGraphFor } from '@archimancy/archimancy';
import { checkEntitlementQuota } from '@archimancy/usage';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('refuses the team that would pass the plan limit and names the next plan', () => {
  const upgrade = () => ({ planId: 'team', name: 'Team' });
  expect(checkEntitlementQuota({ capability: 'teams', limit: 3 }, 3, upgrade)).toBeUndefined();
  expect(checkEntitlementQuota({ capability: 'teams', limit: 3 }, 4, upgrade)).toEqual({
    code: 'plan_limit', limit: 'teams', maximum: 3, requested: 4, upgrade: { planId: 'team', name: 'Team' },
  });
  expect(checkEntitlementQuota({ capability: 'teams', limit: null }, 500)).toBeUndefined();
});

it('installs the usage models and the step that records triage usage', () => {
  const ids = applicationGraphFor(application.composition)?.nodes.map((node) => node.id) ?? [];
  expect(ids).toEqual(expect.arrayContaining(['model.usage-fact', 'model.entitlement', 'task.tickets.record-triage-usage.v1.step']));
});
