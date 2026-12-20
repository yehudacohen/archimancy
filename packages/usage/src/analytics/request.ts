import { analyticsPrivacySignal, analyticsUtmFields, type AnalyticsDefinition, type AnalyticsEvents } from '@archimancy/client/analytics';
import { ApplicationRequestError } from '@archimancy/core';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type { ApplicationHttpWebhookRequest } from '@archimancy/archimancy';
import type { AnalyticsRumMeasurement } from '@archimancy/runtime-otel/analytics-rum';
import { type } from 'arktype';
import type { AnalyticsPropertyValue, AnalyticsPropertyValues } from './schema.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const digest = /^[0-9a-f]{64}$/u;
const propertyName = /^[a-z][a-z0-9_]{0,47}$/u;
const label = /^[a-z0-9][a-z0-9 _.:/-]{0,79}$/iu;
const reference = /^[a-z0-9][a-z0-9_-]{0,127}$/iu;
const routePattern = /^\/[a-z0-9_./$@{}-]{0,199}$/iu;
const headerName = /^[a-z][a-z0-9-]{0,63}$/u;

const requestBody = type({ action: "'grant'", id: uuid, token: uuid, version: 'string', '+': 'reject' })
  .or({ action: "'revoke'", token: uuid, '+': 'reject' })
  .or({
    action: "'track'", id: uuid, visit: uuid, event: propertyName,
    properties: 'unknown', 'token?': uuid, '+': 'reject',
  });

export const analyticsIntakeEvent = type({ id: digest, action: "'ignore'" })
  .or({ id: digest, action: "'grant' | 'revoke'", consent: digest })
  .or({
    id: digest,
    action: "'track'",
    event: propertyName,
    properties: type.Record('string', 'string | number | boolean'),
    visit: digest,
    'consent?': digest,
    'route?': routePattern,
    'referrer?': 'string',
    'device?': "'desktop' | 'mobile' | 'tablet' | 'bot'",
    'country?': /^[A-Z]{2}$/u,
    'ipPrefix?': 'string',
  });

export type AnalyticsIntakeEvent = typeof analyticsIntakeEvent.infer;

export function readRumMeasurement(event: string, properties: AnalyticsPropertyValues): AnalyticsRumMeasurement | undefined {
  if (event === 'web_vital') {
    const { metric, value } = properties;
    if ((metric === 'LCP' || metric === 'INP' || metric === 'CLS')
      && typeof value === 'number' && Number.isFinite(value) && value >= 0
      && value <= (metric === 'CLS' ? 100 : 60_000)) {
      return { kind: 'vital', metric, value };
    }
  }
  if (event === 'browser_error') {
    const { category } = properties;
    if (category === 'error' || category === 'unhandledrejection') return { kind: 'error', category };
  }
  return undefined;
}

export interface AnalyticsIngressOptions {
  /** The ingress must remove caller-provided values and set these headers itself. */
  readonly trustedHeaders?: { readonly clientIp?: string; readonly country?: string };
  /** Omit addresses by default. Truncation stores at most IPv4 /24 or IPv6 /48. */
  readonly ip?: 'omit' | 'truncate';
}

