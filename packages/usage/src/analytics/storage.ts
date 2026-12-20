import type {
  AnalyticsDefinition,
  AnalyticsEventName,
  AnalyticsEvents,
  AnalyticsProperties,
} from '@archimancy/client/analytics';
import { ApplicationRequestError } from '@archimancy/core';
import { type AnalyticsIntakeEvent, analyticsIdentity, validatedAnalyticsProperties } from './request.js';
import { type AnalyticsPropertyValues, analyticsConsent, analyticsEvents } from './schema.js';

const dayMs = 86_400_000;

export interface AnalyticsStoragePolicy {
  readonly application: string;
  readonly consentVersion: string;
  readonly retentionDays: number;
}

type EventRow = typeof analyticsEvents.$inferInsert;

export interface AnalyticsServerEventOptions {
  /** Stable identity for retries. Supply an opaque operation or outcome receipt. */
  readonly id: string;
  /** Pass an opaque active grant only when the application has consent to link the event. */
  readonly consentToken?: string;
  /** Original retained event for an external outcome. Links only through a matching active grant. */
  readonly click?: { readonly event: string; readonly id: string; readonly source: 'browser' | 'server' };
  /** Original event time when importing a trusted receipt. */
  readonly occurredAt?: string;
}

export async function recordAnalyticsEvent<
  const T extends AnalyticsEvents,
  K extends AnalyticsEventName<T, 'server'>,
>(
  definition: AnalyticsDefinition<T>,
  name: K,
  properties: AnalyticsProperties<T[K]>,
  options: AnalyticsServerEventOptions,
): Promise<void> {
  if (!options.id || options.id.length > 256) {
    throw new ApplicationRequestError(400, 'analytics.invalid_event_id');
  }
  const values = validatedAnalyticsProperties(definition, 'server', name, properties);
  const grant = options.consentToken ? analyticsIdentity(definition.name, 'consent', options.consentToken) : null;
  const consent = options.click ? await conversionGrant(definition, name, values, options.click) : grant;
  if (options.click && grant && grant !== consent) {
    throw new ApplicationRequestError(409, 'analytics.conversion_consent_conflict');
  }
  if (!consent && definition.events[name]?.consent !== 'anonymous') {
    throw new ApplicationRequestError(412, 'analytics.consent_required');
  }
  const retentionDays = definition.retentionDays ?? 30;
  const policy = {
    application: definition.name,
    consentVersion: definition.consentVersion,
    retentionDays,
  };
  await appendAnalyticsEvent(policy, {
    ...eventTime(retentionDays, options.occurredAt),
    id: analyticsIdentity(definition.name, `server:${name}`, options.id),
    application: definition.name,
    event: name,
    source: 'server',
    properties: values,
    consent,
  });
}

async function conversionGrant<T extends AnalyticsEvents>(
  definition: AnalyticsDefinition<T>,
  name: string,
  properties: AnalyticsPropertyValues,
  click: NonNullable<AnalyticsServerEventOptions['click']>,
): Promise<string> {
  const id = analyticsIdentity(definition.name, click.source === 'browser' ? 'browser' : `server:${click.event}`, click.id);
  const receipt = (await analyticsEvents.get(id))?.value;
  if (!receipt?.consent || receipt.application !== definition.name || receipt.event !== click.event
    || receipt.source !== click.source || Date.parse(receipt.expiresAt) <= Date.now()
    || !Object.values(definition.conversions ?? {}).some(({ click: expected, outcome }) =>
      expected.event === receipt.event && outcome.event === name
      && receipt.properties[expected.reference] === properties[outcome.reference]
      && (!expected.program || (outcome.program && receipt.properties[expected.program] === properties[outcome.program])))) {
    throw new ApplicationRequestError(404, 'analytics.attributed_click_missing');
  }
  return receipt.consent;
}

export async function storeAnalyticsIntake(
  policy: AnalyticsStoragePolicy,
  input: AnalyticsIntakeEvent,
): Promise<void> {
  if (input.action === 'ignore') return;
  if (input.action === 'grant' || input.action === 'revoke') {
    const expiresAt = eventTime(policy.retentionDays).expiresAt;
    const current = await analyticsConsent.get(input.consent);
    if (!current) {
      try {
        await analyticsConsent.insert({
          id: input.consent,
          application: policy.application,
          version: policy.consentVersion,
          revoked: input.action === 'revoke',
          expiresAt,
        });
        return;
      } catch (error) {
        // A concurrent tab can create this consent row between the read and insert.
        if (!await analyticsConsent.get(input.consent)) throw error;
      }
    }
    await analyticsConsent.edit(input.consent, row => {
      if (input.action === 'revoke') {
        row.update({ revoked: true, expiresAt });
      } else {
        if (row.value.revoked || row.value.version !== policy.consentVersion) {
          throw new ApplicationRequestError(409, 'analytics.consent_revoked');
        }
        row.update({ expiresAt });
      }
    });
    return;
  }
  if (input.action !== 'track') return;
  await appendAnalyticsEvent(policy, {
    ...eventTime(policy.retentionDays),
    id: input.id,
    application: policy.application,
    event: input.event,
    source: 'browser',
    properties: input.properties,
    visit: input.visit,
    consent: input.consent ?? null,
    route: input.route ?? null,
    referrer: input.referrer ?? null,
    device: input.device ?? null,
    country: input.country ?? null,
    ipPrefix: input.ipPrefix ?? null,
  });
}

async function appendAnalyticsEvent(policy: AnalyticsStoragePolicy, event: EventRow) {
  if (!event.consent) return insertIfNew(event);
  if (!await analyticsConsent.get(event.consent)) {
    throw new ApplicationRequestError(412, 'analytics.consent_required');
  }
  // A linked event and withdrawal serialize on the same consent row.
  await analyticsConsent.edit(event.consent, async row => {
    if (row.value.revoked || row.value.version !== policy.consentVersion
        || Date.parse(row.value.expiresAt) <= Date.now()) {
      throw new ApplicationRequestError(412, 'analytics.consent_required');
    }
    await insertIfNew(event);
  });
}

async function insertIfNew(event: EventRow) {
  const existing = await analyticsEvents.get(event.id);
  if (existing) {
    if (existing.value.event !== event.event || existing.value.consent !== (event.consent ?? null)
      || existing.value.visit !== (event.visit ?? null) || existing.value.route !== (event.route ?? null)
      || JSON.stringify(Object.entries(existing.value.properties).sort())
         !== JSON.stringify(Object.entries(event.properties).sort())) {
      throw new ApplicationRequestError(409, 'analytics.event_conflict');
    }
    return;
  }
  await analyticsEvents.insert(event);
}

function eventTime(retentionDays: number, occurredAt?: string) {
  const now = Date.now();
  const occurred = occurredAt === undefined ? now : Date.parse(occurredAt);
  if (!Number.isFinite(occurred) || occurred > now || occurred + retentionDays * dayMs <= now) {
    throw new ApplicationRequestError(400, 'analytics.event_time_outside_retention');
  }
  return {
    occurredAt: new Date(occurred).toISOString(),
    expiresAt: new Date(occurred + retentionDays * dayMs).toISOString(),
  };
}
