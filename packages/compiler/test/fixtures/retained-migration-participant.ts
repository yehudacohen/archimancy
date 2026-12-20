import { application, Record } from './retained-native-operation.js';

// Administrative capability is declared through the existing typed authority
// API. It is not inferred from PostgreSQL access or a supplied module digest.
application.role('migration-administrator').can(Record.create.all());

export const composition = application.composition;
