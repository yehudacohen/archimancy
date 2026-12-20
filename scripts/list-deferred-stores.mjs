#!/usr/bin/env node
// Lists the deferred stores of every Local workload database connection, from
// an application's kept compile output (any folder holding a
// `typekro/typekro-composition.json`, for example a consumer compile gate's
// admission output; `DEFERRED_STORES=1 scripts/consumer-compile-gate.sh ...`
// runs this before removing it). A deferred store still creates its
// schema at startup, so its workload keeps the shared runtime role for that
// database (docs/per-workload-postgres-roles.md).
//
// It reads the connections with `readLocalWorkloadDatabaseAccess`, which runs
// the same function the Local lowering uses, resolved from this repository's
// built packages, so the listing reflects this checkout.
//
// Usage: node scripts/list-deferred-stores.mjs <compile-output-dir>
// Prints one line per connection, then each deferred store with its workloads.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readLocalWorkloadDatabaseAccess } from '@archimancy/compiler';

export function compositionManifests(root) {
  const found = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules') continue;
      const path = join(dir, entry.name);
      if (entry.name === 'typekro') {
        try { readFileSync(join(path, 'typekro-composition.json')); found.push(join(path, 'typekro-composition.json')); continue; } catch {}
      }
      walk(path);
    }
  };
  walk(resolve(root));
  return found.sort();
}

export function deferredStoreLines(connections) {
  const lines = connections.map(connection => `${connection.workloadIdentity} ${connection.connectionEnvName} deferred=${connection.deferredStores.join(',') || '-'}`);
  const stores = new Map();
  for (const connection of connections) {
    for (const store of connection.deferredStores) stores.set(store, (stores.get(store) ?? new Set()).add(connection.workloadIdentity));
  }
  for (const [store, workloads] of [...stores].sort(([left], [right]) => left.localeCompare(right))) {
    lines.push(`store ${store} workloads=${[...workloads].sort().join(',')}`);
  }
  lines.push(`connections ${connections.length} deferred-stores ${stores.size}`);
  return lines;
}

async function main(root) {
  const manifests = compositionManifests(root);
  if (manifests.length === 0) { console.error(`list-deferred-stores: no typekro/typekro-composition.json under ${root}`); return 2; }
  for (const manifestPath of manifests) {
    const connections = await readLocalWorkloadDatabaseAccess(manifestPath, dirname(dirname(manifestPath)));
    console.log(`compile output ${manifestPath}`);
    for (const line of deferredStoreLines(connections)) console.log(line);
  }
  return 0;
}

if (import.meta.url === `file://${resolve(process.argv[1] ?? '')}`) {
  if (process.argv.length !== 3) { console.error('usage: node scripts/list-deferred-stores.mjs <compile-output-dir>'); process.exit(2); }
  process.exit(await main(process.argv[2]));
}
