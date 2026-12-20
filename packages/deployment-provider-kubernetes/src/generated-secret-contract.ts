import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { compareSync, getRounds, hashSync, truncates } from "bcryptjs";
export type ApplicationGeneratedSecretValue =
  | {
      /**
       * Explicit operation-host binding. The environment variable name is
       * portable state; its value is resolved only while the Kubernetes
       * provider reconciles, for development or production installations.
       */
      readonly kind: "hostEnvironment";
      readonly name: string;
    }
  | {
      /** Extract one non-empty string property from a JSON environment value. */
      readonly kind: "hostEnvironmentJson";
      readonly name: string;
      readonly property: string;
    }
  | {
      readonly kind: "random";
      readonly bytes: number;
      readonly encoding: "base64url";
      /** At least 32 base64url characters preserve 192 bits of entropy. */
      readonly characters?: number;
    }
  | {
      /** Protocol-constrained ASCII key length; never a password entropy override. */
      readonly kind: "fixedLengthKey";
      readonly characters: 16 | 24 | 32;
    }
  | {
      /** Derive one bcrypt htpasswd entry from a sibling credential at reconciliation. */
      readonly kind: "htpasswd";
      readonly username: string;
      readonly passwordKey: string;
      readonly rounds: 10 | 12;
    }
  | {
      readonly kind: "jwkSet";
      readonly algorithm: "RS256";
      readonly modulusLength: 2048 | 3072 | 4096;
      readonly keyId: string;
    }
  | { readonly kind: "publicLiteral"; readonly value: string }
  | {
      readonly kind: "template";
      readonly segments: readonly (
        | { readonly kind: "literal"; readonly value: string }
        | { readonly kind: "value"; readonly key: string; readonly transform?: "uriComponent" }
      )[];
    };
export interface ApplicationGeneratedSecretProps {
  readonly deploymentNodeId: string;
  /** Stable application-installation identity; node ids are graph-local. */
  readonly deploymentOwnerId: string;
  readonly context: string;
  readonly namespace: string;
  readonly name: string;
  readonly secretType?: "Opaque" | "kubernetes.io/basic-auth";
  readonly values: Readonly<Record<string, ApplicationGeneratedSecretValue>>;
  readonly consumers: readonly string[];
  readonly deletionPolicy: "delete" | "retain";
  /** Alchemy dependency handles; values contain no credential material. */
  readonly prerequisites?: readonly unknown[];
}
export interface ApplicationGeneratedSecretAttributes
  extends Pick<
    ApplicationGeneratedSecretProps,
    "deploymentNodeId" | "namespace" | "name"
  > {
  readonly keys: readonly string[];
  readonly ownership: "managed" | "external";
  readonly ready: true;
}
/** Stable label projection; the full graph identity remains in an annotation. */
export function applicationGeneratedSecretDeploymentNodeLabel(deploymentNodeId: string): string {
  const value = deploymentNodeId.trim();
  if (
    value.length <= 63 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(value)
  ) {
    return value;
  }
  const digest = createHash("sha256").update(value).digest("hex").slice(0, 12);
  const readable = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 50)
    .replace(/[^a-z0-9]+$/g, "");
  return `${readable || "deployment-node"}-${digest}`;
}
function generatedValue(
  contract: Exclude<ApplicationGeneratedSecretValue, { kind: "template" | "htpasswd" }>,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  if (contract.kind === "hostEnvironment") {
    const value = environment[contract.name];
    if (!value) {
      throw new Error(
        `Generated Secret requires non-empty operation-host environment variable ${contract.name}.`,
      );
    }
    return value;
  }
  if (contract.kind === "hostEnvironmentJson") {
    const source = environment[contract.name];
    if (!source) {
      throw new Error(
        `Generated Secret requires non-empty operation-host environment variable ${contract.name}.`,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      throw new Error(
        `Generated Secret environment variable ${contract.name} must contain a JSON object.`,
      );
    }
    const value = parsed && typeof parsed === "object"
      ? Reflect.get(parsed, contract.property)
      : undefined;
    if (typeof value !== "string" || !value) {
      throw new Error(
        `Generated Secret environment variable ${contract.name} requires non-empty string property ${contract.property}.`,
      );
    }
    return value;
  }
  if (contract.kind === "publicLiteral") return contract.value;
  if (contract.kind === "fixedLengthKey") {
    return randomBytes(contract.characters).toString("base64url").slice(0, contract.characters);
  }
  if (contract.kind === "jwkSet") {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: contract.modulusLength,
      publicExponent: 0x10001,
    });
    const key = {
      ...privateKey.export({ format: "jwk" }),
      alg: contract.algorithm,
      kid: contract.keyId,
      use: "sig",
    };
    return JSON.stringify({ keys: [key] });
  }
  const encoded = randomBytes(contract.bytes).toString(contract.encoding);
  return contract.characters === undefined
    ? encoded
    : encoded.slice(0, contract.characters);
}

