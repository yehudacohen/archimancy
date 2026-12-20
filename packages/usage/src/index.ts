import {
  type ApplicationModelCommandContext,
  type ApplicationRelationalModel,
  defineApplicationProviderAccountingBinding,
  module,
  type PromotedDrizzleTable,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import {
  applicationBudgetReservations,
  applicationEntitlements,
  applicationProviderCalls,
  applicationProviderCostRecords,
  applicationUsageFacts,
  applicationUsageSchema,
} from './schema.js';
import type { ApplicationProviderCallAccountingHandle } from './provider-accounting.js';

export * from './provider-accounting-api.js';
export * from './schema.js';

function installUsage() {
  const rejectProviderCallMutation = async () => {
    throw new Error(
      'Provider calls are writable only through the provider-accounting authority.',
    );
  };
  const rejectProviderCostMutation = async () => {
    throw new Error(
      'Provider cost records are writable only through the provider-accounting authority.',
    );
  };
  applicationProviderCalls.create.beforeCommit({}, rejectProviderCallMutation);
  applicationProviderCalls.update.beforeCommit({}, rejectProviderCallMutation);
  applicationProviderCalls.delete.beforeCommit({}, rejectProviderCallMutation);
  applicationProviderCostRecords.create.beforeCommit(
    {},
    rejectProviderCostMutation,
  );
  applicationProviderCostRecords.update.beforeCommit({}, async () => {
    throw new Error(
      'Provider cost records are writable only through the provider-accounting authority.',
    );
  });
  applicationProviderCostRecords.delete.beforeCommit({}, async () => {
    throw new Error(
      'Provider cost records are writable only through the provider-accounting authority.',
    );
  });
  const rejectBudgetReservationMutation = async () => {
    throw new Error(
      'Budget reservations are writable only through the budget-reservation authority.',
    );
  };
  applicationBudgetReservations.create.beforeCommit({}, rejectBudgetReservationMutation);
  applicationBudgetReservations.update.beforeCommit({}, rejectBudgetReservationMutation);
  applicationBudgetReservations.delete.beforeCommit({}, rejectBudgetReservationMutation);
  return {
    // app.include() registers this schema before installation.
    // typecast: preserve the promoted model facets on the same Drizzle values.
    UsageFact: applicationUsageFacts as ApplicationRelationalModel<
      typeof applicationUsageFacts
    >,
    // typecast: module installation retains the promoted table identity.
    Entitlement: applicationEntitlements as PromotedDrizzleTable<
      typeof applicationEntitlements
    >,
    // typecast: app.include() promotes these accounting tables to the same registered relational-model facets.
    ProviderCall: applicationProviderCalls as ApplicationRelationalModel<
      typeof applicationProviderCalls
    >,
    ProviderCostRecord:
      // typecast: app.include() preserves the registered cost model facets on this Drizzle table.
      applicationProviderCostRecords as ApplicationRelationalModel<
        typeof applicationProviderCostRecords
      >,
    BudgetReservation:
      // typecast: app.include() preserves the registered budget-reservation model facets on this Drizzle table.
      applicationBudgetReservations as ApplicationRelationalModel<
        typeof applicationBudgetReservations
      >,
    providerAccounting: defineApplicationProviderAccountingBinding<ApplicationProviderCallAccountingHandle>(
      'usage.provider-accounting',
      {
        call: applicationProviderCalls,
        cost: applicationProviderCostRecords,
      },
    ),
  };
}

export const usage = module(
  'usage',
  { schema: applicationUsageSchema },
  installUsage,
);

export interface ActiveEntitlementRequirement {
  readonly principalScope: string;
  readonly capability: string;
}

export interface ApplicationEntitlementQuota {
  readonly capability: string;
  readonly limit: number | null;
}

export interface ApplicationPlanUpgrade {
  readonly planId: string;
  readonly name: string;
}

export const applicationPlanLimitRefusalSchema = type({
  code: "'plan_limit'",
  limit: 'string > 0',
  maximum: 'number.integer >= 0',
  requested: 'number.integer >= 0',
  upgrade: type({ planId: 'string > 0', name: 'string > 0' }).or('null'),
});
export type ApplicationPlanLimitRefusal = Readonly<typeof applicationPlanLimitRefusalSchema.infer>;

/** Compare the requested total against an entitlement in the caller's transaction or read scope. */
export function checkEntitlementQuota(
  entitlement: ApplicationEntitlementQuota,
  requested: number,
  upgrade: () => ApplicationPlanUpgrade | null = () => null,
): ApplicationPlanLimitRefusal | undefined {
  if (!Number.isSafeInteger(requested) || requested < 0) {
    throw new Error('The requested entitlement quantity is invalid.');
  }
  if (entitlement.limit === null) return undefined;
  if (!Number.isSafeInteger(entitlement.limit) || entitlement.limit < 0) {
    throw new Error('The entitlement quota is invalid.');
  }
  if (requested <= entitlement.limit) return undefined;
  return {
    code: 'plan_limit',
    limit: entitlement.capability,
    maximum: entitlement.limit,
    requested,
    upgrade: upgrade(),
  };
}

export class ApplicationEntitlementRequiredError extends Error {
  readonly code = 'ARCHIMANCY_ENTITLEMENT_REQUIRED';

  constructor(readonly requirement: ActiveEntitlementRequirement) {
    super(
      `Capability ${requirement.capability} requires an active entitlement for ${requirement.principalScope}.`,
    );
    this.name = 'ApplicationEntitlementRequiredError';
  }
}

/**
 * Transaction-authoritative entitlement admission for a native model policy.
 *
 * Callers declare `Usage.Entitlement` in the policy transaction once; this
 * helper keeps generic participant decoding and validity-window handling out
 * of application source.
 */
export async function requireActiveEntitlement(
  context: ApplicationModelCommandContext,
  requirement: ActiveEntitlementRequirement,
): Promise<void> {
  if (!(await activeEntitlements(context, requirement)).length) {
    throw new ApplicationEntitlementRequiredError(requirement);
  }
}

/** Read and check the quota attached to an active Usage.Entitlement. */
export async function checkActiveEntitlementQuota(
  context: ApplicationModelCommandContext,
  requirement: ActiveEntitlementRequirement,
  requested: number,
  upgrade?: () => ApplicationPlanUpgrade | null,
): Promise<ApplicationPlanLimitRefusal | undefined> {
  const [current, conflicting] = await activeEntitlements(context, requirement);
  if (!current) throw new ApplicationEntitlementRequiredError(requirement);
  if (conflicting) throw new Error('Multiple active entitlements define the same quota.');
  const limit = Reflect.get(current.spec, 'limit');
  if (limit !== null && typeof limit !== 'number') throw new Error('The entitlement quota is missing.');
  return checkEntitlementQuota({ capability: requirement.capability, limit }, requested, upgrade);
}

async function activeEntitlements(
  context: ApplicationModelCommandContext,
  requirement: ActiveEntitlementRequirement,
) {
  const page = await context.models.Entitlement?.query({
    where: {
      principalScope: requirement.principalScope,
      capability: requirement.capability,
    },
    limit: 100,
  });
  const admittedAt = Date.parse(context.now);
  return page?.items.filter(({ spec }) => {
    const validFrom = Reflect.get(spec, 'validFrom');
    const validUntil = Reflect.get(spec, 'validUntil');
    return typeof validFrom === 'string'
      && Date.parse(validFrom) <= admittedAt
      && (
        validUntil == null
        || (
          typeof validUntil === 'string'
          && Date.parse(validUntil) > admittedAt
        )
      );
  }) ?? [];
}
