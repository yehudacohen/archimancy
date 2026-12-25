// typecast-file-boundary: Distilled AWS and Alchemy use independently generic
// state types; assertions are isolated to this provider implementation edge.
import { randomBytes } from "node:crypto";
import * as ssm from "@distilled.cloud/aws/ssm";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/** AWS SSM Parameter Store Standard-tier maximum payload size ($0.00/mo tier). */
export const AWS_SSM_STANDARD_MAX_VALUE_BYTES = 4096;

export interface ApplicationAwsSsmDatabaseCredentialsProps {
  /** SSM parameter name, e.g. `/<product>/<env>/postgres/roles/workloads/<role>`. */
  readonly name: string;
  readonly accountId: string;
  readonly region: string;
  readonly username: string;
  readonly passwordLength?: number;
  readonly encryptionKeyArn?: string;
  readonly tags?: Readonly<Record<string, string>>;
}

export interface ApplicationAwsSsmDatabaseCredentialsState {
  readonly name: string;
  /** Deterministic IAM ARN matching `arn:aws:ssm:<region>:<accountId>:parameter<name>`. */
  readonly parameterArn: string;
  readonly version: number;
  readonly username: string;
}

export interface ApplicationAwsSsmSecretProps {
  /** SSM parameter name, e.g. `/<product>/<env>/identity/kratos-cookie`. */
  readonly name: string;
  readonly accountId: string;
  readonly region: string;
  /** When set, generates `{"username":...,"password":...}` (Postgres role credential). */
  readonly username?: string;
  /** When set, generates `{"CLIENT_ID":...,"<generatedKey ?? CLIENT_SECRET>":...}` (OAuth2 machine client). */
  readonly clientId?: string;
  /** JSON field name for the generated secret value (defaults to `"value"`, `"password"` for `username`, or `"CLIENT_SECRET"` for `clientId`). */
  readonly generatedKey?: string;
  /** Length of the generated URL-safe value. */
  readonly passwordLength?: number;
  /** When true (e.g. retired machine client), never generates or overwrites a secret value; preserves existing parameter or stores `{}`. */
  readonly retired?: boolean;
  readonly encryptionKeyArn?: string;
  readonly tags?: Readonly<Record<string, string>>;
}

export interface ApplicationAwsSsmSecretState {
  readonly name: string;
  /** Deterministic IAM ARN matching `arn:aws:ssm:<region>:<accountId>:parameter<name>`. */
  readonly parameterArn: string;
  readonly version: number;
}

type ApplicationAwsSsmDatabaseCredentialsResource = AlchemyResource<
  "Archimancy.AWS.SSM.DatabaseCredentials",
  ApplicationAwsSsmDatabaseCredentialsProps,
  ApplicationAwsSsmDatabaseCredentialsState
>;

type ApplicationAwsSsmSecretResource = AlchemyResource<
  "Archimancy.AWS.SSM.Secret",
  ApplicationAwsSsmSecretProps,
  ApplicationAwsSsmSecretState
>;

/**
 * Generates a URL-safe Postgres role password once and stores it as a
 * KMS-encrypted Standard-tier AWS SSM Parameter Store `SecureString` JSON
 * payload (`{"username":"...","password":"..."}`). Standard-tier parameters
 * cost $0.00/month (up to 10,000 per region, <= 4 KB each).
 *
 * The generated password never enters plans, Alchemy state, outputs, or logs;
 * re-applies preserve the live parameter version without rotating credentials.
 */
export const ApplicationAwsSsmDatabaseCredentials = Resource<ApplicationAwsSsmDatabaseCredentialsResource>(
  "Archimancy.AWS.SSM.DatabaseCredentials",
);

/**
 * Generates a retained JSON secret once and stores it as a KMS-encrypted
 * Standard-tier AWS SSM Parameter Store `SecureString` (`$0.00/mo`, `<= 4 KB`).
 * Used for framework identity keys, OAuth2 machine clients, generated app
 * secrets, and platform Postgres role credentials.
 */
export const ApplicationAwsSsmSecret = Resource<ApplicationAwsSsmSecretResource>(
  "Archimancy.AWS.SSM.Secret",
);

