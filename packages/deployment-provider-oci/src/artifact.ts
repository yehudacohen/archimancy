// typecast-file-boundary: OCI and Alchemy artifact outputs are validated for immutable identity before conversion to deployment-provider records.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { mapApplicationContainerArtifactBuildResult, type ApplicationContainerArtifactBuildCleanupObservation } from "./container-build-cleanup.js";
export type { ApplicationContainerArtifactBuildCleanupObservation } from "./container-build-cleanup.js";
import * as Provider from "alchemy/Provider";
import {
  type Resource as AlchemyResource,
  Resource as defineAlchemyResource,
} from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import {
  buildContainer,
  type ContainerBuildOptions,
  harbor,
  type OciRegistryCredential,
  ociRegistry,
} from "typekro/containers";

interface ApplicationContainerArtifactRegistryTransport {
  readonly registry: string;
  readonly deploymentRegistry?: string;
  readonly dockerConfigPath?: string;
  readonly credentialBinding?: string;
  readonly tls?: {
    readonly caCertificate?: string;
    readonly caFile?: string;
    readonly insecure?: boolean;
    readonly plainHttp?: boolean;
  };
}

export type ApplicationContainerArtifactRegistry =
  | { readonly type: "orbstack" }
  | (ApplicationContainerArtifactRegistryTransport & {
      readonly type: "oci";
      readonly repositoryPrefix?: string;
      readonly deploymentRepositoryPrefix?: string;
      /** All artifacts use this retained repository, with a distinct content tag per artifact. */
      readonly fixedRepository?: string;
    })
  | (ApplicationContainerArtifactRegistryTransport & {
      readonly type: "harbor";
      readonly project: string;
      readonly deploymentProject?: string;
    });

export interface ApplicationContainerArtifactProps {
  readonly deploymentNodeId: string;
  readonly sourceDigest: string;
  readonly context: string;
  readonly dockerfile?: string;
  readonly imageName: string;
  readonly tag?: string;
  readonly existingTagPolicy?: "replace" | "adopt";
  /** Bypass local and remote content-addressed image adoption and rebuild/push. */
  readonly forceRebuild?: boolean;
  readonly platform?: string;
  readonly platforms?: readonly string[];
  readonly buildArgs?: Readonly<Record<string, string>>;
  readonly target?: string;
  readonly timeout?: number;
  readonly registry: ApplicationContainerArtifactRegistry;
  readonly prerequisites?: readonly unknown[];
}

export interface ApplicationContainerArtifactAttributes {
  readonly deploymentNodeId: string;
  readonly sourceDigest: string;
  readonly immutableReference: string;
  readonly taggedReference: string;
  readonly publishedImmutableReference: string;
  readonly publishedTaggedReference: string;
  /** Optional bounded observation; never physical deletion or lifecycle authority. */
  readonly buildCleanup?: ApplicationContainerArtifactBuildCleanupObservation;
  readonly repository: string;
  readonly tag: string;
  readonly digest?: string;
  readonly pushed: boolean;
  /** True when an identical content-addressed tag was adopted from the registry without rebuilding. */
  readonly adopted?: boolean;
  readonly platforms: readonly string[];
}

type PublicationReferences = Pick<
  ApplicationContainerArtifactAttributes,
  "publishedImmutableReference" | "publishedTaggedReference"
>;
type ApplicationContainerArtifactBuildResult = Omit<
  ApplicationContainerArtifactAttributes,
  keyof PublicationReferences
> &
  Partial<PublicationReferences>;

type ApplicationContainerArtifactResource = AlchemyResource<
  "Archimancy.ContainerArtifact",
  ApplicationContainerArtifactProps,
  ApplicationContainerArtifactAttributes
>;

export const ApplicationContainerArtifact =
  defineAlchemyResource<ApplicationContainerArtifactResource>(
    "Archimancy.ContainerArtifact",
    { defaultRemovalPolicy: "retain" },
  );

