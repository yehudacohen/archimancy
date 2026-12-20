import { analytics } from '@archimancy/usage/analytics';
import { analyticsDefinition } from './analytics-metadata';
import { application } from './app';
import { database } from './providers';

const feature = application.include(analytics(analyticsDefinition, { database }));
export const AnalyticsIntake = feature.intake;
export const AnalyticsSnapshot = feature.snapshot;
