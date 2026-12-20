import { ApplicationAnalyticsDashboard } from '@archimancy/operations-ui/react';
import { createFileRoute } from '@tanstack/react-router';
import { AnalyticsSnapshot } from '../application';

export const Route = createFileRoute('/operations_/analytics')({
  component: () => <main><ApplicationAnalyticsDashboard snapshot={AnalyticsSnapshot} /></main>,
});
