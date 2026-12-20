import { randomBytes } from 'node:crypto';
import { readApplicationDiscoveryWorkerInputs, readApplicationDiscoveryWorkerProgress, readApplicationDiscoveryWorkerReply } from './application-discovery-reply.js';
import type { ApplicationDiscoveryInput } from './application-discovery-inputs.js';
import { type ApplicationDiscoveryWorkerStep, applicationDiscoveryWorkerSteps, recordCompilerDiscoveryResultFailure } from './compiler-discovery-failure.js';
import { snapshotApplicationDiscoveryConfiguration } from './application-discovery-configuration.js';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Result } from '@archimancy/core';
import { createDiscoveryScratchDirectory, discoveryTemporaryRoot } from './entrypoint-discovery-cleanup.js';
import type { DiscoveredApplicationGraph } from './index.js';
import type { DeclaredLocalWebArtifactRoot } from '../application-host/index.js';

/** Discovery owns authored module caches; only structured graph metadata escapes. */
export async function discoverApplicationGraphInWorker(
  entrypoint: string,
  compositionName: string | undefined,
  options: {
    readonly hosted?: boolean;
    readonly timeoutMs?: number;
    readonly profile?: string;
    readonly installationSpec?: Readonly<Record<string, unknown>>;
    readonly configuration?: Readonly<Record<string, string | undefined>>;
    readonly configurationResolution?: 'values' | 'shape' | 'role-bootstrap-shape';
    readonly ignorePrebuiltWebArtifacts?: true;
    readonly declaredWebArtifactRoot?: DeclaredLocalWebArtifactRoot;
    /** Receives the successful reply's witnessed module inputs, when complete. */
    readonly onInputs?: (inputs: readonly ApplicationDiscoveryInput[]) => void;
  },
): Promise<Result<DiscoveredApplicationGraph>> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    return failure('Isolated application discovery timeoutMs must be a positive integer at most 2147483647.');
  }
  let directory: string | undefined;
  let worker: Worker | undefined;
  try {
    const configuration = snapshotApplicationDiscoveryConfiguration(options.configuration);
    const root = discoveryTemporaryRoot();
    directory = await createDiscoveryScratchDirectory(root, 'isolated-discovery-');
    // The worker is a maintained emitted package artifact. Self-resolution keeps
    // it in this exact compiler package, including when a source test calls us.
    const requestId = randomBytes(32).toString('hex');
    const workerUrl = new URL('./pipeline/application-discovery-worker.js', import.meta.resolve('@archimancy/compiler'));
    worker = new Worker(workerUrl, {
      workerData: {
        requestId,
        directory,
        entrypoint,
        compositionName,
        hosted: options.hosted,
        profile: options.profile,
        installationSpec: options.installationSpec,
        configuration,
        configurationResolution: options.configurationResolution ?? 'values',
        ...(options.ignorePrebuiltWebArtifacts ? { ignorePrebuiltWebArtifacts: true } : {}),
        ...(options.declaredWebArtifactRoot ? { declaredWebArtifactRoot: options.declaredWebArtifactRoot } : {}),
      },
      ...(options.ignorePrebuiltWebArtifacts ? { stdout: true, stderr: true } : {}),
    });
    if (options.ignorePrebuiltWebArtifacts) {
      worker.stdout.resume();
      worker.stderr.resume();
    }
    const running = worker;
    return await new Promise<Result<DiscoveredApplicationGraph>>((resolve) => {
      let step: ApplicationDiscoveryWorkerStep = 'startup';
      let finished = false;
      const finish = (result: Result<DiscoveredApplicationGraph>) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => finish(recordCompilerDiscoveryResultFailure(
        failure(`Isolated application discovery exceeded ${timeoutMs}ms.`), 'worker-timeout', undefined, step,
      )), timeoutMs);
      running.on('message', (value: unknown) => {
        if (finished) return;
        const progress = readApplicationDiscoveryWorkerProgress(value, requestId);
        if (progress !== undefined) {
          if (applicationDiscoveryWorkerSteps.indexOf(progress) > applicationDiscoveryWorkerSteps.indexOf(step)) step = progress;
          return;
        }
        const result = readApplicationDiscoveryWorkerReply<DiscoveredApplicationGraph>(value, requestId);
        const inputs = result?.ok ? readApplicationDiscoveryWorkerInputs(value, requestId) : undefined;
        if (inputs) options.onInputs?.(inputs);
        finish(result ?? failure('Isolated application discovery returned invalid metadata.'));
      });
      running.once('error', (error) => finish(failure(`Isolated application discovery failed: ${error.message || error.name || String(error)}`)));
      running.once('exit', (code) => finish(failure(`Isolated application discovery exited before returning metadata (${code}).`)));
    });
  } catch (error) {
    return failure(`Isolated application discovery failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await worker?.terminate();
    // @environment user ARCHIMANCY_KEEP_TMP
    if (directory && process.env.ARCHIMANCY_KEEP_TMP !== '1') await rm(directory, { recursive: true, force: true });
  }
}

function failure(message: string): Result<never> {
  return { ok: false, error: { code: 'BUNDLE_INVALID', message, severity: 'error', context: {} } };
}