export interface ApplicationContainerArtifactProviderOptions {
  /** Provider-wide build ceiling. The safe default is one. */
  readonly maxConcurrentBuilds?: number;
  /** Bypass local and remote content-addressed image adoption for every artifact. */
  readonly forceRebuild?: boolean;
  readonly resolveCredential?: (
    binding: string,
    signal?: AbortSignal,
  ) => Promise<OciRegistryCredential>;
  readonly build?: (
    options: ContainerBuildOptions,
  ) => Promise<ApplicationContainerArtifactBuildResult>;
  readonly localImageExists?: (
    reference: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  readonly localImageDigest?: (
    reference: string,
    signal: AbortSignal,
  ) => Promise<`sha256:${string}`>;
  /** Test seam for the non-secret build identity stamped on local images. */
  readonly localImageBuildIdentity?: (
    reference: string,
    signal: AbortSignal,
  ) => Promise<string | null | undefined>;
  /** Optional seam for fast pre-build remote OCI manifest adoption. */
  readonly remoteTagDigest?: (
    target: {
      readonly registry: Exclude<ApplicationContainerArtifactRegistry, { readonly type: "orbstack" }>;
      readonly repository: string;
      readonly tag: string;
    },
    signal: AbortSignal,
  ) => Promise<`sha256:${string}` | undefined>;
  /**
   * Optional callback invoked whenever a non-OrbStack artifact is resolved —
   * for BOTH remote content-addressed adoption (`adopted: true`) and fresh
   * builds/pushes (`adopted: false`). Used by AWS ECR deploy paths to keep
   * moving `live-<env>-<workload>` lifecycle-protection tags current.
   */
  readonly onArtifactPublished?: (
    artifact: ApplicationContainerArtifactAttributes,
    props: ApplicationContainerArtifactProps,
    signal: AbortSignal,
  ) => Promise<void>;
}

export function applicationContainerArtifactProvider(
  options: ApplicationContainerArtifactProviderOptions = {},
): Layer.Layer<
  Provider.Provider<ApplicationContainerArtifactResource>,
  never,
  never
> {
  const scheduleBuild =
    options.maxConcurrentBuilds === undefined
      ? defaultBuildScheduler
      : createBuildScheduler(options.maxConcurrentBuilds);
  const localImageExists = options.localImageExists ?? inspectLocalDockerImage;
  const localImageDigest = options.localImageDigest ?? inspectLocalDockerImageDigest;
  const localImageBuildIdentity = options.localImageBuildIdentity ?? inspectLocalDockerBuildIdentity;
  const notifyPublished = async (
    artifact: ApplicationContainerArtifactAttributes,
    props: ApplicationContainerArtifactProps,
    signal: AbortSignal,
  ): Promise<ApplicationContainerArtifactAttributes> => {
    if (props.registry.type !== "orbstack" && options.onArtifactPublished) {
      await options.onArtifactPublished(artifact, props, signal);
    }
    return artifact;
  };
  return Provider.succeed(ApplicationContainerArtifact, {
    version: 3,
    read: ({ output }) =>
      Effect.succeed(output ? completePublicationReferences(output) : output),
    list: () => Effect.succeed([]),
    diff: ({ olds, news, output }) => {
      if (options.forceRebuild === true || (typeof news === "object" && news !== null && Reflect.get(news, "forceRebuild") === true)) {
        return Effect.succeed({ action: "update" });
      }
      if (!output || olds.registry.type !== "orbstack") {
        return Effect.succeed(undefined);
      }
      return Effect.tryPromise({
        try: async (signal): Promise<{ action: "update" } | undefined> =>
          (await localImageExists(output.publishedImmutableReference, signal))
            ? undefined
            : { action: "update" },
        catch: (cause) =>
          cause instanceof Error ? cause : new Error(String(cause)),
      });
    },
    reconcile: ({ news }) =>
      Effect.tryPromise({
        try: async (signal) => {
          assertArtifactProps(news);
          const forceRebuild = options.forceRebuild === true || news.forceRebuild === true;
          const effectiveNews = forceRebuild
            ? { ...news, existingTagPolicy: "replace" as const }
            : news;
          // Check remote OCI manifest adoption before acquiring a Docker build slot
          // so unchanged content-addressed artifacts resolve concurrently in milliseconds.
          if (!forceRebuild && news.registry.type !== "orbstack" && news.existingTagPolicy === "adopt" && news.tag) {
            const repositoryPath = remoteRepositoryPath(news.registry, news.imageName);
            const adoptedDigest = options.remoteTagDigest
              ? await options.remoteTagDigest({ registry: news.registry, repository: repositoryPath, tag: news.tag }, signal)
              : options.build
                ? undefined
                : await inspectRemoteOciTagDigest(news.registry, repositoryPath, news.tag, options, signal);
            if (adoptedDigest) {
              const host = registryHost(news.registry.registry);
              const repository = `${host}/${repositoryPath}`;
              const projected = projectBuildResult(news, {
                deploymentNodeId: news.deploymentNodeId,
                sourceDigest: news.sourceDigest,
                immutableReference: `${repository}@${adoptedDigest}`,
                taggedReference: `${repository}:${news.tag}`,
                repository,
                tag: news.tag,
                digest: adoptedDigest,
                pushed: true,
                adopted: true,
                platforms: news.platforms ?? (news.platform ? [news.platform] : []),
              });
              return notifyPublished(projected, news, signal);
            }
          }
          return scheduleBuild(signal, async () => {
            if (!forceRebuild && news.registry.type === "orbstack" && news.existingTagPolicy === "adopt" && news.tag) {
              const taggedReference = `${news.imageName}:${news.tag}`;
              const expectedIdentity = localBuildIdentity(news);
              const actualIdentity = await localImageBuildIdentity(taggedReference, signal);
              if (actualIdentity === expectedIdentity) {
                const digest = await localImageDigest(taggedReference, signal);
                return projectBuildResult(news, {
                  deploymentNodeId: news.deploymentNodeId,
                  sourceDigest: news.sourceDigest,
                  immutableReference: digest,
                  taggedReference,
                  repository: news.imageName,
                  tag: news.tag,
                  digest,
                  pushed: false,
                  platforms: news.platforms ?? (news.platform ? [news.platform] : []),
                });
              }
              if (actualIdentity !== undefined && actualIdentity !== null) {
                throw new Error(`Local artifact tag ${taggedReference} belongs to a different build identity.`);
              }
            }
            if (options.build) {
              const built = await options.build(buildOptions(effectiveNews, options, signal));
              const projected = projectBuildResult(effectiveNews, await ensureLocalImmutableReference(effectiveNews, built, localImageDigest, signal));
              return notifyPublished(projected, effectiveNews, signal);
            }
            const built = await buildContainer(
              buildOptions(effectiveNews, options, signal),
            );
            const projected = projectBuildResult(effectiveNews, await ensureLocalImmutableReference(effectiveNews, mapApplicationContainerArtifactBuildResult(effectiveNews, built), localImageDigest, signal));
            return notifyPublished(projected, effectiveNews, signal);
          });
        },
        catch: (cause) =>
          cause instanceof Error ? cause : new Error(String(cause)),
      }),
    delete: () => Effect.void,
  });
}

function createBuildScheduler(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 64) {
    throw new Error(
      `Container artifact maxConcurrentBuilds must be an integer from 1 through 64; received ${limit}.`,
    );
  }
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = () => {
    active -= 1;
    waiting.shift()?.();
  };
  const acquire = async (signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted();
    if (active < limit) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const ready = () => {
        signal.removeEventListener("abort", aborted);
        active += 1;
        resolve();
      };
      const aborted = () => {
        const index = waiting.indexOf(ready);
        if (index >= 0) waiting.splice(index, 1);
        reject(signal.reason ?? new Error("Container build was aborted."));
      };
      waiting.push(ready);
      signal.addEventListener("abort", aborted, { once: true });
    });
  };
  return async <T>(
    signal: AbortSignal,
    operation: () => Promise<T>,
  ): Promise<T> => {
    await acquire(signal);
    try {
      signal.throwIfAborted();
      return await operation();
    } finally {
      release();
    }
  };
}

