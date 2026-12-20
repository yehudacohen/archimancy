// Prints what the cluster runtime selected for production.
import { environments } from './environments.js';

console.log(environments.explain('production').formatText());
