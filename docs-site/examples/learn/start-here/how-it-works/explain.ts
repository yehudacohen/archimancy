// Prints which provider each environment of the Quickstart's my-app selects for every capability.
import { environments } from '../quickstart/environments.js';

for (const name of ['local', 'production']) {
  console.log(environments.explain(name).formatText());
}