const defaultBuildScheduler = createBuildScheduler(1);
const execFileAsync = promisify(execFile);
const OCI_MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");
const REMOTE_TAG_PROBE_TIMEOUT_MS = 10_000;

function remoteRepositoryPath(
  registry: Exclude<ApplicationContainerArtifactRegistry, { readonly type: "orbstack" }>,
  imageName: string,
): string {
  const normalizedName = imageName.replace(/^\/+|\/+$/gu, "");
  if (registry.type === "harbor") {
    const project = registry.project.replace(/^\/+|\/+$/gu, "");
    return normalizedName.startsWith(`${project}/`) ? normalizedName : `${project}/${normalizedName}`;
  }
  if (registry.fixedRepository) {
    return registry.fixedRepository.replace(/^\/+|\/+$/gu, "");
  }
  if (registry.repositoryPrefix) {
    const prefix = registry.repositoryPrefix.replace(/^\/+|\/+$/gu, "");
    return normalizedName.startsWith(`${prefix}/`) ? normalizedName : `${prefix}/${normalizedName}`;
  }
  return normalizedName;
}

function parseBearerChallenge(header: string): { readonly realm: string; readonly service?: string; readonly scope?: string } | undefined {
  if (!/^Bearer\s+/iu.test(header)) return undefined;
  const params: Record<string, string> = {};
  for (const match of header.slice(7).matchAll(/([a-zA-Z0-9_-]+)="([^"]*)"/gu)) {
    const key = match[1]?.toLowerCase();
    const value = match[2];
    if (key && value !== undefined) params[key] = value;
  }
  if (!params.realm) return undefined;
  return {
    realm: params.realm,
    ...(params.service ? { service: params.service } : {}),
    ...(params.scope ? { scope: params.scope } : {}),
  };
}

