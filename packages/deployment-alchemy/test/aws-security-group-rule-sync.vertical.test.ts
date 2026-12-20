import * as AWS from 'alchemy/AWS';
import * as Effect from 'effect/Effect';
import { describe, expect, test } from 'vitest';

// Alchemy's SecurityGroup provider is patched (patches/alchemy@2.0.0-beta.74.patch): it used to revoke every observed rule and
// re-authorize the desired set on each reconcile, so an interrupted apply left a group with no ingress (the nodes' group, 28 Nov).
// typecast: the helpers come from this repo's patch of Alchemy's SecurityGroup module, which its published types do not declare.
const { planSecurityGroupRuleSync, applySecurityGroupRuleSync } = AWS.EC2 as unknown as {
  planSecurityGroupRuleSync: (observed: readonly unknown[], desired: readonly unknown[]) => { authorize: unknown[]; revoke: string[] };
  applySecurityGroupRuleSync: (api: Record<string, (value: never) => Effect.Effect<void, Error>>, ingress: { authorize: unknown[]; revoke: string[] }, egress: { authorize: unknown[]; revoke: string[] }) => Effect.Effect<void, Error>;
};

const observedAll = { SecurityGroupRuleId: 'sgr-all', IsEgress: false, IpProtocol: '-1', FromPort: -1, ToPort: -1, CidrIpv4: '10.16.0.0/16' };
const desiredAll = { ipProtocol: '-1', cidrIpv4: '10.16.0.0/16', description: 'declared' };

function recorder() {
  const calls: string[] = [];
  const note = (name: string) => (value: unknown) => Effect.sync(() => { calls.push(`${name} ${JSON.stringify(value)}`); });
  return { calls, api: { authorizeIngress: note('authorize-ingress'), authorizeEgress: note('authorize-egress'), revokeIngress: note('revoke-ingress'), revokeEgress: note('revoke-egress') } };
}

describe('security group rule sync', () => {
  test('an unchanged rule set authorizes and revokes nothing, whatever the description or port spelling', () => {
    const plan = planSecurityGroupRuleSync([observedAll], [desiredAll]);
    expect(plan).toEqual({ authorize: [], revoke: [] });
    const tcp = { SecurityGroupRuleId: 'sgr-tcp', IpProtocol: 'tcp', FromPort: 443, ToPort: 443, ReferencedGroupInfo: { GroupId: 'sg-1' } };
    expect(planSecurityGroupRuleSync([tcp], [{ ipProtocol: 'tcp', fromPort: 443, toPort: 443, referencedGroupId: 'sg-1' }])).toEqual({ authorize: [], revoke: [] });
  });

  test('applying an empty plan makes no call at all', async () => {
    const { calls, api } = recorder();
    await Effect.runPromise(applySecurityGroupRuleSync(api, planSecurityGroupRuleSync([observedAll], [desiredAll]), { authorize: [], revoke: [] }));
    expect(calls).toEqual([]);
  });

  test('a changed rule set adds the new rule before it revokes the old one, and keeps the rule that did not change', async () => {
    const keep = { SecurityGroupRuleId: 'sgr-keep', IsEgress: false, IpProtocol: 'tcp', FromPort: 443, ToPort: 443, CidrIpv4: '10.0.0.0/8' };
    const ingress = planSecurityGroupRuleSync([observedAll, keep], [
      { ipProtocol: 'tcp', fromPort: 443, toPort: 443, cidrIpv4: '10.0.0.0/8' },
      { ipProtocol: '-1', cidrIpv4: '10.81.0.0/16' },
    ]);
    expect(ingress.authorize).toEqual([{ ipProtocol: '-1', cidrIpv4: '10.81.0.0/16' }]);
    expect(ingress.revoke).toEqual(['sgr-all']);
    const egress = planSecurityGroupRuleSync([{ SecurityGroupRuleId: 'sgr-out', IsEgress: true, IpProtocol: '-1', FromPort: -1, ToPort: -1, CidrIpv4: '0.0.0.0/0' }], [{ ipProtocol: 'tcp', fromPort: 443, toPort: 443, cidrIpv4: '10.0.0.0/8' }]);
    const { calls, api } = recorder();
    await Effect.runPromise(applySecurityGroupRuleSync(api, ingress, egress));
    expect(calls.map((call) => call.split(' ')[0])).toEqual(['authorize-ingress', 'authorize-egress', 'revoke-ingress', 'revoke-egress']);
  });

  test('a failure while authorizing leaves every existing rule in place', async () => {
    const calls: string[] = [];
    const api = {
      authorizeIngress: () => Effect.fail(new Error('Transport error')),
      authorizeEgress: () => Effect.void,
      revokeIngress: () => Effect.sync(() => { calls.push('revoke'); }),
      revokeEgress: () => Effect.sync(() => { calls.push('revoke'); }),
    };
    const ingress = planSecurityGroupRuleSync([observedAll], [{ ipProtocol: '-1', cidrIpv4: '10.81.0.0/16' }]);
    await expect(Effect.runPromise(applySecurityGroupRuleSync(api, ingress, { authorize: [], revoke: [] }))).rejects.toThrow(/Transport error/u);
    expect(calls).toEqual([]);
  });
});
