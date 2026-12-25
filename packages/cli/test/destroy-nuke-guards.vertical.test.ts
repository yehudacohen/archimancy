// typecast-file-boundary: Teardown guard test uses minimal mocked deployment graph and nuke client stubs.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
  const events: string[] = [];
  const state = { prepareShouldThrow: false };
  const mockNukeClient = {
    prepareUnsafeStorageCleanup: vi.fn(async (namespaces: readonly string[]) => {
      events.push(`prepare:${namespaces.join(',')}`);
      if (state.prepareShouldThrow) {
        throw new Error('cluster temporarily unreachable during pre-destroy patch');
      }
    }),
  };
  return {
    events,
    state,
    mockNukeClient,
    mockCreateKubernetesNukeClient: vi.fn(() => mockNukeClient),
    mockDestroy: vi.fn(async ({ mode }: { readonly mode: string }) => {
      events.push(`destroy:${mode}`);
      return { preserved: [] };
    }),
    mockNukeApplicationNamespaces: vi.fn(
      async ({ namespaces }: { readonly namespaces: readonly string[] }) => {
        events.push(`nuke:${namespaces.join(',')}`);
        return {
          deletedNamespaces: [...namespaces],
          strippedFinalizers: [],
          skippedProtectedObjects: [],
          deletedOrphanedVolumes: [],
        };
      },
    ),
  };
});

const {
  events,
  state,
  mockNukeClient,
  mockCreateKubernetesNukeClient,
  mockDestroy,
  mockNukeApplicationNamespaces,
} = hoisted;

vi.mock('../src/kubernetes-nuke-client.js', () => ({
  createKubernetesNukeClient: hoisted.mockCreateKubernetesNukeClient,
}));

vi.mock('../src/application-alchemy-deployment.js', async () => {
  const actual = await vi.importActual<typeof import('@archimancy/deployment-alchemy')>(
    '@archimancy/deployment-alchemy',
  );
  return {
    applicationDeploymentInstallationSpec: () => ({}),
    assertUnsafeTeardownAcknowledged: actual.assertUnsafeTeardownAcknowledged,
    parseApplicationTeardownMode: actual.parseApplicationTeardownMode,
    nukeApplicationNamespaces: hoisted.mockNukeApplicationNamespaces,
    withGeneratedApplicationAlchemyDeploymentLease: async () => undefined,
    readApplicationDeploymentGraph: async () => ({
      metadata: {
        identity: {
          application: 'demo-app',
          instance: 'demo-instance',
          profile: 'kubernetes',
          controlPlaneNamespace: 'demo-control',
        },
      },
      nodes: [],
    }),
    createGeneratedApplicationAlchemyDeployment: async () => ({
      destroy: hoisted.mockDestroy,
    }),
  };
});

vi.mock('../src/application-deployment-files.js', async () => {
  const actual = await vi.importActual<typeof import('../src/application-deployment-files.js')>(
    '../src/application-deployment-files.js',
  );
  return {
    ...actual,
    resolveGeneratedApplicationDeleteTarget: async () => ({
      apiVersion: 'archimancy.io/v1alpha1',
      kind: 'Application',
      instanceName: 'demo-instance',
      controlPlaneNamespace: 'demo-control',
    }),
    loadTypeKroCompositionEntrypoint: async () => ({}),
  };
});

vi.mock('../src/application-deployment-runtime-entrypoint.js', () => ({
  prepareTypeKroCompositionRuntimeEntrypoint: async (entrypoint: string) => entrypoint,
}));

vi.mock('../src/application-deployment-registry.js', async () => {
  const actual = await vi.importActual<typeof import('../src/application-deployment-registry.js')>(
    '../src/application-deployment-registry.js',
  );
  return {
    ...actual,
    resolveDeploymentContainerRegistry: async () => ({}),
  };
});

vi.mock('../src/application-deployment-observer.js', async () => {
  const actual = await vi.importActual<typeof import('../src/application-deployment-observer.js')>(
    '../src/application-deployment-observer.js',
  );
  return {
    ...actual,
    applicationOwnedDeletionNamespaces: () => ['demo-control'],
    waitForApplicationOwnedNamespaceDeletion: async () => {
      hoisted.events.push('wait-deleted');
    },
  };
});

import {
  runApplicationDelete,
  runApplicationNamespaceNuke,
} from '../src/application-deployment-command.js';
import { runCli } from '../src/cli-implementation.js';