/** Injected SSM API boundary for production execution and deterministic unit tests. */
export interface ApplicationAwsSsmSecureStringApi<R = never> {
  readonly readVersion: (name: string) => Effect.Effect<number | undefined, unknown, R>;
  readonly create: (input: {
    readonly name: string;
    readonly value: string;
    readonly encryptionKeyArn?: string;
    readonly tags: Readonly<Record<string, string>>;
  }) => Effect.Effect<number, unknown, R>;
  readonly remove: (name: string) => Effect.Effect<void, unknown, R>;
}

export function applicationAwsSsmParameterArn(
  accountId: string,
  region: string,
  name: string,
): string {
  const normalizedName = name.startsWith("/") ? name : `/${name}`;
  return `arn:aws:ssm:${region}:${accountId}:parameter${normalizedName}`;
}

export function generateUrlSafeDatabasePassword(length = 48): string {
  if (!Number.isInteger(length) || length < 16 || length > 256) {
    throw new Error(
      `SSM_DATABASE_PASSWORD_LENGTH_INVALID: passwordLength must be an integer between 16 and 256, received ${String(length)}.`,
    );
  }
  return randomBytes(length).toString("base64url").slice(0, length);
}

export const reconcileApplicationAwsSsmDatabaseCredentials = <R>(
  api: ApplicationAwsSsmSecureStringApi<R>,
  props: ApplicationAwsSsmDatabaseCredentialsProps,
  generatePassword: (length: number) => string = generateUrlSafeDatabasePassword,
): Effect.Effect<ApplicationAwsSsmDatabaseCredentialsState, unknown, R> =>
  Effect.gen(function* () {
    const parameterArn = applicationAwsSsmParameterArn(
      props.accountId,
      props.region,
      props.name,
    );
    const existingVersion = yield* api.readVersion(props.name);
    if (existingVersion !== undefined) {
      return {
        name: props.name,
        parameterArn,
        version: existingVersion,
        username: props.username,
      };
    }
    const password = generatePassword(props.passwordLength ?? 48);
    const payload = JSON.stringify({
      username: props.username,
      password,
    });
    if (Buffer.byteLength(payload, "utf8") > AWS_SSM_STANDARD_MAX_VALUE_BYTES) {
      return yield* Effect.fail(
        new Error(
          `SSM_DATABASE_CREDENTIAL_TOO_LARGE: ${props.name} exceeds Standard-tier ${AWS_SSM_STANDARD_MAX_VALUE_BYTES}-byte limit.`,
        ),
      );
    }
    const version = yield* api.create({
      name: props.name,
      value: payload,
      ...(props.encryptionKeyArn
        ? { encryptionKeyArn: props.encryptionKeyArn }
        : {}),
      tags: props.tags ?? {},
    });
    return {
      name: props.name,
      parameterArn,
      version,
      username: props.username,
    };
  });

export const reconcileApplicationAwsSsmSecret = <R>(
  api: ApplicationAwsSsmSecureStringApi<R>,
  props: ApplicationAwsSsmSecretProps,
  generatePassword: (length: number) => string = generateUrlSafeDatabasePassword,
): Effect.Effect<ApplicationAwsSsmSecretState, unknown, R> =>
  Effect.gen(function* () {
    const parameterArn = applicationAwsSsmParameterArn(
      props.accountId,
      props.region,
      props.name,
    );
    const existingVersion = yield* api.readVersion(props.name);
    if (existingVersion !== undefined) {
      return {
        name: props.name,
        parameterArn,
        version: existingVersion,
      };
    }
    const payload = props.retired
      ? "{}"
      : (() => {
          const length = props.passwordLength ?? 48;
          const secretValue = generatePassword(length);
          if (props.username) {
            return JSON.stringify({ username: props.username, password: secretValue });
          }
          if (props.clientId) {
            return JSON.stringify({
              CLIENT_ID: props.clientId,
              [props.generatedKey ?? "CLIENT_SECRET"]: secretValue,
            });
          }
          return JSON.stringify({
            [props.generatedKey ?? "value"]: secretValue,
          });
        })();
    if (Buffer.byteLength(payload, "utf8") > AWS_SSM_STANDARD_MAX_VALUE_BYTES) {
      return yield* Effect.fail(
        new Error(
          `SSM_SECRET_TOO_LARGE: ${props.name} exceeds Standard-tier ${AWS_SSM_STANDARD_MAX_VALUE_BYTES}-byte limit.`,
        ),
      );
    }
    const version = yield* api.create({
      name: props.name,
      value: payload,
      ...(props.encryptionKeyArn
        ? { encryptionKeyArn: props.encryptionKeyArn }
        : {}),
      tags: props.tags ?? {},
    });
    return {
      name: props.name,
      parameterArn,
      version,
    };
  });

