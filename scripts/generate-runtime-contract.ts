import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { runtimeContractArtifacts } from './runtime-contract-artifact.js';

for (const artifact of runtimeContractArtifacts()) {
  await mkdir(dirname(artifact.path), { recursive: true });
  await writeFile(artifact.path, artifact.text);
}
