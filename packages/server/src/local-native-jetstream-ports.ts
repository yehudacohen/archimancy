const firstPort = 24_000;
const portCount = 2_000;

/** Place new JetStream listeners below the OS ephemeral ranges. Assign all
 * available preferred slots before allocating alternatives. */
export function localNativeJetStreamPorts(
  identities: readonly string[],
  unavailable: readonly number[],
  recorded?: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const used = new Set([...unavailable, ...(recorded?.values() ?? [])]);
  const placements = new Map<string, number>();
  const pending: { identity: string; preferred: number }[] = [];
  for (const identity of [...new Set(identities)].sort()) {
    const recordedPort = recorded?.get(identity);
    if (recordedPort !== undefined) {
      placements.set(identity, recordedPort);
      continue;
    }
    const preferred = firstPort + Number.parseInt(identity.slice(0, 4), 16) % portCount;
    if (used.has(preferred)) {
      pending.push({ identity, preferred });
      continue;
    }
    placements.set(identity, preferred);
    used.add(preferred);
  }
  for (const { identity, preferred } of pending) {
    const offset = preferred - firstPort;
    let selected = preferred;
    for (let attempt = 1; attempt < portCount; attempt++) {
      const port = firstPort + (offset + attempt) % portCount;
      if (used.has(port)) continue;
      selected = port;
      break;
    }
    if (selected === preferred) throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: JetStream listener allocation exhausted');
    placements.set(identity, selected);
    used.add(selected);
  }
  return placements;
}