export const deleteApplicationAwsSsmDatabaseCredentials = <R>(
  api: ApplicationAwsSsmSecureStringApi<R>,
  state: ApplicationAwsSsmDatabaseCredentialsState,
): Effect.Effect<void, unknown, R> => api.remove(state.name);

export const deleteApplicationAwsSsmSecret = <R>(
  api: ApplicationAwsSsmSecureStringApi<R>,
  state: ApplicationAwsSsmSecretState,
): Effect.Effect<void, unknown, R> => api.remove(state.name);

type SsmRequirements = Effect.Services<ReturnType<typeof ssm.getParameter>>;

const ssmSecureStringStore: ApplicationAwsSsmSecureStringApi<SsmRequirements> = {
  readVersion: (name) =>
    ssm.getParameter({ Name: name, WithDecryption: false }).pipe(
      Effect.map(({ Parameter }) => Parameter?.Version),
      Effect.catchTag("ParameterNotFound", () => Effect.succeed(undefined)),
    ),
  create: ({ name, value, encryptionKeyArn, tags }) =>
    ssm
      .putParameter({
        Name: name,
        Value: Redacted.make(value),
        Type: "SecureString",
        Tier: "Standard",
        ...(encryptionKeyArn ? { KeyId: encryptionKeyArn } : {}),
        Overwrite: false,
        Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      })
      .pipe(
        Effect.catchTag("ParameterAlreadyExists", () =>
          ssm
            .getParameter({ Name: name, WithDecryption: false })
            .pipe(Effect.map(({ Parameter }) => ({ Version: Parameter?.Version }))),
        ),
        Effect.flatMap(({ Version }) =>
          Version === undefined
            ? Effect.fail(new Error(`SSM returned no version for ${name}.`))
            : Effect.succeed(Version),
        ),
      ),
  remove: (name) =>
    ssm.deleteParameter({ Name: name }).pipe(
      Effect.catchTag("ParameterNotFound", () => Effect.void),
      Effect.asVoid,
    ),
};

export function applicationAwsSsmDatabaseCredentialsProvider() {
  return Provider.succeed(ApplicationAwsSsmDatabaseCredentials, {
    version: 1,
    list: () => Effect.succeed([]),
    read: ({ output }) => Effect.succeed(output),
    // typecast: SSM errors surface to Alchemy as defects of the apply.
    reconcile: ({ news }) =>
      reconcileApplicationAwsSsmDatabaseCredentials(
        ssmSecureStringStore,
        news,
      ).pipe(Effect.orDie) as never,
    // typecast: SSM errors surface to Alchemy as defects of the delete.
    delete: ({ output }) =>
      deleteApplicationAwsSsmDatabaseCredentials(
        ssmSecureStringStore,
        output,
      ).pipe(Effect.orDie) as never,
  });
}

export function applicationAwsSsmSecretProvider() {
  return Provider.succeed(ApplicationAwsSsmSecret, {
    version: 1,
    list: () => Effect.succeed([]),
    read: ({ output }) => Effect.succeed(output),
    // typecast: SSM errors surface to Alchemy as defects of the apply.
    reconcile: ({ news }) =>
      reconcileApplicationAwsSsmSecret(
        ssmSecureStringStore,
        news,
      ).pipe(Effect.orDie) as never,
    // typecast: SSM errors surface to Alchemy as defects of the delete.
    delete: ({ output }) =>
      deleteApplicationAwsSsmSecret(
        ssmSecureStringStore,
        output,
      ).pipe(Effect.orDie) as never,
  });
}
