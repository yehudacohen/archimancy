import {
  type ApplicationDatabaseBinding,
  type ApplicationQualifiedProviderBinding,
  type KubernetesApplicationScope,
  module,
  privateProviderOperation,
} from '@archimancy/archimancy';
import { type AnalyticsDefinition, type AnalyticsEvents, applicationAnalyticsPath } from '@archimancy/client/analytics';
import { applicationAuthorityAudit } from '@archimancy/operations/audit-schema';
import type { AnalyticsRumProvider, AnalyticsRumRecord } from '@archimancy/runtime-otel/analytics-rum';
import { type } from 'arktype';
import { type AnalyticsIngressOptions, analyticsIntakeEvent, parseAnalyticsIntake, readRumMeasurement, validateAnalyticsDefinition } from './analytics/request.js';
import { installAnalyticsRetention } from './analytics/retention.js';
import { analyticsConsent, analyticsEvents, applicationAnalyticsSchema } from './analytics/schema.js';
import { authorizeAnalyticsSnapshot, readAnalyticsSnapshot } from './analytics/snapshot.js';
import { type AnalyticsStoragePolicy, storeAnalyticsIntake } from './analytics/storage.js';

export { applicationAnalyticsSchema } from './analytics/schema.js';
export { type AnalyticsServerEventOptions, type AnalyticsStorageModels, recordAnalyticsEvent } from './analytics/storage.js';

export interface AnalyticsOptions extends AnalyticsIngressOptions {
  /** A database bound to the selected profile's PostgreSQL provider. */
  readonly database: ApplicationDatabaseBinding;
  readonly operatorRole?: string;
  readonly requestsPerMinute?: number;
  /** Require a provider-admitted interactive identity in addition to the role. */
  readonly interactiveOperators?: boolean;
  /** Optional consented web-vitals and error sink selected by profile. */
  readonly rum?: ApplicationQualifiedProviderBinding<AnalyticsRumProvider>;
  /** Optional independent steady-state memory request in MiB for the analytics HTTP server and retention gateway. */
  readonly memoryRequestMiB?: number;
  /** Optional Kubernetes resource request/limit overrides for the analytics HTTP server and retention gateway. */
  readonly resources?: {
    readonly requests?: { readonly cpu?: string; readonly memory?: string };
    readonly limits?: { readonly cpu?: string; readonly memory?: string };
  };
}

const input = type({ 'days?': '1 <= number.integer <= 90', '+': 'reject' });
const count = 'number.integer >= 0';
const dimension = type({ value: 'string', count }).array();
const output = type({
  from: 'string',
  until: 'string',
  visits: count,
  pageViews: count,
  pages: dimension,
  referrers: dimension,
  utm: dimension,
  devices: dimension,
  countries: dimension,
  funnel: type({ event: 'string', reached: count }).array(),
  conversions: type({ name: 'string', count }).array(),
  events: dimension,
  tools: dimension,
});

