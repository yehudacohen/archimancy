// Plans a copy of the local `support` database with customer emails masked. Nothing runs until you execute the plan.
import { environments } from './environments.js';

const plan = environments.database.branch('triage-experiment', {
  from: 'local',
  database: 'support',
  redactPolicy: { mode: 'mask-pii', tables: { customers: ['email'] } },
  ttl: '24h',
});
console.log(plan.createdBranchDatabaseName);
console.log(plan.localTemplate?.sqlStatements.join('\n'));
