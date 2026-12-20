// typecast-file-boundary: Distilled AWS and Alchemy use independently generic
// state types; assertions are isolated to this provider implementation edge.
import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { generateNatsSeed, issueNatsOperatorAccounts, type NatsAccountConfig, type NatsAccountLimits, type NatsSeedKind } from "typekro/nats";

/** One project's account: its seed's retained secret, subject prefix and required limits. */
export interface ApplicationAwsEventLogAccountProps {
  readonly name: string;
  readonly secretName: string;
  readonly subjectPrefix: string;
  readonly limits: NatsAccountLimits;
  readonly users?: readonly {
    readonly name: string;
    readonly subjectPrefix: string;
    readonly inboxPrefix: string;
    readonly stream: string;
    readonly seedSecretName: string;
    readonly credentialsPath: string;
  }[];
}

export interface ApplicationAwsEventLogOperatorProps {
  /** The retained KMS key every seed secret is encrypted with. */
  readonly encryptionKeyArn: string;
  readonly operator: { readonly name: string; readonly secretName: string };
  readonly systemAccount: { readonly secretName: string };
  readonly accounts: readonly ApplicationAwsEventLogAccountProps[];
  /** Fixed issue time, so reissuing gives byte-identical JWTs. */
  readonly issuedAt: number;
}

/** Public values only: the seeds never leave Secrets Manager and this apply. */
export interface ApplicationAwsEventLogOperatorState {
  /** The nats.conf fragment for operator mode with the memory resolver. */
  readonly serverConfig: string;
  readonly operatorPublicKey: string;
  /** Account name to account public key. */
  readonly accounts: Readonly<Record<string, string>>;
}

type ApplicationAwsEventLogOperatorResource = AlchemyResource<
  "Archimancy.AWS.EventLogOperator",
  ApplicationAwsEventLogOperatorProps,
  ApplicationAwsEventLogOperatorState
>;

/**
 * The shared event log's operator, system account and per-project accounts.
 * Each nkey seed is generated once, with TypeKro, into its own retained
 * Secrets Manager secret encrypted with the retained key, and is never
 * overwritten: a recreate reuses it, so every account keeps its identity (the
 * key JetStream stores its data under). Every apply then reissues the JWTs
 * from the seeds with TypeKro, deterministically, and keeps only the public
 * server configuration. Removing the resource leaves the secrets in place.
 */
export const ApplicationAwsEventLogOperator = Resource<ApplicationAwsEventLogOperatorResource>(
  "Archimancy.AWS.EventLogOperator",
);

/** The Secrets Manager calls the resource makes; the provider passes the real ones, tests a fake. */
export interface ApplicationAwsEventLogSecretsApi<R = never> {
  /** The secret's value, or undefined when no secret of that name exists. */
  readonly read: (name: string) => Effect.Effect<string | undefined, unknown, R>;
  /** Creates the secret; reports `exists` (and changes nothing) when another apply created it first. */
  readonly create: (name: string, value: string, kmsKeyId: string) => Effect.Effect<"created" | "exists", unknown, R>;
}

const seedPattern = /^S[OAU][A-Z2-7]{56}$/u;

/** Reads a seed secret, creating it with a new seed when it does not exist. Never overwrites. */
export const getOrCreateApplicationAwsEventLogSeed = <R>(
  api: ApplicationAwsEventLogSecretsApi<R>,
  name: string,
  kind: NatsSeedKind,
  kmsKeyId: string,
): Effect.Effect<string, unknown, R> => Effect.gen(function* () {
  let value = yield* api.read(name);
  if (value === undefined) {
    yield* api.create(name, generateNatsSeed(kind), kmsKeyId);
    // Read back either way: when another apply won the create, its seed is the one kept.
    value = yield* api.read(name);
  }
  if (value === undefined || !seedPattern.test(value)) {
    // Never echo the value: it is key material.
    return yield* Effect.fail(new Error(`Event log key ${name} does not hold an nkey seed. It is retained: fix or remove it by hand; nothing was changed.`));
  }
  return value;
});