function remoteRegistryOrigin(
  registry: Exclude<ApplicationContainerArtifactRegistry, { readonly type: "orbstack" }>,
): string {
  const raw = registry.registry.trim().replace(/\/+$/gu, "");
  if (raw.includes("://")) return raw;
  return `${registry.tls?.plainHttp ? "http" : "https"}://${raw}`;
}

/**
 * Exported OCI Distribution Spec v2 manifest HEAD probe for callers outside
 * the Alchemy provider (such as native AWS ECR image builders). Returns an
 * exact `sha256:...` digest when the tag already exists remotely, otherwise
 * `undefined`.
 */
export function probeRemoteOciTagDigest(input: {
  readonly registry: Exclude<ApplicationContainerArtifactRegistry, { readonly type: "orbstack" }>;
  readonly repository: string;
  readonly tag: string;
  readonly resolveCredential?: ApplicationContainerArtifactProviderOptions["resolveCredential"];
  readonly signal: AbortSignal;
}): Promise<`sha256:${string}` | undefined> {
  return inspectRemoteOciTagDigest(
    input.registry,
    input.repository,
    input.tag,
    input.resolveCredential ? { resolveCredential: input.resolveCredential } : {},
    input.signal,
  );
}

/**
 * Lightweight OCI Distribution Spec v2 manifest HEAD probe for fast pre-build
 * adoption. Returns an exact `sha256:...` digest when the content-addressed tag
 * already exists remotely, `undefined` when absent or when custom TLS/auth
 * requires falling back to `buildContainer(...)`.
 */
async function inspectRemoteOciTagDigest(
  registry: Exclude<ApplicationContainerArtifactRegistry, { readonly type: "orbstack" }>,
  repositoryPath: string,
  tag: string,
  options: ApplicationContainerArtifactProviderOptions,
  signal: AbortSignal,
): Promise<`sha256:${string}` | undefined> {
  // Custom CA/insecure/dockerConfigPath setups delegate to buildContainer's full session.
  if (registry.tls?.caCertificate || registry.tls?.caFile || registry.tls?.insecure || registry.dockerConfigPath) {
    return undefined;
  }
  signal.throwIfAborted();
  const origin = remoteRegistryOrigin(registry);
  const manifestUrl = `${origin}/v2/${repositoryPath}/manifests/${encodeURIComponent(tag)}`;
  let basicAuthorization: string | undefined;
  if (registry.credentialBinding) {
    if (!options.resolveCredential) return undefined;
    const credential = await options.resolveCredential(registry.credentialBinding, signal);
    const username = credential.username ?? "";
    const password = credential.password ?? "";
    if (username || password) {
      basicAuthorization = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
    }
  }
  const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(REMOTE_TAG_PROBE_TIMEOUT_MS)]);
  const headManifest = async (authorization?: string): Promise<Response> =>
    fetch(manifestUrl, {
      method: "HEAD",
      headers: {
        accept: OCI_MANIFEST_ACCEPT,
        ...(authorization ? { authorization } : {}),
      },
      redirect: "follow",
      signal: probeSignal,
    });
  try {
    let response = await headManifest(basicAuthorization);
    if (response.status === 401) {
      const challenge = parseBearerChallenge(response.headers.get("www-authenticate") ?? "");
      if (challenge) {
        const tokenUrl = new URL(challenge.realm);
        if (challenge.service) tokenUrl.searchParams.set("service", challenge.service);
        if (challenge.scope) tokenUrl.searchParams.set("scope", challenge.scope);
        const tokenResponse = await fetch(tokenUrl, {
          method: "GET",
          headers: basicAuthorization ? { authorization: basicAuthorization } : {},
          signal: probeSignal,
        });
        if (tokenResponse.ok) {
          const payload = (await tokenResponse.json()) as { readonly token?: unknown; readonly access_token?: unknown };
          const token = typeof payload.token === "string" ? payload.token : typeof payload.access_token === "string" ? payload.access_token : undefined;
          if (token) {
            response = await headManifest(`Bearer ${token}`);
          }
        }
      }
    }
    if (response.status === 404) return undefined;
    if (!response.ok) return undefined;
    const digest = response.headers.get("docker-content-digest")?.trim();
    if (digest && /^sha256:[a-f0-9]{64}$/u.test(digest)) {
      return digest as `sha256:${string}`;
    }
    return undefined;
  } catch (cause) {
    if (signal.aborted) throw cause;
    // Any transient or non-standard registry response falls back cleanly to buildContainer.
    return undefined;
  }
}

