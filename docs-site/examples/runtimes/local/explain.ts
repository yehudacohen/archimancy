// Prints what the Local runtime selected for the support inbox: pins, providers, defaults and overrides.
import { environments } from './environments.js';

console.log(environments.explain('local').formatText());
