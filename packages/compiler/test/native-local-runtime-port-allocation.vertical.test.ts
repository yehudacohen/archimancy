import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { resolveLocalRuntimeListenerHostPolicy } from '../src/pipeline/local-runtime-listener-host-policy.js';
import { createNativeLocalRuntimePortPlacement, nativeLocalRuntimePreferredPorts, placeNativeLocalRuntimePortsObserved } from '../src/pipeline/local-runtime-port-allocation.js';

function artifact(nodeId: string, role: ApplicationRuntimeArtifact['role'], port = 8080): ApplicationRuntimeArtifact {
  return { nodeId, name: nodeId, role, source: `/private/inert/${nodeId}.mjs`, digest: `sha256:${'c'.repeat(64)}`,
    readiness: { path: '/ready', port } };
}
const http = artifact('server.api', 'http');
const schedule = artifact('framework.scheduleControl', 'reactive');
const worker = artifact('workflowWorker.echo', 'workflow');
const source = { application: 'inert-native-listeners', profile: 'local', artifacts: [schedule, worker, http],
  reservedPorts: [24339, 42399, 52399, 12001, 16001, 20001] };
const allocation = (ports: readonly { artifactId: string; port: number }[], artifact: ApplicationRuntimeArtifact) => {
  const selected = ports.find(value => value.artifactId === applicationRuntimeArtifactId(artifact));
  if (!selected) throw new Error('Missing allocated artifact'); return selected.port;
};

it('unions host exclusions with provider reservations across process and framework allocation without changing logical ports', () => {
  const original = createNativeLocalRuntimePortPlacement(source);
  const excludedWorker = allocation(original.ports, worker);
  const excludedAuthority = original.allocateAdditional('local-resource-authority');
  const policy = resolveLocalRuntimeListenerHostPolicy({ excludedPorts: [excludedWorker, excludedAuthority] });
  const input = { ...source, reservedPorts: [...source.reservedPorts, ...policy.excludedPorts] };
  const next = createNativeLocalRuntimePortPlacement(input);
  const authority = next.allocateAdditional('local-resource-authority');
  const selected = [...next.ports.map(value => value.port), authority];
  expect(selected.every(port => !input.reservedPorts.includes(port))).toBe(true);
  expect(new Set(selected).size).toBe(selected.length);
  expect(allocation(next.ports, http)).toBe(8080);
  expect(allocation(next.ports, worker)).not.toBe(excludedWorker);
  expect(createNativeLocalRuntimePortPlacement({ ...input, artifacts: [...input.artifacts].reverse() }).ports).toEqual(next.ports);
  expect(source.artifacts.map(value => value.readiness?.port)).toEqual([8080, 8080, 8080]);
});

it('keeps HTTP preferred8080 while placing schedule-control/worker listeners and framework ports in one scope', () => {
  const placement = createNativeLocalRuntimePortPlacement(source);
  expect(allocation(placement.ports, http)).toBe(8080);
  const selected = placement.ports.map(value => value.port);
  const authority = placement.allocateAdditional('local-resource-authority');
  const gateway = placement.allocateAdditional(`workflow-gateway:${applicationRuntimeArtifactId(worker)}`);
  expect(new Set([...selected, authority, gateway]).size).toBe(5);
  expect([...selected, authority, gateway].every(port => !source.reservedPorts.includes(port))).toBe(true);
  expect(selected.filter(port => port !== 8080).every(port => port >= 20000 && port <= 39999)).toBe(true);
  expect(placement.allocateAdditional('local-resource-authority')).toBe(authority);
  expect(source.artifacts.map(value => value.readiness?.port)).toEqual([8080, 8080, 8080]);
});

it('keeps exact artifact allocations over emission order and source-generation changes', () => {
  const initial = createNativeLocalRuntimePortPlacement(source);
  const updated = createNativeLocalRuntimePortPlacement({ ...source, reservedPorts: [...source.reservedPorts].reverse(),
    artifacts: [...source.artifacts].reverse().map(value => ({ ...value, source: '/private/inert/new-generation/receiver.mjs',
      digest: `sha256:${'d'.repeat(64)}` })) });
  expect(updated.ports).toEqual(initial.ports);
  for (const identity of ['local-resource-authority', `workflow-gateway:${applicationRuntimeArtifactId(worker)}`]) {
    expect(updated.allocateAdditional(identity)).toBe(initial.allocateAdditional(identity));
  }
});

it('reserves every available preferred listener before fallback placement can steal it', () => {
  const initial = createNativeLocalRuntimePortPlacement({ ...source, artifacts: [http, schedule] });
  const collisionPort = allocation(initial.ports, schedule);
  const ownPreference = artifact('workflowWorker.unique', 'workflow', collisionPort);
  const updated = createNativeLocalRuntimePortPlacement({ ...source, artifacts: [http, schedule, ownPreference] });
  expect(allocation(updated.ports, ownPreference)).toBe(collisionPort);
  expect(allocation(updated.ports, schedule)).not.toBe(collisionPort);
});