async function inspectLocalDockerImage(
  reference: string,
  signal: AbortSignal,
): Promise<boolean> {
  signal.throwIfAborted();
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["image", "inspect", "--format={{.Id}}", reference],
      { signal, encoding: "utf8" },
    );
    if (!stdout.trim()) {
      throw new Error(
        `Docker reported success while inspecting local image ${reference}, but returned no image identity.`,
      );
    }
    return true;
  } catch (cause) {
    signal.throwIfAborted();
    const stderr =
      cause && typeof cause === "object" && "stderr" in cause
        ? String(cause.stderr)
        : "";
    if (/^\s*Error response from daemon:\s+No such image:/im.test(stderr)) {
      return false;
    }
    throw new Error(
      `Could not verify local container image ${reference}: ${stderr.trim() || (cause instanceof Error ? cause.message : String(cause))}`,
    );
  }
}

async function inspectLocalDockerImageDigest(
  reference: string,
  signal: AbortSignal,
): Promise<`sha256:${string}`> {
  signal.throwIfAborted();
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["image", "inspect", "--format={{.Id}}", reference],
      { signal, encoding: "utf8" },
    );
    const digest = stdout.trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(digest)) {
      throw new Error(`Docker returned invalid image identity ${JSON.stringify(digest)}.`);
    }
    return digest as `sha256:${string}`;
  } catch (cause) {
    signal.throwIfAborted();
    const stderr = cause && typeof cause === "object" && "stderr" in cause
      ? String(cause.stderr).trim()
      : "";
    throw new Error(
      `Could not resolve immutable local image identity for ${reference}: ${stderr || (cause instanceof Error ? cause.message : String(cause))}`,
    );
  }
}

async function inspectLocalDockerBuildIdentity(
  reference: string,
  signal: AbortSignal,
): Promise<string | null | undefined> {
  signal.throwIfAborted();
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["image", "inspect", "--format={{json .Config.Labels}}", reference],
      { signal, encoding: "utf8" },
    );
    const labels: unknown = JSON.parse(stdout.trim());
    if (!labels || typeof labels !== "object" || Array.isArray(labels)) return null;
    const identity = Reflect.get(labels, "archimancy.io/build-input-digest");
    return typeof identity === "string" ? identity : null;
  } catch (cause) {
    signal.throwIfAborted();
    const stderr = cause && typeof cause === "object" && "stderr" in cause
      ? String(cause.stderr) : "";
    if (/^\s*Error response from daemon:\s+No such image:/im.test(stderr)) return undefined;
    throw new Error(`Could not inspect local artifact provenance for ${reference}: ${stderr.trim() || (cause instanceof Error ? cause.message : String(cause))}`);
  }
}

