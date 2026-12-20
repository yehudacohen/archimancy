import type { ApplicationReactiveDatabaseRuntimeContract, JsonObject } from '@archimancy/core';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';
import { canonicalTrustedContextJson, validatePortableTrustedContextValue } from './trusted-context-runtime.js';

/** @internal Install selected access metadata from admitted context, never from SQL input/plan data. */
export function createApplicationScopedPostgresSql(input: {
  readonly sql: ApplicationPostgresSql;
  readonly access: ApplicationReactiveDatabaseRuntimeContract['access'];
  readonly modelAccess?: ApplicationReactiveDatabaseRuntimeContract['modelAccess'];
  readonly trustedContext: Readonly<Record<string, unknown>>;
}): ApplicationPostgresSql {
  const access = input.access;
  const modelAccess = input.modelAccess ?? [];
  if (!access && modelAccess.length === 0) return input.sql;
  const strictModelSettings = new Set(modelAccess.map((entry) => entry.setting.toLowerCase()));
  const seenSettings = new Map<string, { readonly context: string; readonly contextSchema: JsonObject }>();
  const policies: {
    readonly context: string;
    readonly contextSchema: JsonObject;
    readonly setting: string;
    readonly isDatabaseDefault: boolean;
    readonly defaultMode: 'required' | 'global';
  }[] = [];
  const register = (
    policy: { readonly context: string; readonly contextSchema: JsonObject; readonly setting: string },
    isDatabaseDefault: boolean,
    defaultMode: 'required' | 'global',
  ) => {
    const settingLower = policy.setting.toLowerCase();
    const existing = seenSettings.get(settingLower);
    if (existing) {
      if (
        existing.context !== policy.context
        || canonicalTrustedContextJson(existing.contextSchema)
          !== canonicalTrustedContextJson(policy.contextSchema)
      ) {
        throw new Error('APPLICATION_POSTGRES_ACCESS_CONTEXT_INVALID');
      }
      return;
    }
    seenSettings.set(settingLower, { context: policy.context, contextSchema: policy.contextSchema });
    policies.push({ ...policy, isDatabaseDefault, defaultMode });
  };
  if (access) register(access, true, access.default ?? 'required');
  for (const entry of modelAccess) register(entry, false, 'required');

  // Capture every setting and admitted bytes before any transaction starts.
  const entries: { readonly setting: string; readonly serialized: string }[] = [];
  for (const policy of policies) {
    const descriptor = Object.getOwnPropertyDescriptor(input.trustedContext, policy.context);
    if (descriptor && !('value' in descriptor)) throw new Error('APPLICATION_POSTGRES_ACCESS_CONTEXT_INVALID');
    const raw = descriptor?.value;
    if (raw === undefined) {
      if (policy.isDatabaseDefault) {
        if (policy.defaultMode === 'global') {
          if (strictModelSettings.has(policy.setting.toLowerCase())) {
            entries.push({ setting: policy.setting, serialized: '' });
          }
          continue;
        }
        throw new Error('APPLICATION_POSTGRES_ACCESS_CONTEXT_MISSING');
      }
      entries.push({ setting: policy.setting, serialized: '' });
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(canonicalTrustedContextJson(raw));
      validatePortableTrustedContextValue({
        name: policy.context,
        contract: { source: 'application-provider', trust: 'server-admitted', jsonSchema: policy.contextSchema },
      }, value);
    } catch {
      throw new Error('APPLICATION_POSTGRES_ACCESS_CONTEXT_INVALID');
    }
    entries.push({
      setting: policy.setting,
      serialized: typeof value === 'string' ? value : canonicalTrustedContextJson(value),
    });
  }
  if (entries.length === 0) return input.sql;
  const transact = <T>(work: (transaction: ApplicationPostgresTransactionSql) => Promise<T>): Promise<T> =>
    input.sql.begin(async transaction => {
      for (const entry of entries) {
        await transaction.unsafe('SELECT set_config($1, $2, true)', [entry.setting, entry.serialized]);
      }
      return work(transaction);
    });
  return Object.freeze({
    unsafe: (query: string, parameters?: readonly unknown[]) => transact(transaction => transaction.unsafe(query, parameters)),
    begin: transact,
    // typecast: the conditional spread runs only when json is present.
    ...(input.sql.json ? { json: (value: unknown) => input.sql.json!(value) } : {}),
    end: (options?: Parameters<ApplicationPostgresSql['end']>[0]) => input.sql.end(options),
  });
}
