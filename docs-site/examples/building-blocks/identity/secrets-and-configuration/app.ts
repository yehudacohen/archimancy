// The application handle. Providers and models attach to it in src/application.ts.
import { app } from '@archimancy/archimancy';

export const application = app('support-inbox', { namespace: 'support-inbox' });
