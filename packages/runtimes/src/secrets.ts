import { type ApplicationSecretSourceBinding, isApplicationConfigurationBinding } from '@archimancy/archimancy';

const RUNTIME_SECRET_BRAND = Symbol.for('archimancy.runtimes.secretReference/v1');

export type RuntimeSecretReferenceKind =
  | 'secret-ref'
  | 'aws-secrets-manager'
  | 'env-secret'
  | 'generated-secret';

export interface RuntimeSecretReferenceBase {
  readonly [RUNTIME_SECRET_BRAND]: true;
  readonly kind: RuntimeSecretReferenceKind;
  readonly id: string;
  readonly key: string;
}

export interface RuntimeNamedSecretReference extends RuntimeSecretReferenceBase {
  readonly kind: 'secret-ref';
}

export interface RuntimeAwsSecretsManagerReference extends RuntimeSecretReferenceBase {
  readonly kind: 'aws-secrets-manager';
  readonly secretPath?: string;
}

export interface RuntimeEnvironmentSecretReference extends RuntimeSecretReferenceBase {
  readonly kind: 'env-secret';
  readonly environmentVariable: string;
}

export interface RuntimeGeneratedSecretReference extends RuntimeSecretReferenceBase {
  readonly kind: 'generated-secret';
  readonly characters: number;
}

export type RuntimeSecretReference =
  | RuntimeNamedSecretReference
  | RuntimeAwsSecretsManagerReference
  | RuntimeEnvironmentSecretReference
  | RuntimeGeneratedSecretReference;

export type RuntimeSecretInput = RuntimeSecretReference | ApplicationSecretSourceBinding;

export interface RuntimeSecretDeclaration {
  readonly id: string;
  readonly keys: readonly string[];
  readonly reference: RuntimeSecretInput;
  readonly generate?: { readonly characters: number };
}

function assertNonEmptyToken(value: string, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || /[\r\n\0]/u.test(value)) {
    throw new TypeError(`${label} must be a non-empty single-line identifier.`);
  }
  return value.trim();
}

/** Branded reference to a logical application secret + key projected by the active runtime. */
export function secretRef(id: string, key = 'value'): RuntimeNamedSecretReference {
  return Object.freeze({
    [RUNTIME_SECRET_BRAND]: true as const,
    kind: 'secret-ref' as const,
    id: assertNonEmptyToken(id, 'Secret id'),
    key: assertNonEmptyToken(key, 'Secret key'),
  });
}

/** Branded reference to an AWS Secrets Manager secret projected into Kubernetes via ESO. */
export function awsSecretRef(
  id: string,
  key = 'value',
  options?: { readonly secretPath?: string },
): RuntimeAwsSecretsManagerReference {
  const secretPath = options?.secretPath !== undefined
    ? assertNonEmptyToken(options.secretPath, 'AWS secret path')
    : undefined;
  return Object.freeze({
    [RUNTIME_SECRET_BRAND]: true as const,
    kind: 'aws-secrets-manager' as const,
    id: assertNonEmptyToken(id, 'AWS secret id'),
    key: assertNonEmptyToken(key, 'AWS secret key'),
    ...(secretPath !== undefined ? { secretPath } : {}),
  });
}

/** Branded reference to a host environment variable holding a local development secret. */
export function envSecretRef(
  environmentVariable: string,
  options?: { readonly id?: string; readonly key?: string },
): RuntimeEnvironmentSecretReference {
  const envVar = assertNonEmptyToken(environmentVariable, 'Secret environment variable');
  if (!/^[A-Z][A-Z0-9_]*$/u.test(envVar)) {
    throw new TypeError(`Secret environment variable must be UPPER_SNAKE_CASE, got ${JSON.stringify(environmentVariable)}.`);
  }
  return Object.freeze({
    [RUNTIME_SECRET_BRAND]: true as const,
    kind: 'env-secret' as const,
    id: assertNonEmptyToken(options?.id ?? envVar.toLowerCase().replaceAll('_', '-'), 'Secret id'),
    key: assertNonEmptyToken(options?.key ?? 'value', 'Secret key'),
    environmentVariable: envVar,
  });
}

