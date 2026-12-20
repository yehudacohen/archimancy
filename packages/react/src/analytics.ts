import {
  type AnalyticsConsent,
  type AnalyticsDefinition,
  type AnalyticsEvents,
  type AnalyticsPage,
  analyticsUtmFields,
  createApplicationAnalyticsClient,
} from '@archimancy/client/analytics';
import { useEffect, useMemo, useRef } from 'react';

export interface ApplicationAnalyticsOptions<T extends AnalyticsEvents> {
  readonly definition: AnalyticsDefinition<T>;
  readonly route: string | undefined;
  /** Changes on each committed navigation. Never sent to the server. */
  readonly navigationKey: string;
  readonly consent?: AnalyticsConsent;
}

/** Track each committed navigation using its route template. */
export function useApplicationAnalytics<const T extends AnalyticsEvents>(
  options: ApplicationAnalyticsOptions<T>,
) {
  const consent = useRef(options.consent);
  const client = useMemo(() => createApplicationAnalyticsClient(options.definition, {
    consent: () => consent.current ?? 'unknown',
  }), [options.definition]);
  const last = useRef<{ route: string; key: string } | undefined>(undefined);
  useEffect(() => {
    consent.current = options.consent;
    void client.syncConsent();
  }, [client, options.consent]);
  useEffect(() => {
    if (!options.route || (last.current?.key === options.navigationKey && last.current.route === options.route)) return;
    const initial = !last.current;
    last.current = { key: options.navigationKey, route: options.route };
    void client.page(initial ? initialPage(options.route) : { route: options.route });
  }, [client, options.navigationKey, options.route]);
  return client;
}

function initialPage(route: string): AnalyticsPage {
  const utm = Object.fromEntries(analyticsUtmFields.flatMap(field => {
    const value = new URLSearchParams(window.location.search).get(`utm_${field}`);
    return value && /^[\w .-]{1,80}$/u.test(value) ? [[field, value]] : [];
  }));
  let referrer: string | undefined;
  if (document.referrer) {
    const url = new URL(document.referrer);
    if (url.origin !== window.location.origin && /^https?:$/u.test(url.protocol)) {
      referrer = url.origin;
    }
  }
  return { route, ...(referrer ? { referrer } : {}), utm };
}
