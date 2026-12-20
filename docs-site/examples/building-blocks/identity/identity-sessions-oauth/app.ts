// The application handle. Models, queries and routes attach to it in src/application.ts.
import { app } from '@archimancy/archimancy';

export const application = app('support-inbox', { namespace: 'support-inbox' });
