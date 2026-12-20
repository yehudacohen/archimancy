import * as AwsRetry from '@distilled.cloud/aws/Retry';
import { performance } from 'node:perf_hooks';
import * as Cause from 'effect/Cause';
import { registerLocalProviderProbeObservation, localProviderTransportOutcome, type LocalProviderProbeOutcome } from './local-provider-readiness-observation.js';
import * as s3 from '@distilled.cloud/aws/s3';
import { fromCredentials } from 'alchemy/AWS/Credentials';
import { of as endpointLayer } from 'alchemy/AWS/Endpoint';
import { of as regionLayer } from 'alchemy/AWS/Region';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as FetchHttpClient from 'effect/unstable/http/FetchHttpClient';
import { readApplicationLocalS3Artifacts } from './local-s3-artifacts.js';

interface Props { readonly bucket: string; readonly endpoint: string; readonly region: string; readonly artifactDirectory: string; readonly containerId: string; }
export interface Readiness extends Resource<'Archimancy.Local.S3Readiness', Props, { readonly name: string }> {}
export const ApplicationLocalS3Readiness = Resource<Readiness>('Archimancy.Local.S3Readiness');

/** Authenticated observation only; credential/request causes never escape this seam. */
export async function assertLocalS3BucketReady(input: Omit<Props, 'containerId'>, assertCurrent: () => Promise<void>, wait = false): Promise<void> {
  let endpoint: URL;
  try { endpoint = new URL(input.endpoint); } catch { throw new Error('LOCAL_OBJECT_STORAGE_READINESS_CONFIGURATION_INVALID'); }
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port
    || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
    || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(input.bucket) || !/^[A-Za-z0-9_-]+$/u.test(input.region)) {
    throw new Error('LOCAL_OBJECT_STORAGE_READINESS_CONFIGURATION_INVALID');
  }
  const credentials = (await readApplicationLocalS3Artifacts(input.artifactDirectory, assertCurrent)).credentials();
  const deadline = Date.now() + (wait ? 30000 : 0);
  for (;;) {
    await assertCurrent();
    const began = performance.now();
    let status: number | undefined, transportOutcome: LocalProviderProbeOutcome = 'probe-unavailable';
    const observedFetch = Object.assign(async (request: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
      try { const response = await globalThis.fetch(request, init);
        status = response.status; return response;
      } catch (cause) { transportOutcome = localProviderTransportOutcome(cause); throw cause; }
    }, { preconnect: globalThis.fetch.preconnect });
    const outcome = await Effect.runPromise(s3.headBucket({ Bucket: input.bucket }).pipe(
      AwsRetry.none,
      Effect.provide(Layer.mergeAll(fromCredentials(credentials, input.region), regionLayer(input.region),
        endpointLayer(input.endpoint), FetchHttpClient.layer.pipe(Layer.provide(Layer.mergeAll(
          Layer.succeed(FetchHttpClient.RequestInit, { redirect: 'error' }), Layer.succeed(FetchHttpClient.Fetch, observedFetch)))))),
      Effect.timeout(2000), Effect.matchCause({
        onSuccess: (): 'ready' => 'ready',
        onFailure: (cause): LocalProviderProbeOutcome => {
          if (cause.reasons.some(reason => Cause.isFailReason(reason) && Cause.isTimeoutError(reason.error))) return 'timed-out';
          if (status === 404) return 'not-found';
          if (status === 401 || status === 403) return 'access-denied';
          if (status !== undefined) return 'not-ready';
          return transportOutcome;
        },
      })));
    await assertCurrent();
    const elapsedMs = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - began)));
    if (outcome === 'ready' && elapsedMs < 2000) return;
    if (!wait || Date.now() >= deadline) {
      const cause = new Error('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY');
      registerLocalProviderProbeObservation(cause, { check: 'bucket-head', outcome: outcome === 'ready' ? 'late-success' : outcome,
        elapsedMs, deadlineMs: 2000, ...(status === undefined ? {} : { httpStatus: status }) });
      throw cause;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/** The readiness resource is part of the application's existing provider collection. */
export function applicationLocalS3ReadinessProvider(assertCurrent: () => Promise<void>) {
  return LocalProvider.make(ApplicationLocalS3Readiness, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<Readiness, LocalProvider.DefaultLocalConfig<Readiness>>) => Effect.gen(function* () {
      if (!/^[a-f0-9]{64}$/u.test(news.containerId)) throw new Error('LOCAL_OBJECT_STORAGE_CONTAINER_IDENTITY_INVALID');
      yield* Effect.promise(() => assertLocalS3BucketReady(news, assertCurrent, true));
      return { name: news.bucket };
    }),
  }));
}
