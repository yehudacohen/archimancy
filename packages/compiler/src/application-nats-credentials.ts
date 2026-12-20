import { applicationGraphStringValue } from './application-installation-values.js';

export interface ApplicationNatsConnectionSecret {
  readonly name: string;
  readonly authMode: 'token' | 'userPassword' | 'credentials';
  readonly tokenKey: string;
  readonly userKey: string;
  readonly passwordKey: string;
  readonly credentialsKey: string;
  readonly inboxPrefix?: string;
}

export function applicationNatsConnectionSecret(config: Readonly<Record<string, unknown>>, selectedName?: string): ApplicationNatsConnectionSecret | undefined {
  const reference = config.connectionSecret;
  const name = selectedName ?? (reference && typeof reference === 'object' ? applicationGraphStringValue(Reflect.get(reference, 'name')) : undefined);
  if (!name) return undefined;
  const mode = applicationGraphStringValue(config.authMode) || 'token';
  if (mode !== 'token' && mode !== 'userPassword' && mode !== 'credentials') {
    throw new Error('EventLog authMode must be token, userPassword or credentials.');
  }
  const inboxPrefix = applicationGraphStringValue(config.inboxPrefix);
  if (mode === 'credentials' && (!inboxPrefix || !/^_INBOX\.[A-Za-z0-9_.-]+$/u.test(inboxPrefix))) {
    throw new Error('EventLog credentials require the user JWT inbox prefix.');
  }
  return {
    name,
    authMode: mode,
    tokenKey: applicationGraphStringValue(config.tokenKey) || 'token',
    userKey: applicationGraphStringValue(config.userKey) || 'user',
    passwordKey: applicationGraphStringValue(config.passwordKey) || 'password',
    credentialsKey: applicationGraphStringValue(config.credentialsKey) || 'creds',
    ...(inboxPrefix ? { inboxPrefix } : {}),
  };
}

export function applicationNatsCredentialEnvironment(secret: ApplicationNatsConnectionSecret | undefined, required = false) {
  if (!secret) return [];
  const from = (name: string, key: string) => ({
    name,
    valueFrom: { secretKeyRef: { name: secret.name, key, ...(required ? { optional: false } : {}) } },
  });
  switch (secret.authMode) {
    case 'credentials':
      // Nothing else creates a credentialed stream, and the account user holds create permission for exactly its own
      // stream, so every workload that connects with these credentials creates it when absent (never altering one).
      return [from('ARCHIMANCY_NATS_CREDENTIALS', secret.credentialsKey), { name: 'ARCHIMANCY_NATS_INBOX_PREFIX', value: secret.inboxPrefix }, { name: 'ARCHIMANCY_NATS_STREAM_ENSURE', value: '1' }];
    case 'userPassword':
      return [from('ARCHIMANCY_NATS_USER', secret.userKey), from('ARCHIMANCY_NATS_PASSWORD', secret.passwordKey)];
    case 'token':
      return [from('ARCHIMANCY_NATS_TOKEN', secret.tokenKey)];
  }
}
