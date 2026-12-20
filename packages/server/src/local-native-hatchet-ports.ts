import { snapshotApplicationLocalHatchetPorts, type ApplicationLocalHatchetPorts } from '@archimancy/deployment-contract';

/** Existing selected provider configuration, never a controller override.
 * A replay reuses the same declaration; no availability-driven reselection. */
export function localNativeHatchetPorts(identity: string, configuration: unknown, unavailable: readonly number[] = []): Readonly<ApplicationLocalHatchetPorts> {
  if (!/^[a-f0-9]{64}$/u.test(identity)) throw new Error('LOCAL_HATCHET_PHYSICAL_IDENTITY_INVALID');
  if (configuration && typeof configuration === 'object' && Object.hasOwn(configuration, 'physical')) {
    const descriptor = Object.getOwnPropertyDescriptor(configuration, 'physical');
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new Error('LOCAL_HATCHET_PHYSICAL_PORTS_INVALID');
    return snapshotApplicationLocalHatchetPorts(descriptor.value);
  }
  // Unselected ports keep the identity's slot; a slot with a port in `unavailable` moves forward as a unit.
  const taken = new Set(unavailable), preferred = Number.parseInt(identity.slice(0, 4), 16) % 4000;
  for (let attempt = 0; attempt < 4000; attempt++) {
    const offset = (preferred + attempt) % 4000;
    const ports = { databasePort: 12000 + offset, apiPort: 16000 + offset, grpcPort: 20000 + offset };
    if (!Object.values(ports).some(port => taken.has(port))) return Object.freeze(ports);
  }
  throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: workflow listener allocation exhausted');
}

/** Source-selected sibling ports share a host, even across Docker contexts.
 * This is early structural conflict detection; actual late freshness remains. */
export function assertLocalNativeHatchetPortSeparation(workflows: readonly Readonly<{
  implementationId: string; databasePort: number; apiPort: number; grpcPort: number;
}>[], otherPorts: readonly Readonly<{ implementationId: string; port: number }>[]): void {
  const selected = [...otherPorts];
  for (const workflow of workflows) {
    for (const port of [workflow.databasePort, workflow.apiPort, workflow.grpcPort]) {
      if (selected.some(member => member.port === port)) throw new Error('LOCAL_HATCHET_SELECTED_PORT_CONFLICT');
      selected.push({ implementationId: workflow.implementationId, port });
    }
  }
}
