import { ApplicationOperationsControlCenter } from '@archimancy/operations-ui/react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { OperationsSnapshot } from '../application';

export const Route = createFileRoute('/operations')({
  component: () => (
    <>
      <Link to="/operations/analytics">Analytics</Link>
      <ApplicationOperationsControlCenter
        snapshot={OperationsSnapshot}
        title="Identity Start operations"
      />
    </>
  ),
});
