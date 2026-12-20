import type { AnalyticsConsent, AnalyticsDefinition, AnalyticsEvents } from '@archimancy/client/analytics';
import { useApplicationAnalytics } from '@archimancy/react/analytics';
import { useRouterState } from '@tanstack/react-router';

/** Mount in the root component. Uses the matched route template, including for dynamic routes. */
export function useTanStackStartAnalytics<const T extends AnalyticsEvents>(
  definition: AnalyticsDefinition<T>,
  consent?: AnalyticsConsent,
) {
  const { route, navigationKey } = useRouterState({
    select: state => {
      const routeId: unknown = state.matches.at(-1)?.routeId;
      return {
        route: state.status === 'idle' && !state.isLoading && typeof routeId === 'string' ? routeId : null,
        navigationKey: state.resolvedLocation?.href ?? state.location.href,
      };
    },
    structuralSharing: true,
  });
  return useApplicationAnalytics({ definition, route: route ?? undefined, navigationKey, ...(consent ? { consent } : {}) });
}
