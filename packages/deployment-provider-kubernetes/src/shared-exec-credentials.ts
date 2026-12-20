// typecast-file-boundary: the process-wide credential cache wraps a third-party class method whose private state it must not touch.
import { createHash } from 'node:crypto';

import { type Credential, ExecAuth } from '@kubernetes/client-node/dist/exec_auth.js';
import type { User } from '@kubernetes/client-node/dist/config_types.js';

/**
 * One exec-credential plugin run serves every client in the process.
 *
 * Every `KubeConfig` owns a private `ExecAuth` with a private token cache, and a deployment
 * library that builds a fresh client per read (as Alchemy's identity and drift checks do) starts
 * one plugin process per read. With a cloud token plugin that is a multi-second interpreter and
 * credential-store round trip each, and on a loaded host a few dozen concurrent runs outlast
 * any per-read budget, so a healthy API server looks dead.
 *
 * The cache is keyed by the exact plugin invocation (command, arguments, environment and user
 * name), so two identities never share a credential. A credential is reused until shortly before
 * its stated expiry; one with no expiry is reused only briefly. Concurrent requests for the same
 * invocation join one plugin run, and a failed run is never cached.
 */
export interface SharedKubernetesExecCredentialsOptions {
  /** Reuse stops this long before the credential's stated expiry. Default 60 s. */
  readonly expirySkewMs?: number;
  /** How long a credential without an expiry is reused. Default 60 s. */
  readonly unexpiringReuseMs?: number;
  readonly now?: () => number;
}

/** The installed client keeps credential resolution private; this is its exact runtime shape. */
interface ExecCredentialResolver {
  getCredential(this: ExecAuth, user: User): Promise<Credential | null>;
}

const installed = Symbol.for('archimancy.sharedKubernetesExecCredentials');

interface Entry {
  readonly credential: Credential | null;
  readonly reusableUntil: number;
}

export function installSharedKubernetesExecCredentials(options: SharedKubernetesExecCredentialsOptions = {}): void {
  const prototype = ExecAuth.prototype as unknown as ExecCredentialResolver;
  if (Reflect.get(prototype, installed) === true) return;
  const expirySkewMs = options.expirySkewMs ?? 60_000;
  const unexpiringReuseMs = options.unexpiringReuseMs ?? 60_000;
  const now = options.now ?? Date.now;
  const original = prototype.getCredential;
  const settled = new Map<string, Entry>();
  const running = new Map<string, Promise<Credential | null>>();

  prototype.getCredential = function getSharedCredential(this: ExecAuth, user: User): Promise<Credential | null> {
    const exec = user.exec ?? user.authProvider?.config?.exec;
    if (!exec) return original.call(this, user);
    const key = createHash('sha256').update(JSON.stringify([user.name, exec.command, exec.args ?? [], exec.env ?? []])).digest('hex');
    const cached = settled.get(key);
    if (cached && cached.reusableUntil > now()) return Promise.resolve(cached.credential);
    settled.delete(key);
    const joined = running.get(key);
    if (joined) return joined;
    const run = original.call(this, user).then(
      credential => {
        running.delete(key);
        const expiry = credential?.status.expirationTimestamp ? Date.parse(credential.status.expirationTimestamp) : Number.NaN;
        const reusableUntil = Number.isFinite(expiry) ? expiry - expirySkewMs : now() + unexpiringReuseMs;
        if (reusableUntil > now()) settled.set(key, { credential, reusableUntil });
        return credential;
      },
      (error: unknown) => {
        running.delete(key);
        throw error;
      },
    );
    running.set(key, run);
    return run;
  };
  Reflect.set(prototype, installed, true);
}