export function validateAnalyticsDefinition<T extends AnalyticsEvents>(
  definition: AnalyticsDefinition<T>,
  options: AnalyticsIngressOptions,
): void {
  if (!propertyName.test(definition.name.replaceAll('-', '_'))
    || !reference.test(definition.consentVersion)) {
    throw new Error('Analytics requires stable application and consent policy names.');
  }
  const events = Object.entries(definition.events);
  if (events.length > 64) throw new Error('Analytics allows up to 64 product events.');
  for (const [name, event] of events) {
    if (!propertyName.test(name) || name === 'page_view'
      || Object.keys(event.properties).length > 16
      || Object.keys(event.properties).some(key => !propertyName.test(key))) {
      throw new Error(`Invalid analytics event definition: ${name}`);
    }
  }
  const mcp = definition.mcp && definition.events[definition.mcp.event];
  if (definition.mcp && (!mcp || mcp.source === 'browser'
    || mcp.properties.tool !== 'label' || Object.keys(mcp.properties).length !== 1)) {
    throw new Error('Analytics MCP usage requires a server event with a tool label.');
  }
  const funnel = definition.funnel ?? [];
  if (funnel.length > 12 || new Set(funnel).size !== funnel.length
    || funnel.some(name => name === 'page_view' ? definition.pageViews === false : !Object.hasOwn(definition.events, name))) {
    throw new Error('Analytics funnel must contain up to 12 distinct declared events.');
  }
  const conversions = Object.entries(definition.conversions ?? {});
  if (conversions.length > 12) throw new Error('Analytics allows up to 12 conversion definitions.');
  for (const [name, { click, outcome }] of conversions) {
    if (!propertyName.test(name)
      || click.event === outcome.event
      || definition.events[outcome.event]?.source !== 'server'
      || definition.events[click.event]?.properties[click.reference] !== 'reference'
      || definition.events[outcome.event]?.properties[outcome.reference] !== 'reference'
      || Boolean(click.program) !== Boolean(outcome.program)
      || (click.program && definition.events[click.event]?.properties[click.program] !== 'reference')
      || (outcome.program && definition.events[outcome.event]?.properties[outcome.program] !== 'reference')) {
      throw new Error(`Invalid analytics conversion definition: ${name}`);
    }
  }
  const headers = options.trustedHeaders;
  if ([headers?.clientIp, headers?.country].some(value => value !== undefined && !headerName.test(value))
    || (options.ip === 'truncate' && !headers?.clientIp)) {
    throw new Error('Analytics geolocation and IP truncation require explicit trusted ingress headers.');
  }
}

export function analyticsIdentity(app: string, scope: string, key: string): string {
  return createHash('sha256').update(JSON.stringify([app, scope, key])).digest('hex');
}

export function validatedAnalyticsProperties<T extends AnalyticsEvents>(
  definition: AnalyticsDefinition<T>,
  source: 'browser' | 'server',
  name: string,
  properties: unknown,
): AnalyticsPropertyValues {
  if (!Object.hasOwn(definition.events, name)) throw invalidEvent();
  const event = definition.events[name];
  if (!event || (event.source !== source && event.source !== 'both')) throw invalidEvent();
  if (!isRecord(properties) || Object.keys(event.properties).length !== Object.keys(properties).length) {
    throw invalidEvent();
  }
  const entries: [string, AnalyticsPropertyValue][] = [];
  for (const [key, kind] of Object.entries(event.properties)) {
    const value = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (kind === 'label' && typeof value === 'string' && label.test(value)) entries.push([key, value]);
    else if (kind === 'reference' && typeof value === 'string' && reference.test(value)) entries.push([key, value]);
    else if (kind === 'boolean' && typeof value === 'boolean') entries.push([key, value]);
    else if (kind === 'number' && typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12) entries.push([key, value]);
    else if (kind === 'integer' && typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 1e12) entries.push([key, value]);
    else throw invalidEvent();
  }
  return Object.fromEntries(entries);
}

