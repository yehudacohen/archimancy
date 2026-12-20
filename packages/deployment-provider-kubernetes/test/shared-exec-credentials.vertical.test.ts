import { mkdtempSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { KubeConfig } from '@kubernetes/client-node';
import { describe, expect, it } from 'vitest';

import { installSharedKubernetesExecCredentials } from '../src/shared-exec-credentials.js';

function plugin(behavior: 'ok' | 'fail', expiresInMs: number | undefined) {
  const dir = mkdtempSync(join(tmpdir(), 'exec-credential-'));
  const log = join(dir, 'runs');
  const script = join(dir, 'plugin.mjs');
  writeFileSync(script, `
    import { appendFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(log)}, 'run\\n');
    await new Promise(resolve => setTimeout(resolve, 150));
    if (${JSON.stringify(behavior)} === 'fail') { console.error('plugin refused'); process.exit(1); }
    const expiry = ${JSON.stringify(expiresInMs)};
    console.log(JSON.stringify({ apiVersion: 'client.authentication.k8s.io/v1', kind: 'ExecCredential',
      status: { token: 'token-' + process.pid, ...(expiry === undefined ? {} : { expirationTimestamp: new Date(Date.now() + expiry).toISOString() }) } }));
  `);
  appendFileSync(log, '');
  return {
    runs: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).length,
    // Each call returns a fresh KubeConfig, like a client library that builds one per read.
    freshKubeConfig: (userName = 'operator') => {
      const config = new KubeConfig();
      config.loadFromOptions({
        clusters: [{ name: 'cluster', server: 'https://127.0.0.1:1', skipTLSVerify: true }],
        users: [{ name: userName, exec: { apiVersion: 'client.authentication.k8s.io/v1', command: process.execPath, args: [script], interactiveMode: 'Never' } }],
        contexts: [{ name: 'context', cluster: 'cluster', user: userName }],
        currentContext: 'context',
      });
      return config;
    },
  };
}

const authorization = async (config: KubeConfig) => {
  const options: { headers?: Record<string, string> } = {};
  await config.applyToHTTPSOptions(options);
  return options.headers?.Authorization;
};

describe('shared Kubernetes exec credentials', () => {
  installSharedKubernetesExecCredentials({ expirySkewMs: 1_000 });

  it('runs the plugin once for many concurrent fresh clients and reuses the credential afterwards', async () => {
    const fake = plugin('ok', 3_600_000);
    const tokens = await Promise.all(Array.from({ length: 24 }, () => authorization(fake.freshKubeConfig())));
    expect(new Set(tokens).size).toBe(1);
    expect(tokens[0]).toMatch(/^Bearer token-/u);
    expect(await authorization(fake.freshKubeConfig())).toBe(tokens[0]);
    expect(fake.runs()).toBe(1);
  });

  it('runs the plugin again once the credential is near its expiry', async () => {
    const fake = plugin('ok', 1_200);
    await authorization(fake.freshKubeConfig());
    await new Promise(resolve => setTimeout(resolve, 400));
    await authorization(fake.freshKubeConfig());
    expect(fake.runs()).toBe(2);
  });

  it('never shares a credential between different plugin invocations', async () => {
    const first = plugin('ok', 3_600_000);
    const second = plugin('ok', 3_600_000);
    const [a, b] = await Promise.all([authorization(first.freshKubeConfig()), authorization(second.freshKubeConfig())]);
    expect(a).not.toBe(b);
    expect([first.runs(), second.runs()]).toEqual([1, 1]);
  });

  it('does not cache a failed run, so the next client retries', async () => {
    const fake = plugin('fail', undefined);
    await expect(Promise.all([authorization(fake.freshKubeConfig()), authorization(fake.freshKubeConfig())])).rejects.toThrow(/plugin refused/u);
    expect(fake.runs()).toBe(1);
    await expect(authorization(fake.freshKubeConfig())).rejects.toThrow(/plugin refused/u);
    expect(fake.runs()).toBe(2);
  });

  it('is idempotent to install', () => {
    installSharedKubernetesExecCredentials();
    installSharedKubernetesExecCredentials();
  });
});
