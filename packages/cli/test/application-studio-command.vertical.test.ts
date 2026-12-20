import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevelopmentDaemon } from '@archimancy/dev';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildLocalStudioDatabaseBranchPlan,
  createLocalDevStudioMount,
  formatDevStudioBanner,
  runApplicationStudioBranch,
  runApplicationStudioStatus,
} from '../src/application-studio-command.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('archimancy studio CLI commands & dev Studio banner', () => {
  it('formats the loopback Studio URL and session token cleanly for archimancy dev startup', () => {
    const banner = formatDevStudioBanner({
      daemonOrigin: 'http://127.0.0.1:4388',
      sessionToken: 'tok_test_studio_123',
      appOrigin: 'http://127.0.0.1:5173',
    });
    expect(banner).toContain('Archimancy Studio: http://127.0.0.1:4388/__studio');
    expect(banner).toContain('Studio session token: tok_test_studio_123');
    expect(banner).toContain('Studio preview target: http://127.0.0.1:5173');
  });

  it('reports Studio workspace, loopback daemon reachability, and live telemetry via archimancy studio status', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-cli-studio-status-'));
    tempDirs.push(dir);
    await writeFile(
      join(dir, 'studio.workspace.json'),
      JSON.stringify({
        name: 'demo-workbench',
        repos: [
          { id: 'backend', path: '.', kind: 'archimancy', defaultSelected: true },
          { id: 'web', path: './web', kind: 'design-system' },
        ],
      }),
      'utf8',
    );
    const obsRunDir = join(dir, '.archimancy', 'local-build', 'owner-diagnostics', 'admission-observations', 'run-1');
    await mkdir(obsRunDir, { recursive: true });
    await writeFile(
      join(obsRunDir, 'latest.json'),
      JSON.stringify({
        sequence: 1,
        observation: {
          elapsedMs: 840,
          phases: [{ phase: 'bundling', durationMs: 520 }, { phase: 'ready-commit', durationMs: 320 }],
        },
      }),
      'utf8',
    );

    const lines: string[] = [];
    const code = await runApplicationStudioStatus(
      {
        portalPort: 4388,
        json: true,
        fetchImpl: async () => new Response('<html>studio</html>', { status: 200 }),
      },
      { cwd: dir, stdout: (line) => lines.push(line), stderr: () => {} },
    );

    expect(code).toBe(0);
    // typecast: parses machine-readable JSON stdout emitted by runApplicationStudioStatus.
    const parsed = JSON.parse(lines.join('\n')) as {
      readonly apiVersion: string;
      readonly studioUrl: string;
      readonly daemonReachable: boolean;
      readonly workspace: { readonly name: string; readonly repoIds: readonly string[] };
      readonly telemetry: { readonly runCount: number; readonly latestWaterfall?: { readonly totalMs: number } };
    };
    expect(parsed.apiVersion).toBe('archimancy.studioStatus/v1alpha1');
    expect(parsed.studioUrl).toBe('http://127.0.0.1:4388/__studio');
    expect(parsed.daemonReachable).toBe(true);
    expect(parsed.workspace.name).toBe('demo-workbench');
    expect(parsed.workspace.repoIds).toEqual(['backend', 'web']);
    expect(parsed.telemetry.runCount).toBe(1);
    expect(parsed.telemetry.latestWaterfall?.totalMs).toBe(840);
  });

  it('plans and executes local PostgreSQL template COW branches via archimancy studio branch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-cli-studio-branch-'));
    tempDirs.push(dir);

    const plan = buildLocalStudioDatabaseBranchPlan({
      name: 'feat-cards',
      database: 'application',
      ownerRole: 'archimancy',
    });
    expect(plan.createdBranchDatabaseName).toBe('application_feat_cards');
    expect(plan.localTemplate?.sqlStatements).toEqual([
      'CREATE DATABASE "application_feat_cards" WITH TEMPLATE "application" OWNER "archimancy";',
    ]);

    const executedSql: string[] = [];
    const out: string[] = [];
    const code = await runApplicationStudioBranch(
      {
        name: 'feat-cards',
        database: 'application',
        ownerRole: 'archimancy',
        execute: true,
        json: true,
        runner: {
          async query(statement) {
            executedSql.push(statement);
          },
        },
      },
      { cwd: dir, stdout: (line) => out.push(line), stderr: () => {} },
    );
    expect(code).toBe(0);
    expect(executedSql).toEqual([
      'CREATE DATABASE "application_feat_cards" WITH TEMPLATE "application" OWNER "archimancy";',
    ]);
    // typecast: parses machine-readable JSON stdout emitted by runApplicationStudioBranch.
    const report = JSON.parse(out.join('\n')) as { readonly executed: boolean };
    expect(report.executed).toBe(true);

    // Fails closed on non-loopback PostgreSQL URL
    await expect(
      runApplicationStudioBranch(
        {
          name: 'feat-remote',
          execute: true,
          sourceUrl: 'postgres://user:pass@db.example.com:5432/application',
        },
        { cwd: dir, stdout: () => {}, stderr: () => {} },
      ),
    ).rejects.toThrow('STUDIO_CLI_NON_LOOPBACK_FORBIDDEN');
  });

  it('mounts local dev Studio cleanly onto @archimancy/dev daemon for /__studio and /v1/studio/snapshot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-cli-studio-mount-'));
    tempDirs.push(dir);

    const binding = await createLocalDevStudioMount({
      projectName: 'local-demo',
      workspaceRoot: dir,
    });
    const daemon = await createDevelopmentDaemon({
      projectName: 'local-demo',
      workspaceRoot: dir,
      revision: 'rev-1',
      target: 'local',
      port: 0,
      studio: binding.mount,
    });

    try {
      const htmlAsset = await binding.mount.serveAsset('/', { scriptNonce: 'nonce-123' });
      expect(htmlAsset?.status).toBe(200);
      expect(String(htmlAsset?.body)).toContain('nonce-123');

      const overlayAsset = await binding.mount.serveAsset('/overlay.js', { scriptNonce: 'nonce-123' });
      expect(overlayAsset?.status).toBe(200);
      expect(String(overlayAsset?.body)).toContain('archimancy.studio.overlay/v1');

      const snap = await binding.mount.handleApi?.({
        method: 'GET',
        pathname: '/snapshot',
        searchParams: new URLSearchParams(),
      });
      expect(snap?.status).toBe(200);
      expect(daemon.sessionToken.length).toBeGreaterThan(10);
    } finally {
      binding.streamer.stop();
      await daemon.stop();
    }
  });
});
