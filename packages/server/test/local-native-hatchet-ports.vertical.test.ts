import { expect, test } from 'vitest';
import { digestApplicationDeploymentValue, snapshotApplicationLocalHatchetPorts } from '@archimancy/deployment-contract';
import { localNativeHatchetPorts, assertLocalNativeHatchetPortSeparation } from '../src/local-native-hatchet-ports.js';

test('omission preserves the exact stable legacy mapping and explicit binding ports replace all three together', () => {
  const identity = 'abcd' + '0'.repeat(60), offset = 0xabcd % 4000;
  expect(localNativeHatchetPorts(identity, { kind: 'hatchet' })).toEqual({ databasePort: 12000 + offset, apiPort: 16000 + offset, grpcPort: 20000 + offset });
  const physical = { databasePort: 25441, apiPort: 25442, grpcPort: 25443 };
  const captured = localNativeHatchetPorts(identity, { kind: 'hatchet', physical });
  physical.apiPort++;
  expect(captured).toEqual({ databasePort: 25441, apiPort: 25442, grpcPort: 25443 });
  expect(Object.isFrozen(captured)).toBe(true);
  expect(localNativeHatchetPorts(identity, { physical: captured })).toEqual(captured);
  expect(digestApplicationDeploymentValue({ physical: captured })).not.toBe(digestApplicationDeploymentValue({ physical }));
});

test('rejects partial, duplicate, noninteger, unknown and accessor tuples without fallback or getter invocation', () => {
  const nominal = { databasePort: 25441, apiPort: 25442, grpcPort: 25443 };
  let reads = 0;
  const accessor = { ...nominal };
  Object.defineProperty(accessor, 'apiPort', { enumerable: true, get() { reads++; return 25442; } });
  for (const value of [undefined, null, [], { databasePort: 25441 }, { ...nominal, apiPort: 0 },
    { ...nominal, apiPort: 65536 }, { ...nominal, apiPort: 1.5 }, { ...nominal, apiPort: '25442' },
    { ...nominal, apiPort: 25441 }, { ...nominal, apiPort: Number.NaN }, { ...nominal, secret: 'PRIVATE' }, accessor,
    Object.create(nominal)]) {
    expect(() => snapshotApplicationLocalHatchetPorts(value)).toThrow('LOCAL_HATCHET_PHYSICAL_PORTS_INVALID');
    expect(() => localNativeHatchetPorts('a'.repeat(64), { physical: value })).toThrow('LOCAL_HATCHET_PHYSICAL_PORTS_INVALID');
  }
  expect(reads).toBe(0);
  expect(() => localNativeHatchetPorts('bad', {})).toThrow('LOCAL_HATCHET_PHYSICAL_IDENTITY_INVALID');
});

test('refuses selected workflow overlaps with native PostgreSQL, managed services and sibling workflows', () => {
  const workflow = { implementationId: 'workflow', databasePort: 25441, apiPort: 25442, grpcPort: 25443 };
  for (const port of [workflow.databasePort, workflow.apiPort, workflow.grpcPort]) {
    expect(() => assertLocalNativeHatchetPortSeparation([workflow], [{ implementationId: 'other', port }])).toThrow('LOCAL_HATCHET_SELECTED_PORT_CONFLICT');
  }
  expect(() => assertLocalNativeHatchetPortSeparation([workflow, { ...workflow, implementationId: 'sibling' }], [])).toThrow('LOCAL_HATCHET_SELECTED_PORT_CONFLICT');
  expect(() => assertLocalNativeHatchetPortSeparation([workflow], [{ implementationId: 'other', port: 25444 }])).not.toThrow();
});
