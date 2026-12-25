// typecast-file-boundary: CLI mode validation test passes an intentionally invalid mode value to assert fail-closed parsing.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as kubernetes from '@kubernetes/client-node';
import {
  parseCliDestroyMode,
  resolveDeleteCommand,
} from '../src/cli-implementation.js';
import {
  fetchApiResourceList,
  parseNamespacedApiResourceList,
  selectOrphanedPersistentVolumes,
} from '../src/kubernetes-nuke-client.js';

describe('archimancy destroy --mode', () => {
  it('defaults to safe and accepts safe, unsafe, and nuke', () => {
    expect(parseCliDestroyMode(undefined)).toBe('safe');
    expect(parseCliDestroyMode('safe')).toBe('safe');
    expect(parseCliDestroyMode('unsafe')).toBe('unsafe');
    expect(parseCliDestroyMode('nuke')).toBe('nuke');
    expect(() => parseCliDestroyMode('destroy-all')).toThrow(
      /INVALID_TEARDOWN_MODE/u,
    );
  });

  it('forwards mode through resolveDeleteCommand and defaults omitted mode to safe', async () => {
    const project = await mkdtemp(join(tmpdir(), 'archimancy-destroy-mode-'));
    try {
      await writeFile(
        join(project, 'package.json'),
        JSON.stringify({
          name: 'neutral-destroy-mode-cli',
          type: 'module',
          archimancy: {
            entrypoint: 'src/app.ts',
            context: 'example-cluster',
          },
        }),
      );
      const io = {
        cwd: project,
        stdout: () => undefined,
        stderr: () => undefined,
      };
      const defaultResolved = await resolveDeleteCommand(undefined, {}, io);
      expect(defaultResolved.options.mode).toBe('safe');

      for (const mode of ['safe', 'unsafe', 'nuke'] as const) {
        const resolved = await resolveDeleteCommand(undefined, { mode }, io);
        expect(resolved.options.mode).toBe(mode);
      }

      await expect(
        resolveDeleteCommand(
          undefined,
          { mode: 'bogus' as 'safe' },
          io,
        ),
      ).rejects.toThrow(/INVALID_TEARDOWN_MODE/u);

      const acked = await resolveDeleteCommand(
        undefined,
        { mode: 'unsafe', yes: true, namespace: ['orphan-a'] },
        io,
      );
      expect(acked.options.acknowledgeUnsafeTeardown).toBe(true);
      expect(acked.options.namespaces).toEqual(['orphan-a']);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it('discovers namespaced resources from /apis/<group>/<version> rather than apiresourcelists', async () => {
    const requestedUrls: string[] = [];
    const kubeConfig = new kubernetes.KubeConfig();
    kubeConfig.loadFromClusterAndUser(
      { name: 'test', server: 'https://cluster.example.invalid/', skipTLSVerify: true },
      { name: 'test' },
    );
    const discovered = await fetchApiResourceList(
      kubeConfig,
      'ceph.rook.io/v1',
      async (url) => {
        requestedUrls.push(url);
        return {
          kind: 'APIResourceList',
          groupVersion: 'ceph.rook.io/v1',
          resources: [
            { name: 'cephclusters', kind: 'CephCluster', namespaced: true, verbs: ['list', 'patch', 'delete'] },
            { name: 'cephclusters/status', kind: 'CephCluster', namespaced: true, verbs: ['get', 'patch'] },
            { name: 'cephclasses', kind: 'CephClass', namespaced: false, verbs: ['list', 'patch'] },
            { name: 'readonlyitems', kind: 'ReadOnlyItem', namespaced: true, verbs: ['list', 'get'] },
          ],
        };
      },
    );
    expect(requestedUrls).toEqual(['https://cluster.example.invalid/apis/ceph.rook.io/v1']);
    expect(discovered).toEqual([{ apiVersion: 'ceph.rook.io/v1', kind: 'CephCluster' }]);
    expect(parseNamespacedApiResourceList('v1', null)).toEqual([]);
  });

  it('selects only orphaned PersistentVolumes bound to nuked namespaces', () => {
    const selected = selectOrphanedPersistentVolumes(
      [
        { metadata: { name: 'pv-orphan', finalizers: ['kubernetes.io/pv-protection'] }, spec: { claimRef: { namespace: 'orphan-a', name: 'data-0' } } },
        { metadata: { name: 'pv-other', finalizers: [] }, spec: { claimRef: { namespace: 'keep-ns', name: 'data-0' } } },
        { metadata: { name: 'pv-unbound' }, spec: {} },
      ],
      ['orphan-a'],
    );
    expect(selected.map((item) => item.name)).toEqual(['pv-orphan']);
  });
});