export function parseAnalyticsIntake<T extends AnalyticsEvents>(
  definition: AnalyticsDefinition<T>,
  options: AnalyticsIngressOptions,
  request: ApplicationHttpWebhookRequest,
): AnalyticsIntakeEvent {
  const { headers } = request;
  // Fetch Metadata is browser-controlled. The endpoint has no CORS grant.
  if (headers['sec-fetch-site'] !== 'same-origin'
    || !/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(headers['content-type'] ?? '')) {
    throw new ApplicationRequestError(400, 'analytics.same_origin_required');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(request.body));
  } catch {
    throw invalidEvent();
  }
  const input = requestBody(raw);
  if (input instanceof type.errors) throw invalidEvent();
  const consent = input.token ? analyticsIdentity(definition.name, 'consent', input.token) : undefined;
  const optedOut = analyticsPrivacySignal({
    doNotTrack: headers.dnt ?? null,
    globalPrivacyControl: headers['sec-gpc'] === '1',
  });
  if (input.action === 'revoke') {
    return { id: analyticsIdentity(definition.name, 'revoke', input.token), action: input.action, consent: analyticsIdentity(definition.name, 'consent', input.token) };
  }
  if (optedOut) {
    const key = input.id;
    return { id: analyticsIdentity(definition.name, 'ignored', key), action: 'ignore' };
  }
  if (input.action === 'grant') {
    if (input.version !== definition.consentVersion) throw new ApplicationRequestError(412, 'analytics.consent_version');
    return { id: analyticsIdentity(definition.name, 'grant', input.id), action: input.action, consent: analyticsIdentity(definition.name, 'consent', input.token) };
  }

  const event = input.event;
  const base = {
    id: analyticsIdentity(definition.name, 'browser', input.id),
    action: 'track' as const,
    event,
    visit: analyticsIdentity(definition.name, 'visit', input.visit),
    ...(consent ? { consent } : {}),
  };
  if (event !== 'page_view') {
    const properties = validatedAnalyticsProperties(definition, 'browser', event, input.properties);
    if (!consent && definition.events[event]?.consent !== 'anonymous') {
      throw new ApplicationRequestError(412, 'analytics.consent_required');
    }
    return { ...base, properties };
  }

  if (definition.pageViews === false || !isRecord(input.properties)) throw invalidEvent();
  const { route, referrer, utm } = input.properties;
  if (typeof route !== 'string' || !routePattern.test(route) || route.startsWith('//')) throw invalidEvent();
  const safeReferrer = referrerOrigin(referrer, headers.origin);
  const country = options.trustedHeaders?.country ? headers[options.trustedHeaders.country]?.toUpperCase() : undefined;
  const ipPrefix = options.ip === 'truncate' && options.trustedHeaders?.clientIp
    ? truncatedAnalyticsIp(headers[options.trustedHeaders.clientIp])
    : undefined;
  const device = analyticsDevice(headers['user-agent']);
  const properties = Object.fromEntries(analyticsUtmFields.flatMap(key => {
    const value = isRecord(utm) ? utm[key] : undefined;
    return typeof value === 'string' && label.test(value) ? [[`utm_${key}`, value]] : [];
  }));
  return {
    ...base,
    properties,
    route,
    ...(safeReferrer ? { referrer: safeReferrer } : {}),
    ...(device ? { device } : {}),
    ...(country && /^[A-Z]{2}$/u.test(country) ? { country } : {}),
    ...(ipPrefix ? { ipPrefix } : {}),
  };
}

function invalidEvent(): ApplicationRequestError {
  return new ApplicationRequestError(400, 'analytics.invalid_event');
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function referrerOrigin(value: unknown, current: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.length > 256) return;
  try {
    const url = new URL(value);
    if (/^https?:$/u.test(url.protocol) && url.origin !== current && !url.username && !url.password
      && !isIP(url.hostname.replace(/^\[|\]$/gu, ''))) {
      return url.origin;
    }
  } catch {
    // Invalid referrers contribute no dimension.
  }
  return undefined;
}

function analyticsDevice(agent: string | undefined) {
  if (!agent) return;
  if (/bot|crawler|spider|slurp/iu.test(agent)) return 'bot';
  if (/ipad|tablet|android(?!.*mobile)/iu.test(agent)) return 'tablet';
  if (/iphone|mobi/iu.test(agent)) return 'mobile';
  return 'desktop';
}

export function truncatedAnalyticsIp(value: string | undefined): string | undefined {
  if (!value) return;
  const family = isIP(value);
  if (family === 4) return `${value.split('.').slice(0, 3).join('.')}.0/24`;
  if (family !== 6) return;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu.exec(value)?.[1];
  if (mapped) return truncatedAnalyticsIp(mapped);
  const [front = '', tail = ''] = value.toLowerCase().split('::');
  const left = front ? front.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const expanded = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${expanded.slice(0, 3).map(word => Number.parseInt(word, 16).toString(16)).join(':')}::/48`;
}