function localBuildIdentity(props: ApplicationContainerArtifactProps): `sha256:${string}` {
  const buildInputs = {
    sourceDigest: props.sourceDigest,
    imageName: props.imageName,
    tag: props.tag ?? null,
    dockerfile: props.dockerfile ?? "Dockerfile",
    buildArgs: Object.fromEntries(Object.entries(props.buildArgs ?? {}).sort(([left], [right]) => left.localeCompare(right))),
    target: props.target ?? null,
    platform: props.platform ?? null,
    platforms: props.platforms ?? null,
  };
  return `sha256:${createHash("sha256").update(JSON.stringify(buildInputs)).digest("hex")}`;
}

async function ensureLocalImmutableReference(
  props: ApplicationContainerArtifactProps,
  built: ApplicationContainerArtifactBuildResult,
  localImageDigest: (reference: string, signal: AbortSignal) => Promise<`sha256:${string}`>,
  signal: AbortSignal,
): Promise<ApplicationContainerArtifactBuildResult> {
  if (props.registry.type !== "orbstack" || built.immutableReference !== built.taggedReference || built.digest !== undefined) {
    return built;
  }
  const digest = await localImageDigest(built.taggedReference, signal);
  return { ...built, immutableReference: digest, digest };
}

function projectBuildResult(
  props: ApplicationContainerArtifactProps,
  built: ApplicationContainerArtifactBuildResult,
): ApplicationContainerArtifactAttributes {
  const complete = completePublicationReferences(built);
  const deploymentRegistry =
    props.registry.type === "orbstack"
      ? undefined
      : props.registry.deploymentRegistry;
  const publishedPrefix =
    props.registry.type === "oci"
      ? props.registry.repositoryPrefix
      : props.registry.type === "harbor"
        ? props.registry.project
        : undefined;
  const deploymentPrefix =
    props.registry.type === "oci"
      ? props.registry.deploymentRepositoryPrefix
      : props.registry.type === "harbor"
        ? props.registry.deploymentProject
        : undefined;
  if (!deploymentRegistry && !deploymentPrefix) return complete;
  const immutableReference = projectImageReference(
    complete.immutableReference,
    deploymentRegistry,
    publishedPrefix,
    deploymentPrefix,
  );
  const taggedReference = projectImageReference(
    complete.taggedReference,
    deploymentRegistry,
    publishedPrefix,
    deploymentPrefix,
  );
  if (
    immutableReference === complete.immutableReference &&
    taggedReference === complete.taggedReference
  ) {
    return complete;
  }
  return {
    ...complete,
    immutableReference,
    taggedReference,
  };
}

function completePublicationReferences(
  built: ApplicationContainerArtifactBuildResult,
): ApplicationContainerArtifactAttributes {
  return {
    ...built,
    publishedImmutableReference:
      built.publishedImmutableReference ?? built.immutableReference,
    publishedTaggedReference:
      built.publishedTaggedReference ?? built.taggedReference,
  };
}

function projectImageReference(
  reference: string,
  deploymentRegistry: string | undefined,
  publishedPrefix: string | undefined,
  deploymentPrefix: string | undefined,
): string {
  const separator = reference.indexOf("/");
  if (separator < 1) {
    throw new Error(
      `Published container reference ${reference} has no registry host.`,
    );
  }
  const publishedHost = reference.slice(0, separator);
  let repositoryAndVersion = reference.slice(separator + 1);
  if (deploymentPrefix && deploymentPrefix !== publishedPrefix) {
    if (!publishedPrefix) {
      throw new Error(
        `Cannot project container repository to ${deploymentPrefix} without a published repository prefix.`,
      );
    }
    const prefix = `${publishedPrefix}/`;
    if (!repositoryAndVersion.startsWith(prefix)) {
      throw new Error(
        `Published container reference ${reference} is not beneath repository prefix ${publishedPrefix}.`,
      );
    }
    repositoryAndVersion = `${deploymentPrefix}/${repositoryAndVersion.slice(prefix.length)}`;
  }
  const deploymentHost = deploymentRegistry
    ? registryHost(deploymentRegistry)
    : publishedHost;
  return `${deploymentHost}/${repositoryAndVersion}`;
}

function registryHost(registry: string): string {
  const normalized = registry.includes("://")
    ? registry
    : `https://${registry}`;
  const url = new URL(normalized);
  if (!url.host || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error(
      `Deployment registry ${registry} must contain only a registry origin.`,
    );
  }
  return url.host;
}

