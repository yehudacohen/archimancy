import {
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
} from '@archimancy/archimancy';
import { PutRumEventsCommand, type PutRumEventsCommandInput, RUMClient } from '@aws-sdk/client-rum';

export type AnalyticsRumMeasurement =
  | { readonly kind: 'vital'; readonly metric: 'LCP' | 'INP' | 'CLS'; readonly value: number }
  | { readonly kind: 'error'; readonly category: 'error' | 'unhandledrejection' };

export interface AnalyticsRumRecord {
  readonly id: string;
  readonly occurredAt: string;
  readonly measurement: AnalyticsRumMeasurement;
}

export interface AnalyticsRumProvider {
  readonly kind: 'disabled' | 'cloudwatch';
  readonly send: (record: AnalyticsRumRecord) => Promise<void>;
}

function acceptsRumProvider(value: unknown): value is AnalyticsRumProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  return (kind === 'disabled' || kind === 'cloudwatch') && typeof Reflect.get(value, 'send') === 'function';
}

export const AnalyticsRum = defineApplicationProvider<AnalyticsRumProvider>({
  interface: 'AnalyticsRum',
  version: 'v1',
  accepts: acceptsRumProvider,
}).named('primary');

export type AnalyticsRumOptions = { readonly kind: 'disabled' } | {
  readonly kind: 'cloudwatch';
  readonly region: string;
  readonly monitorId: string;
  readonly applicationVersion: string;
  readonly alias?: string;
};

/** Select a pre-existing monitor through the application profile. */
export function analyticsRum(options: AnalyticsRumOptions) {
  if (options.kind === 'cloudwatch') validateMonitor(options);
  const parameters = options.kind === 'disabled'
    ? { kind: options.kind }
    : {
      kind: options.kind, region: options.region, monitorId: options.monitorId,
      applicationVersion: options.applicationVersion, ...(options.alias ? { alias: options.alias } : {}),
    };
  const runtime = defineApplicationProviderRuntime(AnalyticsRum, {
    implementation: options.kind,
    parameters,
    validate: acceptsRumProvider,
    construct: ({ parameters: selected }) => createAnalyticsRumRuntime(selected),
  });
  return defineApplicationCapabilityImplementation(AnalyticsRum, {
    provider: { package: '@archimancy/runtime-otel', export: 'analyticsRum', version: '0.1.0' },
    configuration: parameters,
    runtimeAdapter: '@archimancy/runtime-otel/analytics-rum',
    readiness: 'analytics-rum.ready.v1',
    migration: 'analytics-rum.migration.v1',
    lifecycle: 'application',
    maturity: 'experimental',
    value: runtime,
  });
}

const vitalTypes = {
  LCP: 'com.amazon.rum.largest_contentful_paint_event',
  INP: 'com.amazon.rum.interaction_to_next_paint_event',
  CLS: 'com.amazon.rum.cumulative_layout_shift_event',
} as const;

export function createAnalyticsRumRuntime(
  options: AnalyticsRumOptions,
  put?: (request: PutRumEventsCommandInput, signal: AbortSignal) => Promise<unknown>,
): AnalyticsRumProvider {
  if (options.kind === 'disabled') return { kind: 'disabled', async send() {} };
  validateMonitor(options);
  const publish = put ?? cloudWatchTransport(options.region);
  return {
    kind: 'cloudwatch',
    async send({ id, occurredAt, measurement }) {
      const timestamp = new Date(occurredAt);
      if (!/^[a-f0-9]{64}$/u.test(id) || !Number.isFinite(timestamp.getTime())) {
        throw new Error('Invalid analytics measurement identity.');
      }
      const eventId = [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20, 32)].join('-');
      const type = measurement.kind === 'vital' ? vitalTypes[measurement.metric] : 'com.amazon.rum.js_error_event';
      const details = measurement.kind === 'vital'
        ? { version: '1.0.0', value: measurement.value }
        : { version: '1.0.0', type: measurement.category, message: 'Browser error' };
      await publish({
        Id: options.monitorId,
        BatchId: eventId,
        AppMonitorDetails: { id: options.monitorId, version: options.applicationVersion },
        UserDetails: {},
        RumEvents: [{ id: eventId, timestamp, type, details: JSON.stringify(details) }],
        ...(options.alias ? { Alias: options.alias } : {}),
      }, AbortSignal.timeout(1_500));
    },
  };
}

function cloudWatchTransport(region: string) {
  const client = new RUMClient({ region, maxAttempts: 1 });
  return (request: PutRumEventsCommandInput, signal: AbortSignal) =>
    client.send(new PutRumEventsCommand(request), { abortSignal: signal });
}

function validateMonitor(options: Extract<AnalyticsRumOptions, { readonly kind: 'cloudwatch' }>) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(options.monitorId)
    || !/^[a-z]{2}(?:-[a-z0-9]+)+-[0-9]+$/u.test(options.region)
    || !/^[a-z0-9._-]{1,64}$/iu.test(options.applicationVersion)
    || (options.alias !== undefined && !/^[a-z0-9._-]{1,255}$/iu.test(options.alias))) {
    throw new Error('Analytics RUM requires a monitor ID, region and application version.');
  }
}
