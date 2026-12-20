// The one model of what a secret looks like, by name and by value. The compiler's bundle scan uses it to
// refuse hard-coded secrets, and every configuration route uses it to refuse a secret declared as
// configuration: configuration is printed and never redacted, so a secret must be declared as one.

/** Value shapes that are always credentials (keys, provider tokens, JWT-shaped tokens). */
export const applicationSecretValuePatterns: readonly RegExp[] = Object.freeze([
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /^AKIA[0-9A-Z]{16}$/,
  /^ASIA[0-9A-Z]{16}$/,
  /^ghp_[A-Za-z0-9_]{20,}$/,
  /^github_pat_[A-Za-z0-9_]{20,}$/,
  /^xox[abprs]-[A-Za-z0-9-]{20,}$/,
  /^sk-[A-Za-z0-9]{20,}$/,
  /^[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}$/,
]);

const secretNameParts = ['secret', 'token', 'password', 'passwd', 'credential', 'apikey', 'accesskey', 'privatekey', 'clientsecret'];

/** True when a name says it holds a secret: it contains a secret word, ignoring case and separators. */
export function isApplicationSecretName(name: string): boolean {
  const normalized = name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return secretNameParts.some(part => normalized.includes(part));
}

/** True when a value has a known credential shape or the mixed high-entropy shape of a generated secret. */
export function looksLikeApplicationSecretValue(value: string): boolean {
  if (applicationSecretValuePatterns.some(pattern => pattern.test(value))) return true;
  if (value.length < 24) return false;
  return /[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value) && /[_+/=-]/.test(value);
}

/**
 * Who wrote a configuration value. `declared`: the application author typed it as a setting (a configuration
 * slot or its default, an external runtime-only setting, a supplied private value). `provider-bound`: a
 * provider's runtime binding generated it from the selected implementation (a serialised descriptor, a digest).
 * A generated value has the mixed high-entropy shape by construction, so that shape says nothing about it; the
 * author's inputs it carries were judged where the author declared them, or as source by the bundle scan.
 */
export type ApplicationConfigurationValueOrigin = 'declared' | 'provider-bound';

/**
 * Why a configuration setting is a secret, or `undefined` when it is ordinary configuration. The name is
 * checked always; the value only where it is known. A URL value (a `url` slot, or an untyped value with a
 * scheme) may not carry userinfo credentials, a query or a fragment, where credentials travel. Any other value
 * may not have a credential shape, whatever its origin, and a `declared` value may not look generated either.
 * The reason never contains the value.
 */
export function applicationConfigurationSecretReason(
  name: string,
  value?: string,
  valueType?: 'string' | 'url' | 'integer' | 'boolean',
  origin: ApplicationConfigurationValueOrigin = 'declared',
): string | undefined {
  if (isApplicationSecretName(name)) return 'its name says it holds a secret';
  if (value === undefined || valueType === 'integer' || valueType === 'boolean') return undefined;
  const url = valueType === 'url' || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(value) ? parsedUrl(value) : undefined;
  if (url) {
    if (url.password || (url.username && looksLikeApplicationSecretValue(decoded(url.username)))) return 'its URL carries credentials';
    if (valueType === 'url' && (url.search || url.hash || value.includes('?') || value.includes('#'))) {
      return 'its URL carries a query or fragment, where credentials travel';
    }
    return undefined;
  }
  const secret = origin === 'declared'
    ? looksLikeApplicationSecretValue(value)
    : applicationSecretValuePatterns.some(pattern => pattern.test(value));
  return secret ? 'its value looks like a secret' : undefined;
}

/** Refuses a secret declared as configuration with the registered diagnostic. `subject` names the declaring member. */
export function assertApplicationConfigurationSetting(
  subject: string,
  name: string,
  value?: string,
  valueType?: 'string' | 'url' | 'integer' | 'boolean',
  origin: ApplicationConfigurationValueOrigin = 'declared',
): void {
  const reason = applicationConfigurationSecretReason(name, value, valueType, origin);
  if (reason === undefined) return;
  throw new Error(`CONFIGURATION_SECRET_SETTING: ${subject} ${name}: ${reason}. Configuration is printed in logs and never `
    + `redacted. Declare the value as a secret with secret.env('${name}') (a callable runtime binding: secretEnv), `
    + 'and keep only its non-secret parts in configuration.');
}

/** True for the refusal {@link assertApplicationConfigurationSetting} throws: the author's error, never a fallback case. */
export function isApplicationConfigurationSecretRefusal(cause: unknown): boolean {
  return cause instanceof Error && cause.message.startsWith('CONFIGURATION_SECRET_SETTING: ');
}

function parsedUrl(value: string): URL | undefined {
  try { return new URL(value); } catch { return undefined; }
}

function decoded(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}