/** Materialize at the provider boundary; optional validated retained values prevent random rotation. */
export function materializeApplicationGeneratedSecretValues(
  contracts: Readonly<Record<string, ApplicationGeneratedSecretValue>>,
  environment: Readonly<Record<string, string | undefined>> = {},
  retainedValues?: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const generated: Record<string, string> = {};
  for (const [key, contract] of Object.entries(contracts)) {
    if (contract.kind !== "template" && contract.kind !== "htpasswd") {
      if (retainedValues && (contract.kind === "random" || contract.kind === "fixedLengthKey" || contract.kind === "jwkSet")) {
        const retained = retainedValues[key];
        if (!retained) throw new Error(`Retained generated Secret is missing key ${key}.`);
        generated[key] = retained;
      } else {
        generated[key] = generatedValue(contract, environment);
      }
    }
  }
  const pending = new Map(
    Object.entries(contracts).filter((entry) => entry[1].kind === "template" || entry[1].kind === "htpasswd"),
  );
  while (pending.size > 0) {
    const ready = [...pending].filter(([, contract]) => {
      if (contract.kind === "htpasswd") return generated[contract.passwordKey] !== undefined;
      if (contract.kind !== "template") return false;
      return contract.segments.every(
        (segment) =>
          segment.kind === "literal" || generated[segment.key] !== undefined,
      );
    });
    if (ready.length === 0) {
      throw new Error(
        `Generated Secret templates or derived values contain missing or cyclic sibling references: ${[
          ...pending.keys(),
        ].join(", ")}.`,
      );
    }
    for (const [key, contract] of ready) {
      if (contract.kind === "htpasswd") {
        const password = generated[contract.passwordKey];
        if (!password || truncates(password)) {
          throw new Error(`Generated Secret htpasswd ${key} requires a non-empty password of at most 72 UTF-8 bytes.`);
        }
        const retained = retainedValues?.[key];
        generated[key] = retained && htpasswdMatches(retained, password, contract)
          ? retained
          : `${contract.username}:${hashSync(password, contract.rounds)}\n`;
        pending.delete(key);
        continue;
      }
      if (contract.kind !== "template") continue;
      generated[key] = contract.segments
        .map((segment) => {
          if (segment.kind === "literal") return segment.value;
          const sibling = generated[segment.key];
          if (sibling === undefined) {
            throw new Error(`Generated Secret template references unresolved sibling ${segment.key}.`);
          }
          return segment.transform === "uriComponent"
            ? encodeURIComponent(sibling)
            : sibling;
        })
        .join("");
      pending.delete(key);
    }
  }
  return generated;
}

export function validateApplicationGeneratedSecretProps(
  props: ApplicationGeneratedSecretProps,
  materializedValues?: Readonly<Record<string, string>>,
): void {
  if (
    [
      props.deploymentNodeId,
      props.deploymentOwnerId,
      props.context,
      props.namespace,
      props.name,
    ].some((value) => !value.trim()) ||
    Object.keys(props.values).length === 0
  ) {
    throw new Error(
      "Generated Secret requires node, owner, context, namespace, name, and value contracts.",
    );
  }
  if (
    props.secretType !== undefined &&
    props.secretType !== "Opaque" &&
    props.secretType !== "kubernetes.io/basic-auth"
  ) {
    throw new Error(
      `Generated Secret ${props.namespace}/${props.name} has unsupported type ${JSON.stringify(props.secretType)}.`,
    );
  }
  for (const [key, contract] of Object.entries(props.values)) {
    validateGeneratedSecretValue(props, key, contract);
  }
  validateTemplateDependencies(props.values);
  if (materializedValues) {
    for (const [key, contract] of Object.entries(props.values)) {
      const value = materializedValues[key];
      if (contract.kind === "fixedLengthKey" && (!value
        || value.length !== contract.characters || [...value].some(character => character.charCodeAt(0) > 127))) {
        throw new Error(`Existing generated Secret ${props.namespace}/${props.name} key ${key} violates its protocol key contract.`);
      }
      if (contract.kind === "htpasswd" && (!value || !htpasswdMatches(
        value, materializedValues[contract.passwordKey], contract,
      ))) {
        throw new Error(`Existing generated Secret ${props.namespace}/${props.name} key ${key} violates its htpasswd sibling contract.`);
      }
    }
  }
}

