// Prints what each profile injects. Nothing starts and nothing is deployed.
import { environments } from './environments';

for (const name of ['local', 'local-jetstream', 'production']) {
  console.log(environments.explain(name).formatText());
}
