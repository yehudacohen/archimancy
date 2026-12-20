import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import postgres from 'postgres';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { app } from '../src/application-builder.js';
import { applicationModelMigrationSql } from '../src/application-models.js';
import { nativeApplicationModelBindingFor } from '../src/native-models.js';
import { persistCommandAuthorizationAdmission, ApplicationCommandAdmissionConflictError } from '../src/command-authorization-admission.js';
import { applicationCommandScope } from '../src/command-runtime-contract.js';

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('stable command intent across context scopes', () => {
  it('serializes scopes, isolates canonical principals, rejects legacy collisions and retains them over restart', async () => {
    const name = `archimancy-intent-test-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    let database: ReturnType<typeof postgres> | undefined;
    const ready = async () => {
      const deadline = Date.now() + 30000;
      while (true) {
        try { docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'archimancy']); return; }
        catch (error) {
          if (Date.now() >= deadline) throw error;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
    };
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy', 'postgres:17-alpine']);
      await ready();
      const connect = () => postgres({ host: '127.0.0.1', port: Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name])), username: 'archimancy', database: 'archimancy', max: 8, prepare: false });
      database = connect();
      const hostReady = async () => {
        const deadline = Date.now() + 30000;
        while (true) {
          try { await database?.unsafe('SELECT 1'); return; }
          catch (error) {
            if (Date.now() >= deadline) throw error;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        }
      };
      await hostReady();
      const application = app('intent-test');
      const entries = pgTable('entries', { id: text('id').primaryKey(), revision: text('revision').notNull() });
      const binding = application.database.postgres('entries', { schema: { entries } });
      const Entry = application.model(entries, { name: 'Entry', database: binding });
      const native = nativeApplicationModelBindingFor(Entry);
      if (!native) throw new Error('Missing native model contract');
      const makeReceipt = (subject: string, context: string, input = 'original', issuer = 'test-issuer'): ApplicationAuthorizationReceipt => {
        const principal = testApplicationPrincipal(subject);
        return {
          apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: 'receipt', application: 'test',
          operationId: 'archimancy://models/Entry/operations/update', operationVersion: 'v1',
          catalogRevision: 'catalog', authorityRevision: 'authority',
          principal: { ...principal, identity: { ...principal.identity, issuer } },
          trustedContextDigest: context, matchedPermissionIds: [], matchedGrantIds: [],
          inputDigest: input, target: { kind: 'all' }, scopeEvidence: [], audience: 'test', transport: 'http', admittedAt: '2026-01-01T00:00:00Z',
        };
      };
      // Exercise migration of an actual pre-intent-key admission, not just
      // insertion of a null key into a freshly upgraded schema.
      await database.unsafe('CREATE TABLE archimancy_command_admissions (scope text PRIMARY KEY, command text NOT NULL, binding_id text NOT NULL, command_id text NOT NULL, authorization_receipt jsonb NOT NULL, admitted_at timestamptz NOT NULL DEFAULT now())');
      const pendingScope = applicationCommandScope('Entry.update', 'Entry', 'target', 'pending', 'old');
      await database.unsafe('INSERT INTO archimancy_command_admissions (scope,command,binding_id,command_id,authorization_receipt) VALUES ($1,$2,$3,$4,$5::jsonb)',
        [pendingScope, 'Entry.update.v1', 'Entry.update', `command:${pendingScope}`, database.json(JSON.parse(JSON.stringify(makeReceipt('owner', 'old'))))]);
      await database.unsafe(applicationModelMigrationSql(native.runtime));
      await database.unsafe(applicationModelMigrationSql(native.runtime));
      expect(await database.unsafe('SELECT scope,intent_key FROM archimancy_command_admissions')).toEqual([expect.objectContaining({ scope: pendingScope, intent_key: null })]);
      await database.unsafe('CREATE TABLE intent_test_effects (intent text NOT NULL, scope text NOT NULL)');
      const admit = (key: string, context: string, subject = 'owner', input = 'original', issuer = 'test-issuer') => {
        if (!database) throw new Error('Database closed');
        const scope = applicationCommandScope('Entry.update', 'Entry', 'target', key, context);
        return database.begin(async transaction => {
          await persistCommandAuthorizationAdmission(transaction, 'Entry.update', { name: 'Entry.update', version: 'v1' },
            { id: `command:${scope}`, authorizationReceipt: makeReceipt(subject, context, input, issuer) }, scope,
            { model: 'Entry', targetKey: 'target', idempotencyKey: key });
          return scope;
        });
      };
      const concurrent = await Promise.allSettled([admit('race', 'old'), admit('race', 'new')]);
      expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(concurrent.filter(result => result.status === 'rejected')).toHaveLength(1);
      expect(await database.unsafe('SELECT count(*)::int AS count FROM archimancy_command_admissions')).toEqual([expect.objectContaining({ count: 2 })]);
      await admit('stable', 'same');
      await admit('stable', 'same');
      await expect(admit('stable', 'same', 'owner', 'changed')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await admit('stable', 'other', 'other-owner');
      await admit('stable', 'third', 'owner', 'original', 'different-issuer');
      await expect(admit('pending', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await admit('unrelated-to-pending', 'new');
      // Seed historical inbox evidence without intent_key, including an already duplicated identity.
      // typecast: Preserve tuple pairing of each historical inbox key and its context list.
      for (const [key, contexts] of [['legacy', ['old']], ['encoded', ['old']], ['duplicated', ['old', 'new']]] as const) {
        for (const context of contexts) {
          const scope = applicationCommandScope('Entry.update', 'Entry', 'target', key, context);
          await database.unsafe('INSERT INTO archimancy_command_inbox (scope,binding_id,model,target_key,idempotency_key,message_id,input,authorization_receipt) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)',
            [scope, 'Entry.update', 'Entry', 'target', key, scope, database.json({}), database.json(key === 'encoded' ? JSON.stringify(makeReceipt('owner', context)) : JSON.parse(JSON.stringify(makeReceipt('owner', context))))]);
          await database.unsafe('INSERT INTO intent_test_effects VALUES ($1,$2)', [key, scope]);
        }
      }
      await expect(admit('pending', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await expect(admit('encoded', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await expect(admit('legacy', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await expect(admit('duplicated', 'old')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await expect(admit('duplicated', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await database.end({ timeout: 1 });
      database = undefined;
      docker(['restart', name]);
      await ready();
      database = connect();
      await hostReady();
      await expect(admit('pending', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await expect(admit('encoded', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await expect(admit('legacy', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      await expect(admit('duplicated', 'new')).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      expect(await database.unsafe('SELECT intent,count(*)::int AS count FROM intent_test_effects GROUP BY intent ORDER BY intent')).toEqual([
        expect.objectContaining({ intent: 'duplicated', count: 2 }), expect.objectContaining({ intent: 'encoded', count: 1 }), expect.objectContaining({ intent: 'legacy', count: 1 }),
      ]);
    } finally {
      await database?.end({ timeout: 1 });
      docker(['rm', '-f', '-v', name]);
    }
  }, 90000);
});