/** Branded reference to a runtime-generated retained secret (never authored as a literal). */
export function generatedSecretRef(
  id: string,
  key = 'value',
  options?: { readonly characters?: number },
): RuntimeGeneratedSecretReference {
  const characters = options?.characters ?? 64;
  if (!Number.isSafeInteger(characters) || characters < 16 || characters > 512) {
    throw new TypeError(`Generated secret characters must be an integer between 16 and 512, got ${String(characters)}.`);
  }
  return Object.freeze({
    [RUNTIME_SECRET_BRAND]: true as const,
    kind: 'generated-secret' as const,
    id: assertNonEmptyToken(id, 'Generated secret id'),
    key: assertNonEmptyToken(key, 'Generated secret key'),
    characters,
  });
}

export function isRuntimeSecretReference(value: unknown): value is RuntimeSecretReference {
  return (
    typeof value === 'object'
    && value !== null
    && Reflect.get(value, RUNTIME_SECRET_BRAND) === true
  );
}

export function isRuntimeSecretInput(value: unknown): value is RuntimeSecretInput {
  if (isRuntimeSecretReference(value)) return true;
  return isApplicationConfigurationBinding(value) && value.kind === 'secret';
}

/**
 * Refuses raw string literals or unbranded plain objects in any secret slot.
 * Secret values must never travel through application or runtime specs.
 */
export function assertRuntimeSecretInput(value: unknown, path: string): RuntimeSecretInput {
  if (isRuntimeSecretInput(value)) return value;
  const receivedKind = typeof value === 'string' ? 'raw string literal' : typeof value;
  throw Object.assign(
    new Error(
      `RUNTIME_SECRET_LITERAL_REFUSED: ${path} received a ${receivedKind} instead of a branded secret reference. `
        + 'Never pass raw secret strings into runtime configuration; use secretRef(id, key), awsSecretRef(id, key), generatedSecretRef(id, key), envSecretRef(ENV_VAR), or secret(name) from @archimancy/archimancy.',
    ),
    { code: 'RUNTIME_SECRET_LITERAL_REFUSED' },
  );
}

export interface NormalizedRuntimeSecretMetadata {
  readonly name: string;
  readonly id: string;
  readonly keys: readonly string[];
  readonly kind: RuntimeSecretReferenceKind | 'archimancy-secret-binding';
  readonly generate?: { readonly characters: number };
}

export function normalizeRuntimeSecretDeclaration(
  name: string,
  input: RuntimeSecretInput | RuntimeSecretDeclaration,
): NormalizedRuntimeSecretMetadata {
  if (isRuntimeSecretInput(input)) {
    if (isRuntimeSecretReference(input)) {
      return Object.freeze({
        name,
        id: input.id,
        keys: Object.freeze([input.key]),
        kind: input.kind,
        ...(input.kind === 'generated-secret' ? { generate: { characters: input.characters } } : {}),
      });
    }
    const rawName = Reflect.get(input, 'name');
    const rawKey = Reflect.get(input, 'key');
    const id = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : name;
    const key = typeof rawKey === 'string' && rawKey.trim().length > 0 ? rawKey.trim() : 'value';
    return Object.freeze({
      name,
      id,
      keys: Object.freeze([key]),
      kind: 'archimancy-secret-binding' as const,
    });
  }
  if (typeof input === 'object' && input !== null && 'reference' in input) {
    assertRuntimeSecretInput(input.reference, `secrets.${name}.reference`);
    const id = assertNonEmptyToken(input.id, `secrets.${name}.id`);
    if (!Array.isArray(input.keys) || input.keys.length === 0) {
      throw new TypeError(`secrets.${name}.keys must declare at least one key name.`);
    }
    const keys = [...new Set(input.keys.map((key) => assertNonEmptyToken(key, `secrets.${name}.keys`)))]
      .sort();
    const kind = isRuntimeSecretReference(input.reference)
      ? input.reference.kind
      : 'archimancy-secret-binding';
    const generate = input.generate
      ?? (isRuntimeSecretReference(input.reference) && input.reference.kind === 'generated-secret'
        ? { characters: input.reference.characters }
        : undefined);
    return Object.freeze({
      name,
      id,
      keys: Object.freeze(keys),
      kind,
      ...(generate ? { generate } : {}),
    });
  }
  assertRuntimeSecretInput(input, `secrets.${name}`);
  throw new Error(`RUNTIME_SECRET_LITERAL_REFUSED: secrets.${name} is invalid.`);
}
