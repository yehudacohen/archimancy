/** Browser-safe metadata shared by the client and the application runtime. */
export type AnalyticsProperty = 'label' | 'reference' | 'integer' | 'number' | 'boolean';

export interface AnalyticsEventDefinition {
  readonly source: 'browser' | 'server' | 'both';
  readonly properties: Readonly<Record<string, AnalyticsProperty>>;
  /** Product events require consent unless explicitly set to anonymous. */
  readonly consent?: 'required' | 'anonymous';
}

export type AnalyticsEvents = Readonly<Record<string, AnalyticsEventDefinition>>;

/** Spread these definitions into events to admit consented browser measurements. */
export const analyticsRumEvents = {
  web_vital: { source: 'browser', properties: { metric: 'label', value: 'number' } },
  browser_error: { source: 'browser', properties: { category: 'label' } },
} as const satisfies AnalyticsEvents;
type PropertyValue<T> = T extends 'integer' | 'number' ? number
  : T extends 'boolean' ? boolean
  : string;

export type AnalyticsProperties<T extends AnalyticsEventDefinition> = {
  readonly [K in keyof T['properties']]: PropertyValue<T['properties'][K]>;
};

export type AnalyticsEventName<T extends AnalyticsEvents, S extends 'browser' | 'server'> = {
  [K in keyof T]: Extract<T[K]['source'], S | 'both'> extends never ? never : K;
}[keyof T] & string;

type AnalyticsReferenceField<T extends AnalyticsEventDefinition> = {
  [K in keyof T['properties']]: Extract<T['properties'][K], 'reference'> extends never ? never : K;
}[keyof T['properties']] & string;

type AnalyticsConversionReference<T extends AnalyticsEvents> = {
  [K in keyof T & string]: {
    readonly event: K;
    readonly reference: AnalyticsReferenceField<T[K]>;
    readonly program?: AnalyticsReferenceField<T[K]>;
  };
}[keyof T & string];

export interface AnalyticsDefinition<T extends AnalyticsEvents> {
  /** Stable application name. It namespaces consent storage on shared origins. */
  readonly name: string;
  readonly events: T;
  readonly pageViews?: boolean;
  /** Retention for events and consent grants. Defaults to 30 days. */
  readonly retentionDays?: number;
  /** Browser consent must have been granted against this exact policy. */
  readonly consentVersion: string;
  readonly mcp?: { readonly event: AnalyticsEventName<T, 'server'> };
  readonly funnel?: readonly ('page_view' | (keyof T & string))[];
  readonly conversions?: Readonly<Record<string, {
    readonly click: AnalyticsConversionReference<T>;
    readonly outcome: AnalyticsConversionReference<T>;
  }>>;
}

export function defineAnalytics<const T extends AnalyticsEvents>(
  definition: AnalyticsDefinition<T>,
): AnalyticsDefinition<T> {
  return definition;
}

export type AnalyticsConsent = 'unknown' | 'denied' | 'granted';

export interface AnalyticsPage {
  /** Stable route template, without parameter values, query string or fragment. */
  readonly route: string;
  readonly referrer?: string;
  readonly utm?: Readonly<Partial<Record<(typeof analyticsUtmFields)[number], string>>>;
}

export const analyticsUtmFields = ['source', 'medium', 'campaign', 'term', 'content'] as const;
export const applicationAnalyticsPath = '/__archimancy/analytics/events';

export function analyticsPrivacySignal(input: {
  readonly doNotTrack?: string | null;
  readonly globalPrivacyControl?: boolean;
}): boolean {
  return input.doNotTrack === '1' || input.doNotTrack === 'yes' || input.globalPrivacyControl === true;
}

export interface AnalyticsDimension {
  readonly value: string;
  readonly count: number;
}

export interface AnalyticsSnapshot {
  readonly from: string;
  readonly until: string;
  readonly visits: number;
  readonly pageViews: number;
  readonly pages: readonly AnalyticsDimension[];
  readonly referrers: readonly AnalyticsDimension[];
  readonly utm: readonly AnalyticsDimension[];
  readonly devices: readonly AnalyticsDimension[];
  readonly countries: readonly AnalyticsDimension[];
  readonly funnel: readonly { readonly event: string; readonly reached: number }[];
  readonly conversions: readonly { readonly name: string; readonly count: number }[];
  readonly events: readonly AnalyticsDimension[];
  readonly tools: readonly AnalyticsDimension[];
}

export interface ApplicationAnalyticsClientOptions {
  /** Read at send time, including after consent changes on another route. */
  readonly consent?: () => AnalyticsConsent;
  /** Fetch credentials mode for first-party beacons. Defaults to `'same-origin'`. */
  readonly credentials?: RequestCredentials;
  /** Test seam. Invoked lazily because the app also renders on the server. */
  readonly browser?: () => AnalyticsBrowser | undefined;
}

export interface AnalyticsBrowser {
  readonly doNotTrack?: string | null;
  readonly globalPrivacyControl?: boolean;
  readonly storage?: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  readonly identifier: () => string;
  readonly send: (body: object) => Promise<boolean>;
}

export interface ApplicationAnalyticsClient<T extends AnalyticsEvents> {
  track<K extends AnalyticsEventName<T, 'browser'>>(
    name: K,
    properties: AnalyticsProperties<T[K]>,
  ): Promise<boolean>;
  page(page: AnalyticsPage): Promise<boolean>;
  /** Apply a changed consent state, including a previously persisted withdrawal. */
  syncConsent(): Promise<void>;
  /** Give a first-party server handler the active opaque grant for a confirmed outcome. */
  consentReference(): Promise<string | undefined>;
}