function buildOptions(
  props: ApplicationContainerArtifactProps,
  options: ApplicationContainerArtifactProviderOptions,
  signal: AbortSignal,
): ContainerBuildOptions {
  return {
    context: props.context,
    imageName: props.imageName,
    registry: registryConfig(props.registry, options),
    signal,
    ...(props.dockerfile ? { dockerfile: props.dockerfile } : {}),
    ...(props.tag ? { tag: props.tag } : {}),
    ...(props.existingTagPolicy
      ? { existingTagPolicy: props.existingTagPolicy }
      : {}),
    ...(props.platform ? { platform: props.platform } : {}),
    ...(props.platforms ? { platforms: props.platforms } : {}),
    ...(props.buildArgs ? { buildArgs: { ...props.buildArgs } } : {}),
    ...(props.target ? { target: props.target } : {}),
    ...(props.timeout ? { timeout: props.timeout } : {}),
    ...(props.registry.type === "orbstack"
      ? { extraDockerArgs: ["--label", `archimancy.io/build-input-digest=${localBuildIdentity(props)}`] }
      : {}),
  };
}

function registryConfig(
  registry: ApplicationContainerArtifactRegistry,
  options: ApplicationContainerArtifactProviderOptions,
): ContainerBuildOptions["registry"] {
  if (registry.type === "orbstack") return { type: "orbstack" };
  const credentialProvider = registry.credentialBinding
    ? async (signal?: AbortSignal) => {
        if (!options.resolveCredential) {
          throw new Error(
            `Container registry credential binding ${registry.credentialBinding} has no runtime resolver.`,
          );
        }
        return options.resolveCredential(
          registry.credentialBinding ?? "",
          signal,
        );
      }
    : undefined;
  const transport = {
    registry: registry.registry,
    ...(registry.dockerConfigPath
      ? { dockerConfigPath: registry.dockerConfigPath }
      : {}),
    ...(credentialProvider ? { credentialProvider } : {}),
    ...(registry.tls ? { tls: registry.tls } : {}),
  };
  return registry.type === "harbor"
    ? harbor({ ...transport, project: registry.project })
    : ociRegistry({
        ...transport,
        ...(registry.repositoryPrefix
          ? { repositoryPrefix: registry.repositoryPrefix }
          : {}),
      });
}

function assertArtifactProps(props: ApplicationContainerArtifactProps): void {
  if (
    !props.deploymentNodeId.trim() ||
    !/^sha256:[a-f0-9]{64}$/.test(props.sourceDigest) ||
    !props.context.trim() ||
    !props.imageName.trim()
  ) {
    throw new Error(
      `Container artifact ${props.deploymentNodeId || "<unnamed>"} has an invalid identity, digest, context, or image name.`,
    );
  }
  for (const [name, value] of Object.entries(props.buildArgs ?? {})) {
    if (typeof value !== "string") {
      throw new Error(
        `Container artifact ${props.deploymentNodeId} build argument ${name} did not resolve to a string.`,
      );
    }
    if (/token|password|secret|credential|private.?key/i.test(name)) {
      throw new Error(
        `Container artifact ${props.deploymentNodeId} build argument ${name} looks sensitive. Build secrets require an ephemeral secret mount, not persisted buildArgs.`,
      );
    }
  }
}
/**
 * Format an active-deployment ECR lifecycle-protection tag (`live-<env>-<workload>`).
 * Normalized to valid OCI/ECR tag characters and capped at 128 chars while
 * always preserving the `live-` prefix.
 */
export function formatActiveDeploymentImageTag(
  environment: string,
  workload: string,
): string {
  const sanitize = (value: string, label: string): string => {
    const cleaned = value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/gu, "-")
      .replace(/^-+|-+$/gu, "");
    if (!cleaned) {
      throw new Error(`Active deployment image tag requires a non-empty ${label}.`);
    }
    return cleaned;
  };
  const env = sanitize(environment, "environment");
  const name = sanitize(workload, "workload");
  const full = `live-${env}-${name}`;
  return full.length <= 128 ? full : full.slice(0, 128).replace(/-+$/gu, "");
}

// typecast-file-boundary: OCI and Alchemy artifact outputs are validated for immutable identity before conversion to deployment-provider records.