it('gives managed HTTP host priority over non-HTTP collisions and skips selected provider occupied ports', () => {
  const host = artifact('provider.ApplicationHost', 'http');
  const placement = createNativeLocalRuntimePortPlacement({ ...source, artifacts: [schedule, host] });
  expect(allocation(placement.ports, host)).toBe(8080);
  const blocked = createNativeLocalRuntimePortPlacement({ ...source, artifacts: [http], reservedPorts: [8080, ...source.reservedPorts] });
  expect(allocation(blocked.ports, http)).not.toBe(8080);
});

it('refuses duplicate identities, missing listener contracts and exhausted explicit placement without fallback effects', () => {
  expect(() => createNativeLocalRuntimePortPlacement({ ...source, artifacts: [http, { ...http }] })).toThrow('PORT_INVALID');
  const { readiness: _readiness, ...withoutReadiness } = http;
  expect(() => createNativeLocalRuntimePortPlacement({ ...source, artifacts: [withoutReadiness] })).toThrow('PORT_INVALID');
  const reservedPorts = Array.from({ length: 20000 }, (_, index) => 20000 + index);
  expect(() => createNativeLocalRuntimePortPlacement({ ...source, reservedPorts })).toThrow('allocation exhausted');
});

it('places a non-HTTP listener on the logical default port in the scope, so two applications with search workers get different ports', () => {
  const searchWorker = artifact('index.neutral-search', 'reactive');
  const gateway = artifact('gateway.neutral', 'reactive', 24501);
  const ports = (application: string) => createNativeLocalRuntimePortPlacement({ application, profile: 'local', artifacts: [searchWorker, gateway], reservedPorts: [] }).ports;
  const first = allocation(ports('neutral-first'), searchWorker), second = allocation(ports('neutral-second'), searchWorker);
  expect(first).not.toBe(8080);
  expect(second).not.toBe(8080);
  expect(first).not.toBe(second);
  for (const port of [first, second]) expect(port >= 20000 && port <= 39999).toBe(true);
  // An authored listener port is still the host preference, and the logical port is unchanged.
  expect(allocation(ports('neutral-first'), gateway)).toBe(24501);
  expect(searchWorker.readiness?.port).toBe(8080);
});

it('moves an HTTP artifact whose preferred port another process holds to a placement stable for the application and profile', () => {
  const host = artifact('provider.ApplicationHost', 'http', 3000);
  expect(nativeLocalRuntimePreferredPorts([schedule, worker, http, host])).toEqual([3000, 8080]);
  const held = { ...source, artifacts: [schedule, http, host], reservedPorts: [...source.reservedPorts, 8080] };
  const moved = allocation(createNativeLocalRuntimePortPlacement(held).ports, http);
  expect(moved).toBeGreaterThanOrEqual(20000);
  expect(moved).toBeLessThanOrEqual(39999);
  expect(allocation(createNativeLocalRuntimePortPlacement(held).ports, host)).toBe(3000);
  // The same application and profile get the same placement on every start; another application gets its own.
  expect(allocation(createNativeLocalRuntimePortPlacement({ ...held, artifacts: [...held.artifacts].reverse() }).ports, http)).toBe(moved);
  expect(allocation(createNativeLocalRuntimePortPlacement({ ...held, application: 'another-neutral-application' }).ports, http)).not.toBe(moved);
});

it('skips a hash-placed listener the host holds, including framework listeners, and reuses a stable placement', async () => {
  const base = createNativeLocalRuntimePortPlacement(source);
  const hashed = [allocation(base.ports, worker), allocation(base.ports, schedule), base.allocateAdditional('local-resource-authority')];
  const held = new Set([hashed[0], hashed[2]]);
  const seen: number[][] = [];
  const observe = async (ports: readonly number[]) => { seen.push([...ports]); return ports.filter(port => held.has(port)); };
  const placed = await placeNativeLocalRuntimePortsObserved(source, ['local-resource-authority'], observe);
  const selected = [...placed.ports.map(value => value.port), placed.allocateAdditional('local-resource-authority')];
  expect(selected.some(port => held.has(port))).toBe(false);
  expect(new Set(selected).size).toBe(selected.length);
  expect(allocation(placed.ports, schedule)).toBe(hashed[1]);
  // A second issue with the same observer decisions places identically.
  const again = await placeNativeLocalRuntimePortsObserved(source, ['local-resource-authority'], observe);
  expect(again.ports).toEqual(placed.ports);
  expect(again.allocateAdditional('local-resource-authority')).toBe(placed.allocateAdditional('local-resource-authority'));
});

it('two applications with different identities never receive the same listener port', async () => {
  const claimed = new Set<number>();
  const observeAs = async (ports: readonly number[]) => ports.filter(port => claimed.has(port) || !claimed.add(port));
  const first = await placeNativeLocalRuntimePortsObserved(source, [], observeAs);
  // Same hash input: the second application would collide on every hashed port without the observation.
  const second = await placeNativeLocalRuntimePortsObserved({ ...source }, [], observeAs);
  const one = first.ports.map(value => value.port), two = second.ports.map(value => value.port);
  expect(one.filter(port => two.includes(port) && port !== 8080)).toEqual([]);
});
