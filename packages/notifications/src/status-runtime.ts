import type { DrizzleApplicationModelFacet } from '@archimancy/archimancy';
import type { applicationNotificationRequests } from './schema.js';
import { boundedHeader } from './delivery-core.js';

export interface ApplicationNotificationRequestStatus {
  readonly id: string;
  readonly state: 'pending' | 'delivering' | 'queued' | 'delivered' | 'failed' | 'unknown';
  readonly attempts: number;
  readonly provider?: string;
  readonly observedAt?: string;
  readonly updatedAt: string;
}

type FindNotificationRequests = DrizzleApplicationModelFacet<typeof applicationNotificationRequests>['api']['find'];

interface ApplicationNotificationStatusBindings {
  readonly NotificationRequest: { readonly find: FindNotificationRequests };
}

/** @internal Managed-worker hydration for redacted scope-authorized status reads. */
export function createApplicationNotificationStatusCallable(
  bindings: ApplicationNotificationStatusBindings,
) {
  return async function status(
    id: string,
  ): Promise<ApplicationNotificationRequestStatus | undefined> {
    const normalizedId = boundedHeader(id, 'notification id', 200);
    const existing = await bindings.NotificationRequest.find({
      where: { id: normalizedId },
      limit: 2,
    });
    if (existing.length > 1) {
      throw new Error(`Notification request ${normalizedId} is ambiguous.`);
    }
    return existing[0]
      ? notificationStatusFromRequest(existing[0].value)
      : undefined;
  };
}

function numberField(value: Record<string, unknown>, key: string): number {
  const candidate = value[key];
  return typeof candidate === 'number' && Number.isSafeInteger(candidate)
    ? candidate
    : 0;
}

function requiredRequestField(
  value: Record<string, unknown>,
  key: string,
): string {
  const candidate = value[key];
  if (typeof candidate !== 'string' || !candidate.trim()) {
    throw new Error(`Notification request ${key} is missing.`);
  }
  return candidate;
}

function notificationDeliveryState(
  value: Record<string, unknown>,
): ApplicationNotificationRequestStatus['state'] {
  const state = value.state;
  if (
    state === 'pending'
    || state === 'delivering'
    || state === 'queued'
    || state === 'delivered'
    || state === 'failed'
    || state === 'unknown'
  ) {
    return state;
  }
  throw new Error('Notification request state is invalid.');
}

function notificationStatusFromRequest(
  value: Record<string, unknown>,
): ApplicationNotificationRequestStatus {
  const provider = typeof value.provider === 'string' && value.provider.trim()
    ? value.provider
    : undefined;
  const observedAt = typeof value.acceptedAt === 'string'
    && Number.isFinite(Date.parse(value.acceptedAt))
    ? value.acceptedAt
    : undefined;
  return Object.freeze({
    id: requiredRequestField(value, 'id'),
    state: notificationDeliveryState(value),
    attempts: numberField(value, 'attempts'),
    ...(provider ? { provider } : {}),
    ...(observedAt ? { observedAt } : {}),
    updatedAt: requiredRequestField(value, 'updatedAt'),
  });
}
