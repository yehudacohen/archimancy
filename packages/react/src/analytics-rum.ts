import { analyticsPrivacySignal, type AnalyticsConsent, type ApplicationAnalyticsClient, type analyticsRumEvents } from '@archimancy/client/analytics';
import { useEffect } from 'react';
import { onCLS, onINP, onLCP } from 'web-vitals';

type RumClient = Pick<ApplicationAnalyticsClient<typeof analyticsRumEvents>, 'track'>;
const clients = new Set<RumClient>();
let measuring = false;

/** Sends bounded measurements through the existing first-party analytics client. */
export function useApplicationAnalyticsRum(client: RumClient, consent: AnalyticsConsent) {
  useEffect(() => {
    if (consent !== 'granted' || analyticsPrivacySignal({
      doNotTrack: window.navigator.doNotTrack,
      globalPrivacyControl: Reflect.get(window.navigator, 'globalPrivacyControl') === true,
    })) return;
    clients.add(client);
    if (!measuring) {
      measuring = true;
      onCLS(sendVital('CLS'));
      onINP(sendVital('INP'));
      onLCP(sendVital('LCP'));
    }
    const reportError = () => { void client.track('browser_error', { category: 'error' }); };
    const reportRejection = () => { void client.track('browser_error', { category: 'unhandledrejection' }); };
    window.addEventListener('error', reportError);
    window.addEventListener('unhandledrejection', reportRejection);
    return () => {
      clients.delete(client);
      window.removeEventListener('error', reportError);
      window.removeEventListener('unhandledrejection', reportRejection);
    };
  }, [client, consent]);
}

function sendVital(metric: 'CLS' | 'INP' | 'LCP') {
  return ({ value }: { readonly value: number }) => {
    for (const client of clients) void client.track('web_vital', { metric, value });
  };
}
