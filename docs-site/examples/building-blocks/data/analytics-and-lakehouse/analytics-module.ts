import { analytics } from '@archimancy/usage/analytics';
import { supportAnalytics } from './analytics.js';
import { application, database } from './analytics-app.js';

const analyticsFeature = application.include(analytics(supportAnalytics, { database }));
export const AnalyticsIntake = analyticsFeature.intake;
export const AnalyticsSnapshot = analyticsFeature.snapshot;
