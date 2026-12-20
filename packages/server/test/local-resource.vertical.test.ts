// typecast-file-boundary: Local authority tests narrow untyped Kubernetes-shaped transport responses to the exact fields under assertion.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArchimancyLocalResourceStore, startArchimancyLocalResourceAuthority } from '../src/local-resource-authority.js';
import { createArchimancyLocalResourceClients } from '../src/local-resource.js';

describe('local resource authority', () => {
  it('fences concurrent replacements and delayed deletion across recreation and reload', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-resource-fencing-'));
    const statePath = join(root, 'resources.json');
    const store = new ArchimancyLocalResourceStore(statePath);
    await store.load();
    const address = { group: 'coordination.k8s.io', version: 'v1', namespace: 'demo', plural: 'leases', name: 'admission' };
    const body = { kind: 'Lease', metadata: { name: 'admission' }, spec: { holderIdentity: 'first' } };
    const original = await store.create(address, body);
    const replacements = await Promise.allSettled(['second', 'third'].map((holderIdentity) => store.replace(address, { ...original, spec: { holderIdentity } })));
    expect(replacements.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(replacements.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { code: 409 } });
    await expect(store.delete(address, { resourceVersion: original.metadata.resourceVersion })).rejects.toMatchObject({ code: 409 });
    await store.delete(address, { uid: original.metadata.uid });
    const recreated = await store.create(address, body);
    const reloaded = new ArchimancyLocalResourceStore(statePath);
    await reloaded.load();
    await expect(reloaded.delete(address, { uid: original.metadata.uid })).rejects.toMatchObject({ code: 409 });
    expect(reloaded.get(address).metadata.uid).toBe(recreated.metadata.uid);
  });

  it('keeps failed persistence invisible and allows a subsequent retry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-resource-persistence-'));
    const directory = join(root, 'state');
    const store = new ArchimancyLocalResourceStore(join(directory, 'resources.json'));
    const address = { group: 'example.dev', version: 'v1', plural: 'widgets', name: 'first' };
    const body = { kind: 'Widget', metadata: { name: 'first' } };
    const events: unknown[] = [];
    store.subscribe((event) => events.push(event));
    await writeFile(directory, 'not a directory');
    await expect(store.create(address, body)).rejects.toThrow();
    expect(() => store.get(address)).toThrow('was not found');
    expect(events).toEqual([]);
    await rm(directory);
    await expect(store.create(address, body)).resolves.toMatchObject({ metadata: { resourceVersion: '1' } });
    expect(events).toHaveLength(1);
  });

  it('persists and exposes Kubernetes-shaped create, get, page, and watch semantics', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-local-resources-'));
    const statePath = join(root, 'resources.json');
    const token = 'isolated-local-resource-test-token';
    const authority = await startArchimancyLocalResourceAuthority({ statePath, token });
    const clients = createArchimancyLocalResourceClients({ baseUrl: authority.origin, token });
    try {
      await clients.readiness();
      let resolveWatch!: (value: { readonly phase: string; readonly object: unknown }) => void;
      let rejectWatch!: (cause: unknown) => void;
      const watched = new Promise<{ readonly phase: string; readonly object: unknown }>((resolve, reject) => {
        resolveWatch = resolve;
        rejectWatch = reject;
      });
      const watchController = await clients.watch.watch(
          '/apis/guestbook.example/v1alpha1/namespaces/demo/guestbookentries',
          { resourceVersion: '0' },
          (phase, object) => resolveWatch({ phase, object }),
          (cause) => cause && rejectWatch(cause),
      );
      const created = await clients.objects.createNamespacedCustomObject({
        group: 'guestbook.example',
        version: 'v1alpha1',
        namespace: 'demo',
        plural: 'guestbookentries',
        body: { apiVersion: 'guestbook.example/v1alpha1', kind: 'GuestBookEntry', metadata: { name: 'first', labels: { tenant: 'one' } }, spec: { message: 'hello' } },
      }) as { readonly metadata: { readonly uid: string; readonly resourceVersion: string } };
      expect(created.metadata.uid).toMatch(/^[a-f0-9-]{36}$/u);
      expect(created.metadata.resourceVersion).toBe('1');
      await expect(watched).resolves.toMatchObject({ phase: 'ADDED', object: { metadata: { name: 'first' } } });
      watchController.abort();

      const listed = await clients.objects.listNamespacedCustomObject({
        group: 'guestbook.example', version: 'v1alpha1', namespace: 'demo', plural: 'guestbookentries',
        allowWatchBookmarks: true, limit: 1, labelSelector: 'tenant=one',
      }) as { readonly items: readonly unknown[]; readonly metadata: { readonly resourceVersion: string } };
      expect(listed.items).toHaveLength(1);
      expect(listed.metadata.resourceVersion).toBe('1');
      await expect(clients.objects.getNamespacedCustomObject({
        group: 'guestbook.example', version: 'v1alpha1', namespace: 'demo', plural: 'guestbookentries', name: 'first',
      })).resolves.toMatchObject({ spec: { message: 'hello' } });
      expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({ revision: 1, resources: [{ metadata: { name: 'first' } }] });
      const endpoint = `${authority.origin}/v1/resources/guestbook.example/v1alpha1/namespaces/demo/guestbookentries/first`;
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      const replacement = { ...created, kind: 'GuestBookEntry', spec: { message: 'updated' } };
      expect((await fetch(endpoint, { method: 'PUT', headers, body: JSON.stringify(replacement) })).status).toBe(200);
      expect((await fetch(endpoint, { method: 'PUT', headers, body: JSON.stringify(replacement) })).status).toBe(409);
      expect((await fetch(endpoint, { method: 'DELETE', headers, body: JSON.stringify({ preconditions: { uid: 'stale-owner' } }) })).status).toBe(409);
      expect((await fetch(endpoint, { method: 'DELETE', headers, body: JSON.stringify({ preconditions: { uid: created.metadata.uid } }) })).status).toBe(204);
    } finally {
      await authority.close();
    }
  });

  it('fails closed for invalid credentials and stale pagination cursors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-local-resources-'));
    const authority = await startArchimancyLocalResourceAuthority({ statePath: join(root, 'resources.json'), token: 'correct-token' });
    try {
      const invalid = createArchimancyLocalResourceClients({ baseUrl: authority.origin, token: 'wrong-token' });
      await expect(invalid.readiness()).rejects.toMatchObject({ code: 401 });
      const clients = createArchimancyLocalResourceClients({ baseUrl: authority.origin, token: 'correct-token' });
      for (const name of ['first', 'second']) await clients.objects.createNamespacedCustomObject({
        group: 'example.dev', version: 'v1', namespace: 'demo', plural: 'widgets',
        body: { apiVersion: 'example.dev/v1', kind: 'Widget', metadata: { name } },
      });
      const first = await clients.objects.listNamespacedCustomObject({ group: 'example.dev', version: 'v1', namespace: 'demo', plural: 'widgets', allowWatchBookmarks: true, limit: 1 }) as { readonly metadata: { readonly _continue: string } };
      await clients.objects.createNamespacedCustomObject({ group: 'example.dev', version: 'v1', namespace: 'demo', plural: 'widgets', body: { apiVersion: 'example.dev/v1', kind: 'Widget', metadata: { name: 'third' } } });
      await expect(clients.objects.listNamespacedCustomObject({ group: 'example.dev', version: 'v1', namespace: 'demo', plural: 'widgets', allowWatchBookmarks: true, limit: 1, _continue: first.metadata._continue })).rejects.toMatchObject({ code: 410 });
    } finally {
      await authority.close();
    }
  });
});
