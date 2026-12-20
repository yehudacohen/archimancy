import { approvals } from '@archimancy/approvals';
import { notifications } from '@archimancy/notifications';
import { application } from './app';
import { providers } from './providers';

// The callable belongs to the installed component. A sibling registration
// shares the assembly but is never called by the dashboard.
export const database = providers.database;
export const Approvals = application.include(approvals);
export const Notifications = application.include(notifications);
