import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { runApplicationSizeCommand } from '../src/application-size-command.js';

describe('archimancy size CLI command', () => {
  it('reads metrics-server + recommendation-only VPA samples and writes a committed sizing file plus optional updateMode=Off VPA manifests', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'archimancy-size-cli-'));
    try {
      const metricsPath = join(workdir, 'pod-metrics.json');
      const vpaPath = join(workdir, 'vpa-list.json');
      await writeFile(metricsPath, JSON.stringify({
        kind: 'PodMetricsList',
        items: [
          {
            metadata: { name: 'sample-worker-5d4f6b7c8-x9y2z', labels: { 'app.kubernetes.io/name': 'sample-worker' } },
            timestamp: '2026-12-08T00:00:00Z',
            containers: [{ name: 'runtime', usage: { cpu: '8m', memory: '210Mi' } }],
          },
        ],
      }), 'utf8');
      await writeFile(vpaPath, JSON.stringify({
        items: [
          {
            metadata: { name: 'sample-worker-vpa' },
            spec: { targetRef: { kind: 'Deployment', name: 'sample-worker' }, updatePolicy: { updateMode: 'Off' } },
            status: {
              recommendation: {
                containerRecommendations: [{
                  containerName: 'runtime',
                  target: { cpu: '15m', memory: '240Mi' },
                  upperBound: { cpu: '250m', memory: '512Mi' },
                }],
              },
            },
          },
        ],
      }), 'utf8');

      const outLines: string[] = [];
      const errLines: string[] = [];
      const exitCode = await runApplicationSizeCommand(
        {
          namespace: 'sample-staging',
          metricsFile: 'pod-metrics.json',
          vpaFile: 'vpa-list.json',
          out: 'archimancy.sizing.json',
          emitVpa: 'vpa-recommendations.yaml',
        },
        {
          cwd: workdir,
          stdout: (line) => outLines.push(line),
          stderr: (line) => errLines.push(line),
        },
        { now: () => '2026-12-08T01:00:00.000Z' },
      );

      expect(exitCode).toBe(0);
      expect(errLines).toEqual([]);
      expect(outLines.join('\n')).toContain('sample-worker');

      const written = JSON.parse(await readFile(join(workdir, 'archimancy.sizing.json'), 'utf8'));
      expect(written).toMatchObject({
        apiVersion: 'archimancy.workloadSizing/v1alpha1',
        namespace: 'sample-staging',
        generatedAt: '2026-12-08T01:00:00.000Z',
        source: 'combined',
        workloads: {
          'sample-worker': {
            requests: { cpu: '15m', memory: '288Mi' },
            limits: { cpu: '250m', memory: '576Mi' },
          },
        },
      });

      const vpaDoc = parseYaml(await readFile(join(workdir, 'vpa-recommendations.yaml'), 'utf8'));
      expect(vpaDoc).toMatchObject({
        apiVersion: 'autoscaling.k8s.io/v1',
        kind: 'VerticalPodAutoscaler',
        spec: {
          targetRef: { kind: 'Deployment', name: 'sample-worker' },
          updatePolicy: { updateMode: 'Off' },
        },
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it('refuses VPA objects that enable Auto/evicting updateMode', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'archimancy-size-vpa-refusal-'));
    try {
      await writeFile(join(workdir, 'unsafe-vpa.json'), JSON.stringify({
        items: [{
          metadata: { name: 'unsafe-vpa' },
          spec: { targetRef: { kind: 'Deployment', name: 'sample-api' }, updatePolicy: { updateMode: 'Auto' } },
        }],
      }), 'utf8');

      await expect(runApplicationSizeCommand(
        { source: 'vpa', vpaFile: 'unsafe-vpa.json', dryRun: true },
        { cwd: workdir, stdout: () => {}, stderr: () => {} },
      )).rejects.toThrow(/VPA_UPDATE_MODE_FORBIDDEN/u);
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });
});