describe('nuke teardown confirmation and storage cleanup ordering', () => {
  beforeEach(() => {
    events.length = 0;
    state.prepareShouldThrow = false;
    vi.clearAllMocks();
  });

  it('rejects runApplicationNamespaceNuke without acknowledgement before creating a client', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    await expect(
      runApplicationNamespaceNuke(
        { context: 'example-cluster', namespaces: ['orphan-a'] },
        {
          cwd: process.cwd(),
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        },
      ),
    ).rejects.toThrow(/UNSAFE_TEARDOWN_ACKNOWLEDGEMENT_REQUIRED/u);
    expect(mockCreateKubernetesNukeClient).not.toHaveBeenCalled();
    expect(mockNukeApplicationNamespaces).not.toHaveBeenCalled();
  });

  it('runs runApplicationNamespaceNuke when acknowledged', async () => {
    const stdout: string[] = [];
    const code = await runApplicationNamespaceNuke(
      {
        context: 'example-cluster',
        namespaces: ['orphan-a'],
        acknowledgeUnsafeTeardown: true,
      },
      {
        cwd: process.cwd(),
        stdout: (line) => stdout.push(line),
        stderr: () => undefined,
      },
    );
    expect(code).toBe(0);
    expect(mockCreateKubernetesNukeClient).toHaveBeenCalledWith('example-cluster');
    expect(mockNukeApplicationNamespaces).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['nuke:orphan-a']);
  });

  it('enforces --yes in CLI destroy --mode nuke --namespace <ns>', async () => {
    const project = await mkdtemp(join(tmpdir(), 'archimancy-nuke-cli-'));
    try {
      await writeFile(
        join(project, 'package.json'),
        JSON.stringify({
          name: 'neutral-nuke-cli',
          type: 'module',
          archimancy: { entrypoint: 'src/app.ts', context: 'example-cluster' },
        }),
      );
      const stderr: string[] = [];
      const stdout: string[] = [];
      const io = {
        cwd: project,
        stdout: (line: string) => stdout.push(line),
        stderr: (line: string) => stderr.push(line),
      };

      const denied = await runCli(
        ['destroy', '--mode', 'nuke', '--namespace', 'orphan-a', '--context', 'example-cluster'],
        io,
      );
      expect(denied).not.toBe(0);
      expect(stderr.join('\n')).toMatch(/UNSAFE_TEARDOWN_ACKNOWLEDGEMENT_REQUIRED/u);
      expect(mockNukeApplicationNamespaces).not.toHaveBeenCalled();

      const allowed = await runCli(
        ['destroy', '--mode', 'nuke', '--namespace', 'orphan-a', '--context', 'example-cluster', '--yes'],
        io,
      );
      expect(allowed).toBe(0);
      expect(mockNukeApplicationNamespaces).toHaveBeenCalledTimes(1);
      expect(events).toEqual(['nuke:orphan-a']);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it('rejects runApplicationDelete in nuke mode without acknowledgement and prepares storage cleanup before destroy when acknowledged', async () => {
    const project = await mkdtemp(join(tmpdir(), 'archimancy-nuke-delete-'));
    try {
      const typekroDir = join(project, '.archimancy', 'deploy', 'typekro');
      await mkdir(typekroDir, { recursive: true });
      await writeFile(join(typekroDir, 'application-deployment-graph.json'), '{}');
      await writeFile(join(typekroDir, 'typekro-composition.json'), '{}');
      await writeFile(join(project, 'app.ts'), '');

      const io = {
        cwd: project,
        stdout: () => undefined,
        stderr: () => undefined,
      };

      await expect(
        runApplicationDelete(
          'app.ts',
          {
            context: 'example-cluster',
            profile: 'kubernetes',
            mode: 'nuke',
          },
          io,
        ),
      ).rejects.toThrow(/UNSAFE_TEARDOWN_ACKNOWLEDGEMENT_REQUIRED/u);
      expect(events).toEqual([]);
      expect(mockNukeClient.prepareUnsafeStorageCleanup).not.toHaveBeenCalled();
      expect(mockDestroy).not.toHaveBeenCalled();
      expect(mockNukeApplicationNamespaces).not.toHaveBeenCalled();

      const code = await runApplicationDelete(
        'app.ts',
        {
          context: 'example-cluster',
          profile: 'kubernetes',
          mode: 'nuke',
          acknowledgeUnsafeTeardown: true,
        },
        io,
      );
      expect(code).toBe(0);
      expect(events).toEqual([
        'prepare:demo-control',
        'destroy:nuke',
        'wait-deleted',
        'nuke:demo-control',
      ]);

      events.length = 0;
      state.prepareShouldThrow = true;
      const recovered = await runApplicationDelete(
        'app.ts',
        {
          context: 'example-cluster',
          profile: 'kubernetes',
          mode: 'nuke',
          acknowledgeUnsafeTeardown: true,
        },
        io,
      );
      expect(recovered).toBe(0);
      expect(events).toEqual(['prepare:demo-control', 'nuke:demo-control']);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});