/** Optional first-party analytics over the application's selected PostgreSQL binding. */
export function analytics<const T extends AnalyticsEvents>(
  definition: AnalyticsDefinition<T>,
  options: AnalyticsOptions,
) {
  const {
    database, operatorRole = 'application-operator', interactiveOperators = false,
    requestsPerMinute = 600, rum, memoryRequestMiB, resources, ...ingress
  } = options;
  validateAnalyticsDefinition(definition, ingress);
  const retentionDays = definition.retentionDays ?? 30;
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
    throw new Error('Analytics retention must be between 1 and 365 days.');
  }
  if (!Number.isSafeInteger(requestsPerMinute) || requestsPerMinute < 1 || requestsPerMinute > 60_000) {
    throw new Error('Analytics intake requires a budget between 1 and 60,000 requests per minute.');
  }
  const policy = { application: definition.name, consentVersion: definition.consentVersion, retentionDays };

  return module('analytics', { schema: applicationAnalyticsSchema }, application => {
    if (application.name !== definition.name) {
      throw new Error('Analytics metadata name must match the owning application.');
    }
    // The intake callback snapshots absent configuration as JSON during discovery.
    const forwardRum = rum
      ? privateProviderOperation<AnalyticsRumProvider, [AnalyticsRumRecord], Promise<void>>(rum, 'send')
      : null;
    const sizing = {
      ...(memoryRequestMiB === undefined ? {} : { memoryRequestMiB }),
      ...(resources === undefined ? {} : { resources }),
    };
    const intake = installAnalyticsIntake(application, definition, ingress, policy, requestsPerMinute, forwardRum, sizing);
    const audit = definition.mcp ? application.model(applicationAuthorityAudit, {
      name: 'AuthorityAudit',
      database,
      identity: ['id'],
      revision: false,
    }) : undefined;
    const snapshot = analyticsEvents.view({
      input,
      output,
      database,
      reads: [analyticsEvents, analyticsConsent, ...(audit ? [audit] : [])],
      authorize: ({ principal }) => authorizeAnalyticsSnapshot(principal, operatorRole, interactiveOperators),
      budgets: { timeoutMs: 3000, maxRows: 180, maxResultBytes: 48_000 },
      __generatedSources: {
        authorize: {
          source: `({ principal }) => authorizeAnalyticsSnapshot(principal, ${JSON.stringify(operatorRole)}, ${interactiveOperators})`,
          dependencies: {
            source: "import { authorizeAnalyticsSnapshot } from '@archimancy/usage/analytics-query-runtime';",
            resolveDir: process.cwd(),
          },
        },
        run: {
          invocation: 'request',
          source: `({ context, input, database }) => readAnalyticsSnapshot(context.database(database), ${JSON.stringify(definition)}, input.days ?? 7)`,
          dependencies: {
            source: "import { readAnalyticsSnapshot } from '@archimancy/usage/analytics-query-runtime';",
            resolveDir: process.cwd(),
          },
        },
      },
    }, async function analyticsSnapshot(filters, context) {
      return readAnalyticsSnapshot(context.database(database), definition, filters.days ?? 7);
    });

    application.role(operatorRole).can(snapshot);
    installAnalyticsRetention(application, database, definition.name, sizing);
    return { intake, snapshot };
  });
}

function installAnalyticsIntake<T extends AnalyticsEvents>(
  application: KubernetesApplicationScope,
  definition: AnalyticsDefinition<T>,
  ingress: AnalyticsIngressOptions,
  policy: AnalyticsStoragePolicy,
  requestsPerMinute: number,
  forwardRum: AnalyticsRumProvider['send'] | null,
  sizing?: Pick<AnalyticsOptions, 'memoryRequestMiB' | 'resources'>,
) {
  const http = application.http('analytics', {
    maxRequestBodyBytes: 4_096,
    mutationRateLimit: { maxRequests: requestsPerMinute, windowSeconds: 60 },
    ...(sizing?.memoryRequestMiB === undefined ? {} : { memoryRequestMiB: sizing.memoryRequestMiB }),
    ...(sizing?.resources === undefined ? {} : { workloadResources: sizing.resources }),
  });
  return http.webhook('analytics-events', applicationAnalyticsPath, {
    event: analyticsIntakeEvent,
    output: type({ accepted: 'true' }),
    authenticate: request => parseAnalyticsIntake(definition, ingress, request),
    __generatedCalls: [
      analyticsEvents.get,
      analyticsEvents.insert,
      analyticsConsent.get,
      analyticsConsent.insert,
      analyticsConsent.edit,
      ...(forwardRum ? [forwardRum] : []),
    ],
    __generatedBindings: {
      analyticsEvents,
      analyticsConsent,
      ...(forwardRum ? { forwardRum } : {}),
    },
  }, async ({ input: event }) => {
    await storeAnalyticsIntake(policy, event, { analyticsEvents, analyticsConsent });
    if (forwardRum && event.action === 'track' && event.consent) {
      const measurement = readRumMeasurement(event.event, event.properties);
      if (measurement) {
        // The first-party receipt is already committed. A forwarding outage must not affect it.
        await forwardRum({ id: event.id, occurredAt: new Date().toISOString(), measurement }).catch(() => {});
      }
    }
    return { accepted: true };
  }).public();
}
