// Lists the profiles defineEnvironments registered and explains one of them.
import { environments } from './environments.js';

console.log(Object.keys(environments.environments).join(', '));
console.log(environments.explain('demo').formatText());
