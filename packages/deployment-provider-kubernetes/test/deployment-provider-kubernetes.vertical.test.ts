import { compareSync, getRounds } from "bcryptjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostEnvironmentSecretData, hostEnvironmentSecretDrifted } from "../src/generated-secret-host-environment.js";
import {
  type ApplicationGeneratedSecretProps,
  applicationGeneratedSecretDeploymentNodeLabel,
  materializeApplicationGeneratedSecretValues,
  validateApplicationGeneratedSecretProps,
} from "../src/index.js";

const base: Omit<ApplicationGeneratedSecretProps, "values"> = {
  deploymentNodeId: "external.generated-secret.chirp.hatchet",
  deploymentOwnerId:
    "sha256:6dab8e68aedb65dfa3d705f92825b7cf71a8fffb157beccd2b0e84f56a061204",
  context: "orbstack",
  namespace: "chirp",
  name: "hatchet-admin",
  consumers: ["provider.workflow-engine"],
  deletionPolicy: "delete",
};

describe("Kubernetes generated-Secret deployment provider", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("rotates a host password with derived values while preserving unrelated retained keys and stable observations", () => {
    const values: ApplicationGeneratedSecretProps['values'] = {
      entry: { kind: "htpasswd", username: "registry_user", passwordKey: "password", rounds: 10 },
      rawPassword: { kind: "hostEnvironment", name: "ARCHIMANCY_SYNTHETIC_HTPASSWD_PASSWORD" },
      password: { kind: "template", segments: [{ kind: "literal", value: "auth:" }, { kind: "value", key: "rawPassword" }] },
      authFile: { kind: "template", segments: [{ kind: "literal", value: "credentials=" }, { kind: "value", key: "entry" }] },
      privateJwks: { kind: "jwkSet", algorithm: "RS256", modulusLength: 2048, keyId: "neutral-registry-v1" },
      randomCredential: { kind: "random", bytes: 32, encoding: "base64url" },
      secretKey: { kind: "fixedLengthKey", characters: 16 },
      uri: { kind: "template", segments: [{ kind: "literal", value: "https://user:" },
        { kind: "value", key: "password", transform: "uriComponent" }, { kind: "literal", value: "@example.test" }] },
    };
    const props = { ...base, values };
    const initial = materializeApplicationGeneratedSecretValues(values, { ARCHIMANCY_SYNTHETIC_HTPASSWD_PASSWORD: "old-synthetic-password" });
    const encode = (data: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(data).map(
      ([key, value]) => [key, Buffer.from(value, "utf8").toString("base64")],
    ));
    const existing = { data: encode(initial) };
    vi.stubEnv("ARCHIMANCY_SYNTHETIC_HTPASSWD_PASSWORD", "old-synthetic-password");
    expect(hostEnvironmentSecretDrifted(existing, props)).toBe(false);
    expect(hostEnvironmentSecretData(props, existing)).toEqual(existing.data);
    vi.stubEnv("ARCHIMANCY_SYNTHETIC_HTPASSWD_PASSWORD", "new-synthetic/p@ssword");
    expect(hostEnvironmentSecretDrifted(existing, props)).toBe(true);
    const desired = hostEnvironmentSecretData(props, existing);
    const rotated = Object.fromEntries(Object.entries({ ...existing.data, ...desired }).map(
      ([key, value]) => [key, Buffer.from(value, "base64").toString("utf8")],
    ));
    expect(rotated.rawPassword).toBe("new-synthetic/p@ssword");
    expect(rotated.password).toBe("auth:new-synthetic/p@ssword");
    expect(rotated.uri).toBe("https://user:auth%3Anew-synthetic%2Fp%40ssword@example.test");
    expect(rotated.authFile).toBe(`credentials=${rotated.entry}`);
    expect(rotated.privateJwks).toBe(initial.privateJwks);
    expect(rotated.randomCredential).toBe(initial.randomCredential);
    expect(rotated.secretKey).toBe(initial.secretKey);
    expect(compareSync(rotated.password ?? "", (rotated.entry ?? "").slice("registry_user:".length).trimEnd())).toBe(true);
    expect(() => validateApplicationGeneratedSecretProps(props, rotated)).not.toThrow();
    expect(hostEnvironmentSecretDrifted({ data: encode(rotated) }, props)).toBe(false);
    expect(hostEnvironmentSecretData(props, { data: encode(rotated) })).toEqual(encode(rotated));
    vi.stubEnv("ARCHIMANCY_SYNTHETIC_HTPASSWD_PASSWORD", undefined);
    expect(hostEnvironmentSecretData(props, { data: encode(rotated) })).toEqual({});
  });

  it("rejects retained protocol and derived credential mismatches without replacing data", () => {
    const values: ApplicationGeneratedSecretProps['values'] = {
      password: { kind: "random", bytes: 32, encoding: "base64url" },
      entry: { kind: "htpasswd", username: "registry_user", passwordKey: "password", rounds: 10 },
      secretKey: { kind: "fixedLengthKey", characters: 16 },
    };
    const props = { ...base, values };
    const retained = materializeApplicationGeneratedSecretValues(values);
    const original = JSON.stringify(retained);
    expect(() => validateApplicationGeneratedSecretProps(props, retained)).not.toThrow();
    expect(() => validateApplicationGeneratedSecretProps(props, { ...retained, password: "mismatched-sibling" })).toThrow(/htpasswd sibling contract/);
    expect(() => validateApplicationGeneratedSecretProps(props, { ...retained, entry: (retained.entry ?? "").replace("registry_user:", "different_user:") })).toThrow(/htpasswd sibling contract/);
    expect(() => validateApplicationGeneratedSecretProps({ ...props, values: { ...values, entry: { kind: "htpasswd", username: "registry_user", passwordKey: "password", rounds: 12 } } }, retained)).toThrow(/htpasswd sibling contract/);
    for (const secretKey of ["too-short", "a".repeat(17), "é".repeat(16)]) {
      expect(() => validateApplicationGeneratedSecretProps(props, { ...retained, secretKey })).toThrow(/protocol key contract/);
    }
    expect(JSON.stringify(retained)).toBe(original);
  });

  it("derives a bcrypt entry from the exact generated sibling password without shell commands", () => {
    const values: ApplicationGeneratedSecretProps['values'] = {
      // Deliberately precedes its sibling: generation must follow value dependencies.
      REGISTRY_HTPASSWD: {
        kind: "htpasswd", username: "registry_user", passwordKey: "REGISTRY_PASSWD", rounds: 10,
      },
      REGISTRY_PASSWD: { kind: "random", bytes: 32, encoding: "base64url" },
      secretKey: { kind: "fixedLengthKey", characters: 16 },
    };
    expect(() => validateApplicationGeneratedSecretProps({ ...base, values })).not.toThrow();
    const generated = materializeApplicationGeneratedSecretValues(values);
    expect(generated.secretKey).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(generated.REGISTRY_PASSWD).toHaveLength(43);
    const entry = generated.REGISTRY_HTPASSWD ?? "";
    expect(entry).toMatch(/^registry_user:\$2[ab]\$10\$/);
    expect(entry.endsWith("\n")).toBe(true);
    const hash = entry.slice("registry_user:".length).trimEnd();
    expect(compareSync(generated.REGISTRY_PASSWD ?? "", hash)).toBe(true);
    expect(compareSync("unrelated-password", hash)).toBe(false);
    expect(getRounds(hash)).toBe(10);
    expect(JSON.stringify(values)).not.toContain(generated.REGISTRY_PASSWD);
  });

  it("rejects derived credential cycles, invalid users and bcrypt truncation", () => {
    expect(() => validateApplicationGeneratedSecretProps({ ...base, values: {
      password: { kind: "fixedLengthKey", characters: 16 },
    } })).toThrow(/cannot use this contract for passwords/);
    expect(() => validateApplicationGeneratedSecretProps({ ...base, values: {
      password: { kind: "template", segments: [{ kind: "value", key: "entry" }] },
      entry: { kind: "htpasswd", username: "registry", passwordKey: "password", rounds: 10 },
    } })).toThrow(/cyclic/);
    expect(() => validateApplicationGeneratedSecretProps({ ...base, values: {
      password: { kind: "random", bytes: 32, encoding: "base64url" },
      entry: { kind: "htpasswd", username: "registry\ninjected", passwordKey: "password", rounds: 10 },
    } })).toThrow(/invalid htpasswd/);
    expect(() => materializeApplicationGeneratedSecretValues({
      password: { kind: "hostEnvironment", name: "TEST_PASSWORD" },
      entry: { kind: "htpasswd", username: "registry", passwordKey: "password", rounds: 10 },
    }, { TEST_PASSWORD: "é".repeat(37) })).toThrow(/72 UTF-8 bytes/);
  });

  it("resolves host credentials only from the operation environment", () => {
    const values = { // typecast: preserve literal discriminants for the public codec.
      apiKey: {
        kind: "hostEnvironment",
        name: "SYNTHETIC_PROVIDER_API_KEY",
      },
    } satisfies ApplicationGeneratedSecretProps['values'];
    expect(() =>
      validateApplicationGeneratedSecretProps({ ...base, values }),
    ).not.toThrow();
    expect(
      materializeApplicationGeneratedSecretValues(values, {
        SYNTHETIC_PROVIDER_API_KEY: "provider-value",
      }),
    ).toEqual({ apiKey: "provider-value" });
    expect(() =>
      materializeApplicationGeneratedSecretValues(values, {}),
    ).toThrow(/SYNTHETIC_PROVIDER_API_KEY/);
    expect(JSON.stringify({ ...base, values })).not.toContain(
      "provider-value",
    );
  });

  it('extracts structured credentials and encodes derived URI components', () => {
    const values: ApplicationGeneratedSecretProps['values'] = {
      username: {
        kind: 'hostEnvironmentJson',
        name: 'CLICKHOUSE_CREDENTIALS',
        property: 'username',
      },
      password: {
        kind: 'hostEnvironment',
        name: 'POSTGRES_PASSWORD',
      },
      uri: {
        kind: 'template',
        segments: [
          { kind: 'literal', value: 'postgresql://user:' },
          { kind: 'value', key: 'password', transform: 'uriComponent' },
          { kind: 'literal', value: '@postgres.example.test/application' },
        ],
      },
    };
    expect(() => validateApplicationGeneratedSecretProps({ ...base, values })).not.toThrow();
    expect(materializeApplicationGeneratedSecretValues(values, {
      CLICKHOUSE_CREDENTIALS: JSON.stringify({ username: 'analytics', password: 'unused' }),
      POSTGRES_PASSWORD: 'p@ss/word',
    })).toEqual({
      username: 'analytics',
      password: 'p@ss/word',
      uri: 'postgresql://user:p%40ss%2Fword@postgres.example.test/application',
    });
    expect(() => materializeApplicationGeneratedSecretValues(values, {
      CLICKHOUSE_CREDENTIALS: JSON.stringify({ username: 42 }),
      POSTGRES_PASSWORD: 'configured',
    })).toThrow(/username/u);
  });

  it("accepts random credentials and explicitly public metadata", () => {
    expect(() =>
      validateApplicationGeneratedSecretProps({
        ...base,
        values: {
          adminEmail: {
            kind: "publicLiteral",
            value: "admin@archimancy.local",
          },
          adminPassword: {
            kind: "random",
            bytes: 32,
            encoding: "base64url",
          },
        },
      }),
    ).not.toThrow();
  });

  it("preserves the generation entropy floor for provider-bounded values", () => {
    // typecast: preserve the literal random-value discriminant while testing the provider contract.
    const values = {
      cookie: {
        kind: "random",
        bytes: 32,
        encoding: "base64url",
        characters: 32,
      },
    } as const;
    expect(() =>
      validateApplicationGeneratedSecretProps({
        ...base,
        values,
      }),
    ).not.toThrow();
    expect(
      materializeApplicationGeneratedSecretValues(values).cookie,
    ).toHaveLength(32);
    expect(() =>
      validateApplicationGeneratedSecretProps({
        ...base,
        values: {
          cookie: {
            kind: "random",
            bytes: 32,
            encoding: "base64url",
            characters: 31,
          },
        },
      }),
    ).toThrow(/unsafe random value contract/);
  });

  it("accepts a private RSA JWK Set generation contract without carrying key material", () => {
    expect(() =>
      validateApplicationGeneratedSecretProps({
        ...base,
        values: {
          jwks: {
            kind: "jwkSet",
            algorithm: "RS256",
            modulusLength: 2048,
            keyId: "oathkeeper-id-token-v1",
          },
        },
      }),
    ).not.toThrow();
  });

  it("derives a connection value from a generated sibling without persisting the resolved secret", () => {
    // typecast: preserve the literal generation discriminants for the public provider contract.
    const values = {
      username: {
        kind: "publicLiteral",
        value: "hatchet",
      },
      password: {
        kind: "random",
        bytes: 32,
        encoding: "base64url",
      },
      DATABASE_URL: {
        kind: "template",
        segments: [
          { kind: "literal", value: "postgresql://hatchet:" },
          { kind: "value", key: "password" },
          {
            kind: "literal",
            value:
              "@hatchet-db-rw.workflow-system.svc.cluster.local:5432/hatchet?sslmode=require",
          },
        ],
      },
    } as const;
    expect(() =>
      validateApplicationGeneratedSecretProps({
        ...base,
        secretType: "kubernetes.io/basic-auth",
        values,
      }),
    ).not.toThrow();
    const generated = materializeApplicationGeneratedSecretValues(values);
    expect(generated.password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generated.DATABASE_URL).toBe(
      `postgresql://hatchet:${generated.password}@hatchet-db-rw.workflow-system.svc.cluster.local:5432/hatchet?sslmode=require`,
    );
  });

  it("rejects missing and cyclic derived Secret values", () => {
    expect(() =>
      validateApplicationGeneratedSecretProps({
        ...base,
        values: {
          first: {
            kind: "template",
            segments: [{ kind: "value", key: "second" }],
          },
          second: {
            kind: "template",
            segments: [{ kind: "value", key: "first" }],
          },
        },
      }),
    ).toThrow(/missing or cyclic/);
  });

  it("rejects unsafe JWK Set generation parameters", () => {
    expect(() =>
      validateApplicationGeneratedSecretProps({
        ...base,
        values: {
          jwks: {
            kind: "jwkSet",
            algorithm: "RS256",
            modulusLength: 2048,
            keyId: "not a Kubernetes-safe identity",
          },
        },
      }),
    ).toThrow(/unsafe JWK Set/);
  });

  it("rejects sensitive literals before they can enter Alchemy state", () => {
    const props: ApplicationGeneratedSecretProps = {
      ...base,
      values: {
        adminPassword: {
          kind: "publicLiteral",
          value: "must-not-enter-state",
        },
      },
    };

    expect(() => validateApplicationGeneratedSecretProps(props)).toThrow(
      /cannot persist sensitive/,
    );
  });

  it("requires installation ownership in addition to the graph-local node id", () => {
    expect(() =>
      validateApplicationGeneratedSecretProps({
        ...base,
        deploymentOwnerId: "",
        values: {
          token: {
            kind: "random",
            bytes: 32,
            encoding: "base64url",
          },
        },
      }),
    ).toThrow(/requires node, owner, context/);
  });

  it("projects long graph identities into stable collision-resistant Kubernetes label values", () => {
    const first =
      "external.generated-secret.archimancy-v06-guestbook-53810.guestbook-start-live-web-gateway-cursor";
    const second = `${first}-other`;
    const projected = applicationGeneratedSecretDeploymentNodeLabel(first);
    expect(projected).toMatch(
      /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/,
    );
    expect(projected.length).toBeLessThanOrEqual(63);
    expect(projected).not.toBe(
      applicationGeneratedSecretDeploymentNodeLabel(second),
    );
    expect(projected).toBe(
      applicationGeneratedSecretDeploymentNodeLabel(first),
    );
  });
});
