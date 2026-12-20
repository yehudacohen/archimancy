// Labelled inert restricted-readiness seam: no connection, SQL or provider effect.
import * as Redacted from 'effect/Redacted';
import type { ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { applicationLocalPostgresRuntimeBindingCapability } from '../../src/local-postgres-connection.js';
import { createLocalApplicationEnvironment } from '../../src/local-application-environment.js';
export function inertHostRuntimeEnvironment(workloads: ApplicationLocalRuntimeWorkloadContract) {
  return createLocalApplicationEnvironment(new Map(workloads.connections.map(connection => [connection.implementationId,
    applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime', hostname: '127.0.0.1', port: 24437,
      connection: Redacted.make('postgresql://inert-runtime@127.0.0.1:24437/archimancy') }),
  ])));
}
