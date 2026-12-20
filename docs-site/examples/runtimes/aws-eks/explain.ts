// Prints what the AWS EKS runtime selects for staging, given a platform bindings document.
// Nothing here talks to AWS: the runtime only reads the bindings and builds the profile.
import { stagingBindings } from './bindings.js';

process.env.ARCHIMANCY_PLATFORM_BINDINGS = JSON.stringify(stagingBindings);
const { environments } = await import('./environments.js');

console.log(environments.explain('staging').formatText());
