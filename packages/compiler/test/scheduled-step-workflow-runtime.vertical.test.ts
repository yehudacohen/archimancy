import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

/** Inert values for the declared environment; nothing listens at these loopback addresses. */
function nativeEnvironment(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map(name => [name, /URL$/u.test(name) ? 'postgres://inert:inert@127.0.0.1:1/inert'
    : /HOST_PORT$/u.test(name) ? '127.0.0.1:1' : /TLS_STRATEGY$/u.test(name) ? 'none' : 'k'.repeat(43)]));
}

function inertWorkflowToken(): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ sub: 'inert', server_url: 'http://127.0.0.1:1', grpc_broadcast_address: '127.0.0.1:1' })}.inert`;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('Missing a free port');
  return address.port;
}

it('starts a schedule that drives a single-step workflow inside the generated schedule-control runtime', async () => {
  const entrypoint = new URL('./fixtures/native-local-scheduled-step-workflow.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const step = graph.nodes.find(node => node.id === 'task-handler.native.scheduled-step.label.v1.step');
  expect(step).toMatchObject({ kind: 'taskHandler' });
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-scheduled-step-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir, executionTarget: 'local' });
    const control = artifacts.find(artifact => artifact.kind === 'scheduleControlWorker');
    if (!control) throw new Error('Missing the generated schedule-control runtime');
    const port = await freePort();
    const child = spawn(process.execPath, [control.sourcePath], {
      env: { PATH: process.env.PATH ?? '', ...nativeEnvironment(control.requiredNativeEnvironment?.environmentNames ?? []),
        ARCHIMANCY_HTTP_PORT: String(port), ARCHIMANCY_APPLICATION_NAME: graph.metadata.name, ARCHIMANCY_NAMESPACE: 'default',
        ARCHIMANCY_ENVIRONMENT_ID: 'default', ARCHIMANCY_DEPLOYMENT_TARGET: 'local', ARCHIMANCY_INTERNAL_OPERATION_SECRET: 'k'.repeat(43),
        HATCHET_CLIENT_HOST_PORT: '127.0.0.1:1', HATCHET_CLIENT_API_URL: 'http://127.0.0.1:1', HATCHET_CLIENT_TLS_STRATEGY: 'none',
        HATCHET_CLIENT_TOKEN: inertWorkflowToken(), ARCHIMANCY_SCHEDULE_DATABASE_URL: 'postgres://inert:inert@127.0.0.1:1/inert' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.on('data', chunk => { logs += String(chunk); });
    child.stderr.on('data', chunk => { logs += String(chunk); });
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
    try {
      // Module entry replays the schedule's closure, including the step registration.
      // The runtime then registers its schedules with the (inert) workflow engine.
      const registering = await Promise.race([exited.then(() => false), (async () => {
        for (let attempt = 0; attempt < 400; attempt++) {
          if (logs.includes('AdminService/PutWorkflow')) return true;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return false;
      })()]);
      expect(logs).not.toContain('module-scope identifier');
      expect(registering, logs.slice(-2000)).toBe(true);
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill('SIGTERM');
      await exited;
    }
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 180_000);
