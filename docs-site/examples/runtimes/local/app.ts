// The application handle. Models, routes and workflows attach to it in src/application.ts.
import { app } from '@archimancy/archimancy';

export const application = app('support-inbox', { namespace: 'support-inbox' });