function htpasswdMatches(
  entry: string,
  password: string | undefined,
  contract: Extract<ApplicationGeneratedSecretValue, { kind: "htpasswd" }>,
): boolean {
  if (!password || truncates(password) || !entry.startsWith(`${contract.username}:`)) return false;
  const hash = entry.slice(contract.username.length + 1).replace(/\n$/, "");
  return /^\$2[aby]\$(10|12)\$[./A-Za-z0-9]{53}$/.test(hash)
    && getRounds(hash) === contract.rounds && compareSync(password, hash);
}

function validateGeneratedSecretValue(props: ApplicationGeneratedSecretProps, key: string, contract: ApplicationGeneratedSecretValue): void {
  const identity = `${props.namespace}/${props.name} key ${key}`;
  if (!key.trim()) throw new Error("Generated Secret keys must not be empty.");
  if (
    contract.kind === "hostEnvironment" &&
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(contract.name)
  ) {
    throw new Error(
      `Generated Secret ${identity} has an invalid host environment binding.`,
    );
  }
  if (
    contract.kind === "hostEnvironmentJson" &&
    (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(contract.name) || !contract.property.trim())
  ) {
    throw new Error(
      `Generated Secret ${identity} has an invalid JSON host environment binding.`,
    );
  }
  if (
    contract.kind === "publicLiteral" &&
    (!contract.value.trim() ||
      /(?:password|passwd|token|private[-_]?key|client[-_]?secret|credential)/i.test(
        key,
      ))
  ) {
    throw new Error(
      `Generated Secret ${identity} cannot persist sensitive or empty literal material; use a random value contract.`,
    );
  }
  if (
    contract.kind === "random" &&
    (!Number.isInteger(contract.bytes) ||
      contract.bytes < 32 ||
      contract.bytes > 4096 ||
      contract.encoding !== "base64url" ||
      (contract.characters !== undefined &&
        (!Number.isInteger(contract.characters) ||
          contract.characters < 32 ||
          contract.characters >
            Math.floor((contract.bytes * 4 + 2) / 3))))
  ) {
    throw new Error(
      `Generated Secret ${identity} has an unsafe random value contract.`,
    );
  }
  if (
    contract.kind === "fixedLengthKey" && (
      ![16, 24, 32].includes(contract.characters)
      || /(?:password|passwd|token|credential)/i.test(key)
    )
  ) {
    throw new Error(`Generated Secret ${identity} requires a supported protocol key length (16, 24 or 32 ASCII characters) and cannot use this contract for passwords or tokens.`);
  }
  if (
    contract.kind === "htpasswd" && (
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(contract.username)
      || ![10, 12].includes(contract.rounds)
      || !contract.passwordKey.trim()
      || !Object.hasOwn(props.values, contract.passwordKey)
    )
  ) {
    throw new Error(`Generated Secret ${identity} has an invalid htpasswd derivation contract.`);
  }
  if (
    contract.kind === "jwkSet" &&
    (contract.algorithm !== "RS256" ||
      ![2048, 3072, 4096].includes(contract.modulusLength) ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/.test(
        contract.keyId,
      ))
  ) {
    throw new Error(
      `Generated Secret ${identity} has an unsafe JWK Set contract.`,
    );
  }
  if (
    contract.kind === "template" &&
    (contract.segments.length === 0 ||
      contract.segments.some((segment) =>
        segment.kind === "literal"
          ? segment.value.length === 0
          : !segment.key.trim()
            || !Object.hasOwn(props.values, segment.key)
            || (segment.transform !== undefined && segment.transform !== "uriComponent"),
      ))
  ) {
    throw new Error(
      `Generated Secret ${identity} has an invalid template contract.`,
    );
  }
}

function validateTemplateDependencies(values: Readonly<Record<string, ApplicationGeneratedSecretValue>>): void {
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (key: string): void => {
    if (visited.has(key)) return;
    const contract = values[key];
    if (!contract || visiting.has(key)) {
      throw new Error(`Generated Secret templates or derived values contain missing or cyclic sibling references: ${key}.`);
    }
    visiting.add(key);
    const dependencies = contract.kind === "htpasswd"
      ? [contract.passwordKey]
      : contract.kind === "template"
        ? contract.segments.flatMap(segment => segment.kind === "value" ? [segment.key] : [])
        : [];
    for (const dependency of dependencies) visit(dependency);
    visiting.delete(key);
    visited.add(key);
  };
  for (const key of Object.keys(values)) visit(key);
}
