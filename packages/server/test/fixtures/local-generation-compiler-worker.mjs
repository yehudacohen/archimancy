import { parentPort, workerData } from 'node:worker_threads';
import { createApiLocalNativeCompilerIssuer } from '../../dist/local-native-compiler-issuer.js';

const issuer = createApiLocalNativeCompilerIssuer(workerData);
let directory;
try {
  const issued = await issuer.issue('development');
  const gateway = issued?.compilerExecution?.workloads?.processes
    .find(process => process.configuration?.some(value => value.delivery === 'privateFile'));
  if (!gateway) throw new Error('Missing genuine private-file workload');
  directory = gateway.props.cwd;
} finally {
  await issuer.close();
}
parentPort.postMessage(directory);
