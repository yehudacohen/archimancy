import { testing } from '@archimancy/testing';
import { expect, it } from 'vitest';
import { EscalationPolicy, escalations } from './escalations.js';

it('writes the escalation ConfigMap and marks the policy Active', async () => {
  const policy = EscalationPolicy({
    name: 'billing',
    namespace: 'support-inbox',
    spec: { team: 'billing', afterMinutes: 30, notify: ['lead@example.com'] },
  });

  const run = await testing
    .testOperator(escalations)
    .given(policy)
    .expectApply({ apiVersion: 'v1', kind: 'ConfigMap', name: 'billing-escalation', namespace: 'support-inbox' })
    .expectStatus({ phase: 'Active', configMap: 'billing-escalation' })
    .expectEvent('EscalationApplied')
    .run({ reconcile: { apiVersion: EscalationPolicy.apiVersion, kind: EscalationPolicy.kind, name: 'billing', namespace: 'support-inbox' } });

  expect(run.ok && run.value.assertionFailures).toEqual([]);
});
