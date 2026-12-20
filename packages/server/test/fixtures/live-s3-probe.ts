import { assertClaimedLiveTest } from './claimed-live-test.js';
// Real signed source-owned HEAD and HTTP transport; the peer is a labelled
// neutral status fixture, not an S3 storage engine or Docker custody proof.
import { createServer } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createApplicationLocalS3Artifacts } from '../../../deployment-alchemy/src/local-s3-artifacts.js';
import { assertLocalS3BucketReady } from '../../../deployment-alchemy/src/local-s3-readiness.js';
import { localProviderProbeObservation, type LocalRunningProviderReadinessObservation } from '../../../deployment-alchemy/src/local-provider-readiness-observation.js';
import type { LocalNativeRunningApplication } from '../../src/local-native-execution-dispatch.js';

export async function liveS3Probe(stallMs: number) {
  await assertClaimedLiveTest();
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-signed-head-'))), artifactDirectory = join(root, 'credentials');
  const capability = await createApplicationLocalS3Artifacts(artifactDirectory, async () => {});
  const histogram = monitorEventLoopDelay({ resolution: 10 }); histogram.enable();
  let stalled = false, requests = 0, nextStall = false;
  let latest: LocalRunningProviderReadinessObservation | undefined;
  const failures: LocalRunningProviderReadinessObservation[] = [];
  const server = createServer((request, response) => {
    requests++;
    const auth = request.headers.authorization;
    if (request.method !== 'HEAD' || request.url !== '/neutral-objects'
      || !auth?.startsWith('AWS4-HMAC-SHA256 Credential=' + capability.credentials().accessKeyId + '/')) {
      response.statusCode = 403; response.end(); return;
    }
    if (nextStall) { nextStall = false; stalled = true;
      // Test-only real parent-loop stall; production has no stall/busy hint.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stallMs);
    }
    response.statusCode = 200; response.end();
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw Error('NEUTRAL_HEAD_LISTENER_MISSING');
  const input = { artifactDirectory, bucket: 'neutral-objects', region: 'us-east-1', endpoint: 'http://127.0.0.1:' + address.port };
  const runtime = {
    async checkReady() {
      try { await assertLocalS3BucketReady(input, async () => {}); }
      catch (cause) {
        const probe = localProviderProbeObservation(cause);
        if (probe) {
          // Provider execution/physical custody are inert at this fixture seam;
          // the actual controller, signed probe and parent timing are real.
          latest = Object.freeze({ ...probe, family: 'object-storage', physicalState: 'running',
            memberDigest: createHash('sha256').update('neutral-owned-head-peer').digest('hex') });
          if (failures.length < 8) failures.push(latest);
        }
        throw cause;
      }
    },
    recoveryObservation(): ReturnType<LocalNativeRunningApplication['recoveryObservation']> {
      return { phase: 'runtime-readiness', elapsedMs: latest?.elapsedMs ?? 0,
        backend: { phase: 'providers', check: 'object-storage-readiness', nodeId: 'provider:neutral-objects', elapsedMs: latest?.elapsedMs ?? 0,
          ...(latest ? { providerReadiness: latest } : {}) } };
    },
  };
  let closing: Promise<void> | undefined;
  return { runtime, get requests() { return requests; }, get stalled() { return stalled; },
    get failures() { return [...failures]; }, get parentLoopMaxMs() { return histogram.max / 1e6; },
    async stallNext() { await new Promise(resolve => setTimeout(resolve, 30)); nextStall = true; },
    close() { if (closing) return closing; closing = (async () => { histogram.disable(); server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(cause => cause ? reject(cause) : resolve()));
      await rm(root, { recursive: true, force: true }); })(); return closing; },
  };
}
