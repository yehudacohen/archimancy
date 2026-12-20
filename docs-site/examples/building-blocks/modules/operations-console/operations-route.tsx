import { ApplicationOperationsControlCenter } from '@archimancy/operations-ui/react';
import { Operations } from './application.js';

// Mount the maintained dashboard on any React route that only operators can reach.
export function OperationsRoute() {
  return <ApplicationOperationsControlCenter snapshot={Operations.snapshot} title="Support inbox operations" />;
}
