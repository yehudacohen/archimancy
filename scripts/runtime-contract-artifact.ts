import { resolve } from 'node:path';

import { assertCanonicalRuntimeContract, canonicalRuntimeContract, canonicalSatelliteWit } from '../packages/runtime-contract/src/index.js';

export interface RuntimeContractArtifact {
  readonly path: string;
  readonly text: string;
}

/** Files the Rust crates consume, generated from the TypeScript runtime contract. */
export function runtimeContractArtifacts(): readonly RuntimeContractArtifact[] {
  const contract = canonicalRuntimeContract();

  assertCanonicalRuntimeContract(contract);
  return [
    { path: resolve('crates/archimancy-runtime-contract/generated/runtime-contract.json'), text: `${JSON.stringify(contract, null, 2)}\n` },
    { path: resolve('crates/archimancy-satellite-contract/wit/archimancy-satellite.wit'), text: canonicalSatelliteWit() },
  ];
}