export function createApplicationAnalyticsClient<const T extends AnalyticsEvents>(
  definition: AnalyticsDefinition<T>,
  options: ApplicationAnalyticsClientOptions = {},
): ApplicationAnalyticsClient<T> {
  const browser = options.browser ?? (() => browserForAnalytics(options.credentials));
  const key = `archimancy:analytics:${definition.name}:consent`;
  let token: string | undefined;
  let activeGrant: string | undefined;
  let withdrawal: string | undefined;
  let visit: string | undefined;
  let visitAt = 0;
  let pending = Promise.resolve();

  async function consentFor(current: AnalyticsBrowser): Promise<string | undefined> {
    const consent = options.consent?.() ?? 'unknown';
    const blocked = analyticsPrivacySignal(current);
    if (consent === 'unknown' && !blocked) return;

    const persisted = readConsent(current, key);
    if (blocked || consent === 'denied') {
      withdrawal ??= token ?? persisted?.token;
      if (persisted) writeConsent(current, key, undefined);
      token = activeGrant = visit = undefined;
    }
    if (withdrawal) {
      if (!await send(current, { action: 'revoke', token: withdrawal })) return;
      withdrawal = undefined;
    }
    if (blocked || consent === 'denied') return;
    if (persisted && persisted.version !== definition.consentVersion) {
      if (!await send(current, { action: 'revoke', token: persisted.token })) return;
      writeConsent(current, key, undefined);
      token = activeGrant = undefined;
    }
    token ??= persisted?.version === definition.consentVersion ? persisted.token : current.identifier();
    if (activeGrant === token) return token;
    if (!await send(current, {
      action: 'grant',
      id: current.identifier(),
      token,
      version: definition.consentVersion,
    })) return;
    activeGrant = token;
    visit = undefined;
    writeConsent(current, key, { token, version: definition.consentVersion });
    return token;
  }

  function enqueue<R>(run: () => Promise<R>): Promise<R> {
    const result = pending.then(run);
    pending = result.then(() => {}, () => {});
    return result;
  }

  function record(event: string, properties: object, requiresConsent: boolean) {
    return enqueue(async () => {
      const current = browser();
      if (!current) return false;
      const consentToken = await consentFor(current);
      if (analyticsPrivacySignal(browser() ?? current) || options.consent?.() === 'denied'
        || (requiresConsent && !consentToken)) return false;
      const now = Date.now();
      if (!visit || now - visitAt >= 30 * 60_000) visit = current.identifier();
      visitAt = now;
      return send(current, {
        action: 'track',
        id: current.identifier(),
        visit,
        event,
        properties,
        ...(consentToken ? { token: consentToken } : {}),
      });
    });
  }

  return {
    track(name, properties) {
      const declared = definition.events[name];
      if (!declared || declared.source === 'server') return Promise.resolve(false);
      return record(name, properties, declared.consent !== 'anonymous');
    },
    page(page) {
      if (definition.pageViews === false) return Promise.resolve(false);
      return record('page_view', page, false);
    },
    syncConsent() {
      return enqueue(async () => {
        const current = browser();
        if (current) await consentFor(current);
      });
    },
    consentReference() {
      return enqueue(async () => {
        const current = browser();
        return current ? consentFor(current) : undefined;
      });
    },
  };
}

interface PersistedConsent {
  readonly token: string;
  readonly version: string;
}

function readConsent(current: AnalyticsBrowser, key: string): PersistedConsent | undefined {
  try {
    const entry = current.storage?.().getItem(key);
    if (!entry) return;
    const value: unknown = JSON.parse(entry);
    if (!value || typeof value !== 'object') return;
    const token: unknown = Reflect.get(value, 'token');
    const version: unknown = Reflect.get(value, 'version');
    if (typeof token === 'string' && typeof version === 'string') return { token, version };
  } catch {
    // Private browsing can block storage. A consented tab still works in memory.
  }
  return undefined;
}

function writeConsent(current: AnalyticsBrowser, key: string, value: PersistedConsent | undefined): void {
  try {
    const storage = current.storage?.();
    if (value) storage?.setItem(key, JSON.stringify(value));
    else storage?.removeItem(key);
  } catch {
    // Storage is optional, even after consent.
  }
}

async function send(current: AnalyticsBrowser, body: object): Promise<boolean> {
  try {
    return await current.send(body);
  } catch {
    return false;
  }
}

function browserForAnalytics(credentials: RequestCredentials = 'same-origin'): AnalyticsBrowser | undefined {
  if (typeof window === 'undefined' || !window.crypto?.randomUUID) return;
  return {
    doNotTrack: window.navigator.doNotTrack,
    globalPrivacyControl: Reflect.get(window.navigator, 'globalPrivacyControl') === true,
    storage: () => window.localStorage,
    identifier: () => window.crypto.randomUUID(),
    async send(body) {
      const response = await window.fetch(applicationAnalyticsPath, {
        method: 'POST',
        mode: 'same-origin',
        credentials,
        redirect: 'error',
        keepalive: true,
        signal: AbortSignal.timeout(5_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return response.ok;
    },
  };
}
