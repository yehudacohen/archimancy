import { app } from '@archimancy/archimancy';
import { escalations } from './escalations.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// Install the operator with the application: its CRD, Deployment, ServiceAccount and Role.
export const escalationOperator = application.operator(escalations, { namespace: 'support-inbox', replicas: 1 });

export const composition = application.composition;
