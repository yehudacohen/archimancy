import {
  type ApplicationDatabaseBinding,
  type ApplicationTaskQueryFunctions,
  applicationGraphFor,
  type KubernetesApplicationBuilder,
  workflow,
} from '@archimancy/archimancy';
import { type } from 'arktype';
import { analyticsConsent, analyticsEvents } from './schema.js';
import { readExpiredAnalytics } from './snapshot.js';

const cutoff = type({ before: 'string.date.iso' });
const maintenance = {
  input: type({}),
  output: type({ events: 'number.integer >= 0', grants: 'number.integer >= 0' }),
};

export interface AnalyticsRetentionSizing {
  readonly memoryRequestMiB?: number;
  readonly resources?: {
    readonly requests?: { readonly cpu?: string; readonly memory?: string };
    readonly limits?: { readonly cpu?: string; readonly memory?: string };
  };
}

export function installAnalyticsRetention(
  application: KubernetesApplicationBuilder<object, object>,
  database: ApplicationDatabaseBinding,
  name: string,
  sizing?: AnalyticsRetentionSizing,
) {
  const owner = application.serviceIdentity('analytics-retention');
  const identity = owner.identity.id;
  const expired = analyticsEvents.view({
    input: cutoff,
    output: type({ events: 'string[]', grants: 'string[]' }),
    reads: [analyticsEvents, analyticsConsent],
    database,
    authorize: ({ principal }) => principal.kind === 'service' && principal.identity?.id === identity,
    __generatedSources: {
      authorize: {
        source: `({ principal }) => principal.kind === 'service' && principal.identity?.id === ${JSON.stringify(identity)}`,
      },
      run: {
        source: `({ input, context, database }) => readExpiredAnalytics(context.database(database), ${JSON.stringify(name)}, input.before)`,
        invocation: 'request',
        dependencies: {
          source: "import { readExpiredAnalytics } from '@archimancy/usage/analytics-query-runtime';",
          resolveDir: process.cwd(),
        },
      },
    },
  }, async function expiredAnalytics(input, context) {
    return readExpiredAnalytics(context.database(database), name, input.before);
  });
  owner.can(expired, analyticsEvents.delete.all(), analyticsConsent.delete.all());
  application.gateway('analytics-retention', {
    visibility: 'internal',
    queries: [expired],
    deployment: {
      // Read the builder's preview without replaying the unfinished composition.
      namespace: applicationGraphFor(application)?.metadata.namespace ?? 'default',
      authenticate: () => { throw new Error('Analytics retention requires signed workload admission.'); },
      ...(sizing?.memoryRequestMiB === undefined ? {} : { memoryRequestMiB: sizing.memoryRequestMiB }),
      ...(sizing?.resources === undefined ? {} : { resources: sizing.resources }),
    },
  });

  analyticsConsent.delete.beforeCommit({}, (grant, _input, context) => {
    if (Date.parse(grant.value.expiresAt) > Date.parse(context.now)) {
      throw new Error('analytics.grant_still_active');
    }
  });
  const prune = application.workflow(workflow('analytics.prune-batch.v1', maintenance), {
    identity: owner,
    authority: [analyticsEvents.delete.all(), analyticsConsent.delete.all()],
    queries: { expired },
    __generatedCalls: [analyticsEvents.deleteMany, analyticsConsent.deleteMany],
    __generatedBindings: { analyticsEvents, analyticsConsent },
  }, async (_input, context: { readonly queries: ApplicationTaskQueryFunctions<{ expired: typeof expired }> }) => {
    const before = new Date().toISOString();
    let events = 0;
    let grants = 0;
    for (let batch = 0; batch < 20; batch++) {
      const next = await context.queries.expired({ before });
      if (next.events.length) await analyticsEvents.deleteMany({ identities: next.events });
      if (next.grants.length) await analyticsConsent.deleteMany({ identities: next.grants });
      events += next.events.length;
      grants += next.grants.length;
      // The final event batch can make another set of expired grants eligible.
      if (!next.events.length && next.grants.length < 100) break;
    }
    return { events, grants };
  });

  return application.workflow('analytics.retention.v1', maintenance, {
    crons: [{ name: 'analytics-expiry', expression: '0 * * * *', input: {} }],
    __generatedCalls: [prune],
    __generatedBindings: { prune },
  }, async () => prune({}));
}
