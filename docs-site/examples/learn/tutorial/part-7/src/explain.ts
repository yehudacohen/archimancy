// Prints what the Local runtime selected for this program: pins, providers, defaults and overrides.
import { environments } from './environments';

console.log(environments.explain('local').formatText());
