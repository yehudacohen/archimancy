import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startArchimancyLocalResourceAuthority } from '../src/local-resource-authority.js';
import { createArchimancyLocalCoordinationClient, createArchimancyLocalWorkflowCallerAuthentication, resolveArchimancyLocalWorkflowGatewayEndpoint } from '../src/local-resource.js';

describe('local workflow coordination transport', () => {
  it('resolves only admitted loopback workflow origins', () => {
    expect(resolveArchimancyLocalWorkflowGatewayEndpoint('http://workflow:8081', '{"http://workflow:8081":"http://127.0.0.1:45678"}')).toBe('http://127.0.0.1:45678');
    expect(() => resolveArchimancyLocalWorkflowGatewayEndpoint('http://other:8081', '{}')).toThrow('not admitted');
    expect(() => resolveArchimancyLocalWorkflowGatewayEndpoint('http://workflow:8081', '{"http://workflow:8081":"https://example.com"}')).toThrow('loopback');
  });
  it('derives exact admitted caller identity only from distinct issued credentials', () => {
    const admitted = new Set(['caller-one', 'caller-two']);
    const credentials = [{ caller: 'caller-one', token: 'issued-one' }, { caller: 'caller-two', token: 'issued-two' }];
    const authenticate = createArchimancyLocalWorkflowCallerAuthentication(credentials, admitted);
    expect(authenticate('issued-one')).toBe('caller-one');
    expect(authenticate('issued-two')).toBe('caller-two');
    expect(() => authenticate('caller-one')).toThrow('unauthorized');
    expect(() => authenticate('')).toThrow('unauthorized');
    expect(() => createArchimancyLocalWorkflowCallerAuthentication([{ caller: 'caller-one', token: 'shared' }, { caller: 'caller-two', token: 'shared' }], admitted)).toThrow('ambiguous');
    expect(() => createArchimancyLocalWorkflowCallerAuthentication(credentials.slice(0, 1), admitted)).toThrow('do not cover');
    expect(() => createArchimancyLocalWorkflowCallerAuthentication([{ caller: 'unadmitted', token: 'other' }], admitted)).toThrow('outside');
  });
  it('retains admission state across restart and fences competing writes and cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-local-coordination-'));
    const options = { statePath: join(root, 'state.json'), token: 'isolated-coordination-test-token' };
    let authority = await startArchimancyLocalResourceAuthority(options);
    try {
      let client = createArchimancyLocalCoordinationClient({ baseUrl: authority.origin, token: options.token });
      const identity = { namespace: 'application', name: 'admission' };
      const created = await client.createNamespacedLease({ namespace: identity.namespace, body: {
        apiVersion: 'coordination.k8s.io/v1', kind: 'Lease',
        metadata: { name: identity.name, labels: { 'archimancy.com/workflow-admission': 'true' } },
        spec: { holderIdentity: 'worker-one', renewTime: new Date() },
      } });
      const competing = await Promise.allSettled(['run-one', 'run-two'].map((runId) => client.replaceNamespacedLease({ ...identity, body: {
        ...created, metadata: { ...created.metadata, annotations: { 'archimancy.com/provider-run-id': runId } },
      } })));
      expect(competing.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(competing.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { code: 409 } });
      const admitted = await client.readNamespacedLease(identity);
      await authority.close();
      authority = await startArchimancyLocalResourceAuthority(options);
      client = createArchimancyLocalCoordinationClient({ baseUrl: authority.origin, token: options.token });
      expect(await client.readNamespacedLease(identity)).toEqual(admitted);
      expect((await client.listNamespacedLease({ namespace: identity.namespace, labelSelector: 'archimancy.com/workflow-admission=true', limit: 10_000 })).items).toEqual([admitted]);
      await expect(client.deleteNamespacedLease({ ...identity, body: { preconditions: { uid: created.metadata.uid, resourceVersion: created.metadata.resourceVersion } } })).rejects.toMatchObject({ code: 409 });
      await client.deleteNamespacedLease({ ...identity, body: { preconditions: { uid: created.metadata.uid } } });
      await expect(client.readNamespacedLease(identity)).rejects.toMatchObject({ code: 404 });
      const recreated = await client.createNamespacedLease({ namespace: identity.namespace, body: { apiVersion: 'coordination.k8s.io/v1', kind: 'Lease', metadata: { name: identity.name } } });
      await expect(client.deleteNamespacedLease({ ...identity, body: { preconditions: { uid: created.metadata.uid } } })).rejects.toMatchObject({ code: 409 });
      expect((await client.readNamespacedLease(identity)).metadata.uid).toBe(recreated.metadata.uid);
      const wrong = createArchimancyLocalCoordinationClient({ baseUrl: authority.origin, token: 'wrong-token' });
      await expect(wrong.readNamespacedLease(identity)).rejects.toMatchObject({ code: 401 });
    } finally { await authority.close(); }
  });
});
