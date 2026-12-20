// typecast-file-boundary: Alchemy's provider service is generic over its
// resource; the wrapper forwards it with a reconcile that keeps generated values.
import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import * as AWS from "alchemy/AWS";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

interface SecretReconcile {
  readonly news: { readonly name?: string; readonly generateSecretString?: unknown };
  readonly output?: { readonly secretArn?: string };
}

/**
 * The reconcile input with the generated value kept: once the secret exists,
 * `generateSecretString` is dropped, so the update sends metadata and tags
 * only. Alchemy's provider otherwise generates a fresh value on every update,
 * and any prop change (a tag, the description) is an update.
 */
export function keepGeneratedSecretValue<I extends SecretReconcile>(input: I, exists: boolean): I {
  if (!exists || input.news.generateSecretString === undefined) return input;
  const { generateSecretString: _generated, ...news } = input.news;
  return { ...input, news } as I;
}

/** The live value of a generated secret: absent, holding its declared generated shape, holding a live generated key whose template fields drifted, or incomplete. */
export type GeneratedSecretState = "absent" | "generated" | "template-drift" | "incomplete";

interface GenerateRequest { readonly secretStringTemplate?: unknown; readonly generateStringKey?: unknown }

/**
 * Classifies a stored secret value against `generateSecretString` without ever returning secret material.
 * - `"generated"`: valid JSON holding every declared template field and a non-empty generated key.
 * - `"template-drift"`: valid JSON holding a non-empty generated key, but one or more template fields differ.
 *   Overwriting `AWSCURRENT` in place would rotate live credentials before consumers/roles are provisioned.
 * - `"incomplete"`: missing, unparseable, not a JSON object, or missing a non-empty generated key.
 */
export function classifyGeneratedSecretValue(value: string | undefined, generate: unknown): Exclude<GeneratedSecretState, "absent"> {
  const request = (generate ?? {}) as GenerateRequest;
  const key = typeof request.generateStringKey === "string" ? request.generateStringKey : "password";
  let template: unknown = {};
  let stored: unknown;
  try {
    template = JSON.parse(typeof request.secretStringTemplate === "string" ? request.secretStringTemplate : "{}");
    stored = JSON.parse(value ?? "");
  } catch {
    return "incomplete";
  }
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return "incomplete";
  const fields = stored as Record<string, unknown>;
  if (typeof fields[key] !== "string" || (fields[key] as string).length === 0) return "incomplete";
  const expected = template && typeof template === "object" && !Array.isArray(template) ? template as Record<string, unknown> : {};
  return Object.entries(expected).every(([field, declared]) => fields[field] === declared)
    ? "generated"
    : "template-drift";
}

/**
 * Whether a stored value carries the shape `generateSecretString` declares:
 * every template field with its declared value, plus a non-empty generated
 * key. A value that lost them (written empty by an earlier defect, or edited)
 * cannot be kept; template-field drift is reported separately via
 * {@link classifyGeneratedSecretValue} so live credentials are never rotated mid-deploy.
 */
export function holdsGeneratedSecretValue(value: string | undefined, generate: unknown): boolean {
  return classifyGeneratedSecretValue(value, generate) === "generated";
}

function driftedTemplateFields(generate: unknown): readonly string[] {
  const request = (generate ?? {}) as GenerateRequest;
  try {
    const template = JSON.parse(typeof request.secretStringTemplate === "string" ? request.secretStringTemplate : "{}");
    return template && typeof template === "object" && !Array.isArray(template) ? Object.keys(template as Record<string, unknown>) : [];
  } catch {
    return [];
  }
}

/**
 * The live state of a generated secret. Recorded or not (state lost, a raced
 * create), an existing secret is read so a value without its generated shape
 * is repaired rather than kept.
 */
export const applicationAwsGeneratedSecretState = <R>(
  input: SecretReconcile,
  inspect: (name: string, generate: unknown) => Effect.Effect<GeneratedSecretState, unknown, R>,
): Effect.Effect<GeneratedSecretState, unknown, R> => {
  const name = input.news.name ?? input.output?.secretArn;
  if (input.news.generateSecretString === undefined || !name) {
    return Effect.succeed(input.output?.secretArn ? "generated" : "absent");
  }
  return inspect(input.output?.secretArn ?? name, input.news.generateSecretString);
};

/** Reconciles through `reconcile` with the generated value kept once the secret holds it, failing closed on live template drift. */
export const reconcileKeepingGeneratedSecret = <A, R1, R2>(
  reconcile: (input: SecretReconcile) => Effect.Effect<A, unknown, R1>,
  inspect: (name: string, generate: unknown) => Effect.Effect<GeneratedSecretState, unknown, R2>,
) => (input: SecretReconcile): Effect.Effect<A, unknown, R1 | R2> => Effect.gen(function* () {
  const state = yield* applicationAwsGeneratedSecretState(input, inspect);
  if (state === "template-drift") {
    const name = input.news.name ?? input.output?.secretArn ?? "unknown";
    const fields = driftedTemplateFields(input.news.generateSecretString);
    return yield* Effect.fail(new Error(
      `RETAINED_SECRET_TEMPLATE_DRIFT: Secret ${name} already holds a live generated value whose template fields (${fields.join(", ") || "template"}) differ from the desired declaration. Provision the target identity first and rotate explicitly instead of overwriting AWSCURRENT mid-deploy.`,
    ));
  }
  return yield* reconcile(keepGeneratedSecretValue(input, state === "generated"));
});

const inspectLive = (name: string, generate: unknown) => secretsmanager.describeSecret({ SecretId: name }).pipe(
  Effect.flatMap((described) => {
    // A secret scheduled for deletion is gone for this purpose: the provider recreates it.
    if (!described.ARN || described.DeletedDate) return Effect.succeed<GeneratedSecretState>("absent");
    // The value is read only to check its shape; it is neither returned nor recorded.
    return secretsmanager.getSecretValue({ SecretId: described.ARN }).pipe(
      Effect.map((current): GeneratedSecretState => {
        const value = current.SecretString === undefined || typeof current.SecretString === "string"
          ? current.SecretString
          : Redacted.value(current.SecretString);
        return classifyGeneratedSecretValue(value, generate);
      }),
    );
  }),
  Effect.catchTag("ResourceNotFoundException", () => Effect.succeed<GeneratedSecretState>("absent")),
);

const secretProvider = Provider.Provider<AWS.SecretsManager.Secret>(AWS.SecretsManager.Secret.Type);

/**
 * Alchemy's Secrets Manager provider, generating a `generateSecretString`
 * value only when it creates the secret, or when the stored value lacks the
 * declared generated shape (then once, to repair it). A retained generated secret (a key
 * that encrypts restored data) or a generated database password therefore
 * keeps its value across every later apply.
 */
export function applicationAwsGeneratedSecretProvider() {
  return Layer.effect(
    // typecast: Alchemy's provider key is the same service key under Alchemy's own Effect typings.
    secretProvider as never,
    Effect.gen(function* () {
      const inner = yield* secretProvider;
      const reconcile = inner.reconcile as (input: never) => Effect.Effect<unknown, unknown, never>;
      return { ...inner, reconcile: reconcileKeepingGeneratedSecret((input) => reconcile(input as never), inspectLive) } as never;
    }),
  ).pipe(Layer.provide(AWS.SecretsManager.SecretProvider()));
}