export const reconcileApplicationAwsEventLogOperator = <R>(
  api: ApplicationAwsEventLogSecretsApi<R>,
  props: ApplicationAwsEventLogOperatorProps,
): Effect.Effect<ApplicationAwsEventLogOperatorState, unknown, R> => Effect.gen(function* () {
  const seed = (name: string, kind: NatsSeedKind) => getOrCreateApplicationAwsEventLogSeed(api, name, kind, props.encryptionKeyArn);
  const operatorSeed = yield* seed(props.operator.secretName, "operator");
  const systemSeed = yield* seed(props.systemAccount.secretName, "account");
  const accounts: NatsAccountConfig[] = [];
  for (const account of props.accounts) {
    const users: NonNullable<NatsAccountConfig["users"]>[number][] = [];
    for (const user of account.users ?? []) {
      users.push({
        name: user.name,
        seed: yield* seed(user.seedSecretName, "user"),
        subjectPrefix: user.subjectPrefix,
        inboxPrefix: user.inboxPrefix,
        // TEMPORARY: the whole JetStream API of the project's account, because TypeKro's stream-scoped grant lacks
        // $JS.API.INFO and the STREAM.NAMES and LIST subjects a consumer needs. Narrow this back to
        // `{ streams: [user.stream] }` once the TypeKro change (see the PR named in the platform STATUS) is released.
        jetStream: true,
      });
    }
    accounts.push({
      name: account.name,
      seed: yield* seed(account.secretName, "account"),
      subjectPrefix: account.subjectPrefix,
      limits: account.limits,
      ...(users.length > 0 ? { users } : {}),
    });
  }
  const issued = yield* Effect.tryPromise(() => issueNatsOperatorAccounts({
    operator: { name: props.operator.name, seed: operatorSeed },
    systemAccount: { seed: systemSeed },
    accounts,
    issuedAt: props.issuedAt,
  }));
  for (const account of props.accounts) {
    for (const user of account.users ?? []) {
      const credential = issued.accounts.find(({ name }) => name === account.name)?.users.find(({ name }) => name === user.name);
      if (!credential || credential.inboxPrefix !== user.inboxPrefix) {
        return yield* Effect.fail(new Error(`The event log issuer did not return the selected user for ${user.credentialsPath}.`));
      }
      const value = JSON.stringify({ creds: credential.creds });
      let held = yield* api.read(user.credentialsPath);
      if (held === undefined) {
        yield* api.create(user.credentialsPath, value, props.encryptionKeyArn);
        held = yield* api.read(user.credentialsPath);
      }
      if (held !== value) {
        return yield* Effect.fail(new Error(`The retained event log credential at ${user.credentialsPath} needs an explicit rotation.`));
      }
    }
  }
  return {
    serverConfig: issued.serverConfig,
    operatorPublicKey: issued.operator.publicKey,
    accounts: Object.fromEntries(issued.accounts.map(({ name, publicKey }) => [name, publicKey])),
  };
});

type SecretsRequirements = Effect.Services<ReturnType<typeof secretsmanager.getSecretValue>>;

const secretsApi: ApplicationAwsEventLogSecretsApi<SecretsRequirements> = {
  read: (name) => secretsmanager.getSecretValue({ SecretId: name }).pipe(
    Effect.map((response) => (Redacted.isRedacted(response.SecretString) ? Redacted.value(response.SecretString) : response.SecretString)),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)),
  ),
  create: (name, value, kmsKeyId) => secretsmanager.createSecret({
    Name: name,
    SecretString: value,
    KmsKeyId: kmsKeyId,
    Tags: [{ Key: "archimancy.com/managed-by", Value: "platform-event-log" }],
  }).pipe(
    Effect.as("created" as const),
    Effect.catchTag("ResourceExistsException", () => Effect.succeed("exists" as const)),
  ),
};

export function applicationAwsEventLogOperatorProvider() {
  return Provider.succeed(ApplicationAwsEventLogOperator, {
    version: 1,
    list: () => Effect.succeed([]),
    // Nothing live to read but the seeds; the recorded public output stands.
    read: ({ output }) => Effect.succeed(output) as never,
    // typecast: Secrets Manager and issuing errors surface to Alchemy as defects of the apply.
    reconcile: ({ news }) => reconcileApplicationAwsEventLogOperator(secretsApi, news).pipe(Effect.orDie) as never,
    // The seeds are retained: an account keeps its identity across a recreate.
    delete: () => Effect.void as never,
  });
}
