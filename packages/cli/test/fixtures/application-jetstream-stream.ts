import { app, Database, EventLog, TransactionalDatabase } from '@archimancy/archimancy';

const tokenApplication = app('jetstream-token-fixture');
const TokenEvents = EventLog.named('primary');
const TokenDatabase = TransactionalDatabase.named('primary');
const tokenDatabase = Database.externalPostgres({
  name: 'token-database',
  database: 'fixtures',
  connection: { secretName: 'token-database', key: 'uri', namespace: 'fixtures' },
});
const tokenEvents = EventLog.jetStream({
  name: 'primary',
  provision: false,
  streamOwnership: 'application',
  streamRetentionPolicy: 'delete',
  servers: ['nats://authored.invalid:4222'],
  stream: 'TOKEN_EVENTS',
  subjectPrefix: 'token',
  connectionSecret: {
    apiVersion: 'v1',
    kind: 'Secret',
    name: 'token-events',
    namespace: 'fixtures',
  },
});
tokenApplication.profile('local', profile => {
  profile.provide(TokenEvents, tokenEvents);
  profile.provide(EventLog, tokenEvents);
  profile.provide(TokenDatabase, tokenDatabase);
});
tokenApplication.profile('alternate', profile => {
  profile.provide(TokenEvents, tokenEvents);
  profile.provide(EventLog, tokenEvents);
  profile.provide(TokenDatabase, tokenDatabase);
});

const userApplication = app('jetstream-user-fixture');
const UserEvents = EventLog.named('primary');
const UserDatabase = TransactionalDatabase.named('primary');
const userDatabase = Database.externalPostgres({
  name: 'user-database',
  database: 'fixtures',
  connection: { secretName: 'user-database', key: 'uri', namespace: 'fixtures' },
});
const userEvents = EventLog.jetStream({
  name: 'primary',
  provision: false,
  streamOwnership: 'application',
  streamRetentionPolicy: 'delete',
  servers: ['nats://authored.invalid:4222'],
  stream: 'USER_EVENTS',
  subjectPrefix: 'user',
  connectionSecret: {
    apiVersion: 'v1',
    kind: 'Secret',
    name: 'user-events',
    namespace: 'fixtures',
  },
  authMode: 'userPassword',
});
userApplication.profile('local', profile => {
  profile.provide(UserEvents, userEvents);
  profile.provide(EventLog, userEvents);
  profile.provide(UserDatabase, userDatabase);
});

export const tokenStack = tokenApplication.composition;
export const userStack = userApplication.composition;

const explicitApplication = app('jetstream-explicit-credential-fixture');
const ExplicitEvents = EventLog.named('primary');
const explicitEvents = EventLog.jetStream({
  name: 'primary',
  provision: false,
  streamOwnership: 'application',
  streamRetentionPolicy: 'delete',
  servers: ['nats://authored.invalid:4222'],
  stream: 'EXPLICIT_EVENTS',
  subjectPrefix: 'explicit',
  connectionSecret: {
    apiVersion: 'v1',
    kind: 'Secret',
    name: 'explicit-events',
    namespace: 'fixtures',
  },
  authMode: 'userPassword',
  userKey: 'login',
  passwordKey: 'passcode',
});
explicitApplication.profile('local', profile => {
  profile.provide(ExplicitEvents, explicitEvents);
  profile.provide(EventLog, explicitEvents);
});

export const explicitStack = explicitApplication.composition;
