import { readFile } from 'node:fs/promises';

import { runtimeContractArtifacts } from './runtime-contract-artifact.js';

for (const artifact of runtimeContractArtifacts()) {
  const actual = await readFile(artifact.path, 'utf8').catch(() => undefined);
  if (actual !== artifact.text) {
    console.error(`Generated runtime contract is stale: ${artifact.path}`);
    console.error('Run `bun run generate:runtime-contract` and commit the updated artifact.');
    process.exit(1);
  }
}
