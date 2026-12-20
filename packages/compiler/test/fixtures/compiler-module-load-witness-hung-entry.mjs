// Fixed negative component gate only. The external owner must hold the canonical
// claim, launch one detached child with a closed environment, enforce its owned
// deadline, and join this exact PID/group. Never run inside a service/test runner.
import { withCompilerModuleLoadWitness } from '../../dist/bundling/compiler-module-load-witness-scope.js';
await withCompilerModuleLoadWitness(async view => {
  console.log(JSON.stringify({ kind:'neutral-module-witness-hung-body',state:view.observation().state }));
  // A referenced timer makes this a genuinely live hung await, not Node's early
  // exit for an unresolved top-level promise. No child, signal or file effects.
  await new Promise(() => { setInterval(() => {},1000); });
});
throw new Error('NEUTRAL_HUNG_BODY_RETURNED');
