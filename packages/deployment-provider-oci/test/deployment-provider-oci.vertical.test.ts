// typecast-file-boundary: OCI provider fixtures reconstruct partial artifact outputs to test adoption and immutable identity validation.
import { createServer } from "node:http";
import * as Test from "alchemy/Test/Core";
import * as Effect from "effect/Effect";
import type { ContainerBuildOptions } from "typekro/containers";
import { describe, expect, it } from "vitest";
import {
  ApplicationContainerArtifact,
  applicationContainerArtifactProvider,
} from "../src/index.js";

describe("Alchemy container artifact provider", () => {
  it("reconciles immutable outputs once and lets Alchemy no-op identical input", async () => {
    let builds = 0;
    const provider = applicationContainerArtifactProvider({
      build: async (options) => {
        builds += 1;
        expect(options.existingTagPolicy).toBe("adopt");
        return {
          deploymentNodeId: "artifact.web",
          sourceDigest: `sha256:${"a".repeat(64)}`,
          immutableReference: `registry.example/archimancy/${options.imageName}@sha256:${"b".repeat(64)}`,
          taggedReference: `registry.example/archimancy/${options.imageName}:${options.tag}`,
          repository: `registry.example/archimancy/${options.imageName}`,
          tag: options.tag ?? "latest",
          digest: `sha256:${"b".repeat(64)}`,
          pushed: true,
          platforms: ["linux/amd64", "linux/arm64"],
        };
      },
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-provider",
    );
    const program = Effect.gen(function* () {
      return yield* ApplicationContainerArtifact("artifact.web", {
        deploymentNodeId: "artifact.web",
        sourceDigest: `sha256:${"a".repeat(64)}`,
        context: "/workspace/web",
        dockerfile: "Dockerfile",
        imageName: "web",
        tag: "sha-source",
        existingTagPolicy: "adopt",
        registry: {
          type: "oci",
          registry: "https://registry.example",
          repositoryPrefix: "archimancy",
        },
      });
    });

    const first = await Test.run(scratch.deploy(program), {
      providers: provider,
    });
    const second = await Test.run(scratch.deploy(program), {
      providers: provider,
    });
    expect(builds).toBe(1);
    expect(first.immutableReference).toBe(
      `registry.example/archimancy/web@sha256:${"b".repeat(64)}`,
    );
    expect(first.publishedImmutableReference).toBe(first.immutableReference);
    expect(first.publishedTaggedReference).toBe(first.taggedReference);
    expect(second.immutableReference).toBe(first.immutableReference);
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("restores the original immutable output across an A-to-B-to-A rollback", async () => {
    const builds: string[] = [];
    const provider = applicationContainerArtifactProvider({
      build: async (options) => {
        const revision = options.tag === "sha-a" ? "a" : "b";
        builds.push(revision);
        return {
          deploymentNodeId: "artifact.web",
          sourceDigest: `sha256:${revision.repeat(64)}`,
          immutableReference: `registry.example/archimancy/web@sha256:${revision.repeat(64)}`,
          taggedReference: `registry.example/archimancy/web:${options.tag}`,
          repository: "registry.example/archimancy/web",
          tag: options.tag ?? "latest",
          digest: `sha256:${revision.repeat(64)}`,
          pushed: true,
          platforms: ["linux/amd64"],
        };
      },
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-provider-rollback",
    );
    const program = (revision: "a" | "b") => Effect.gen(function* () {
      return yield* ApplicationContainerArtifact("artifact.web", {
        deploymentNodeId: "artifact.web",
        sourceDigest: `sha256:${revision.repeat(64)}`,
        context: "/workspace/web",
        imageName: "web",
        tag: `sha-${revision}`,
        existingTagPolicy: "adopt",
        registry: {
          type: "oci",
          registry: "https://registry.example",
          repositoryPrefix: "archimancy",
        },
      });
    });

    const first = await Test.run(scratch.deploy(program("a")), { providers: provider });
    const upgraded = await Test.run(scratch.deploy(program("b")), { providers: provider });
    const rolledBack = await Test.run(scratch.deploy(program("a")), { providers: provider });

    expect(first.immutableReference).toContain(`sha256:${"a".repeat(64)}`);
    expect(upgraded.immutableReference).toContain(`sha256:${"b".repeat(64)}`);
    expect(rolledBack.immutableReference).toBe(first.immutableReference);
    expect(rolledBack.sourceDigest).toBe(first.sourceDigest);
    expect(builds).toEqual(["a", "b", "a"]);
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("rebuilds an OrbStack artifact when persisted state points at a missing local image", async () => {
    let builds = 0;
    let inspections = 0;
    const provider = applicationContainerArtifactProvider({
      localImageExists: async (reference) => {
        inspections += 1;
        expect(reference).toBe("web@sha256:local");
        return false;
      },
      localImageBuildIdentity: async () => undefined,
      build: async (options) => {
        builds += 1;
        return {
          deploymentNodeId: "artifact.web",
          sourceDigest: `sha256:${"a".repeat(64)}`,
          immutableReference: "web@sha256:local",
          taggedReference: `web:${options.tag}`,
          repository: "web",
          tag: options.tag ?? "latest",
          digest: "sha256:local",
          pushed: false,
          platforms: ["linux/arm64"],
        };
      },
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-local-refresh",
    );
    const program = Effect.gen(function* () {
      return yield* ApplicationContainerArtifact("artifact.web", {
        deploymentNodeId: "artifact.web",
        sourceDigest: `sha256:${"a".repeat(64)}`,
        context: "/workspace/web",
        imageName: "web",
        tag: "sha-source",
        existingTagPolicy: "adopt",
        registry: { type: "orbstack" },
      });
    });

    await Test.run(scratch.deploy(program), { providers: provider });
    await Test.run(scratch.deploy(program), { providers: provider });
    expect(inspections).toBe(1);
    expect(builds).toBe(2);
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("adopts a labeled local A-to-B-to-A artifact by its original immutable image ID", async () => {
    const images = new Map<string, { identity: string; digest: `sha256:${string}` }>();
    const builds: string[] = [];
    const provider = applicationContainerArtifactProvider({
      localImageExists: async (reference) => [...images.values()].some(image => image.digest === reference),
      localImageBuildIdentity: async (reference) => images.get(reference)?.identity,
      localImageDigest: async (reference) => {
        const image = images.get(reference);
        if (!image) throw new Error(`Missing image ${reference}`);
        return image.digest;
      },
      build: async (options) => {
        const revision = options.tag?.endsWith("-a") ? "a" : "b";
        const taggedReference = `web:${options.tag}`;
        const label = options.extraDockerArgs?.[1]?.split("=")[1];
        if (!label) throw new Error("Missing local build identity label");
        builds.push(revision);
        images.set(taggedReference, {
          identity: label,
          digest: `sha256:${revision.repeat(64)}`,
        });
        return {
          deploymentNodeId: "artifact.web",
          sourceDigest: `sha256:${revision.repeat(64)}`,
          immutableReference: taggedReference,
          taggedReference,
          repository: "web",
          tag: options.tag ?? "latest",
          pushed: false,
          platforms: [],
        };
      },
    });
    const scratch = Test.scratchStack({ providers: provider, stage: "test" }, "archimancy-local-artifact-rollback");
    const program = (revision: "a" | "b") => Effect.gen(function* () {
      return yield* ApplicationContainerArtifact("artifact.web", {
        deploymentNodeId: "artifact.web",
        sourceDigest: `sha256:${revision.repeat(64)}`,
        context: "/workspace/web",
        imageName: "web",
        tag: `sha-${revision}`,
        existingTagPolicy: "adopt",
        registry: { type: "orbstack" },
      });
    });
    const first = await Test.run(scratch.deploy(program("a")), { providers: provider });
    await Test.run(scratch.deploy(program("b")), { providers: provider });
    const rolledBack = await Test.run(scratch.deploy(program("a")), { providers: provider });
    expect(builds).toEqual(["a", "b"]);
    expect(rolledBack.immutableReference).toBe(first.immutableReference);
    expect(rolledBack.sourceDigest).toBe(first.sourceDigest);
    await Test.run(scratch.deploy(program("b")), { providers: provider });
    images.set("web:sha-a", { identity: `sha256:${"c".repeat(64)}`, digest: `sha256:${"a".repeat(64)}` });
    await expect(Test.run(scratch.deploy(program("a")), { providers: provider }))
      .rejects.toThrow(/different build identity/);
    expect(builds).toEqual(["a", "b"]);
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("publishes a locally runnable immutable image ID for OrbStack artifacts", async () => {
    const digest = `sha256:${"d".repeat(64)}` as const;
    const provider = applicationContainerArtifactProvider({
      localImageDigest: async (reference) => {
        expect(reference).toBe("web:sha-source");
        return digest;
      },
      build: async () => ({
        deploymentNodeId: "artifact.web",
        sourceDigest: `sha256:${"a".repeat(64)}`,
        immutableReference: "web:sha-source",
        taggedReference: "web:sha-source",
        repository: "web",
        tag: "sha-source",
        pushed: false,
        platforms: ["linux/arm64"],
      }),
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-local-digest",
    );
    const result = await Test.run(scratch.deploy(Effect.gen(function* () {
      return yield* ApplicationContainerArtifact("artifact.web", {
        deploymentNodeId: "artifact.web",
        sourceDigest: `sha256:${"a".repeat(64)}`,
        context: "/workspace/web",
        imageName: "web",
        tag: "sha-source",
        registry: { type: "orbstack" },
      });
    })), { providers: provider });
    expect(result.immutableReference).toBe(digest);
    expect(result.digest).toBe(digest);
    expect(result.taggedReference).toBe("web:sha-source");
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("fails closed when a local image cannot be inspected", async () => {
    let builds = 0;
    const provider = applicationContainerArtifactProvider({
      localImageExists: async () => {
        throw new Error("Docker daemon is unavailable");
      },
      build: async (options) => {
        builds += 1;
        return {
          deploymentNodeId: "artifact.web",
          sourceDigest: `sha256:${"a".repeat(64)}`,
          immutableReference: "web@sha256:local",
          taggedReference: `web:${options.tag}`,
          repository: "web",
          tag: options.tag ?? "latest",
          digest: "sha256:local",
          pushed: false,
          platforms: ["linux/arm64"],
        };
      },
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-local-inspection-error",
    );
    const program = Effect.gen(function* () {
      return yield* ApplicationContainerArtifact("artifact.web", {
        deploymentNodeId: "artifact.web",
        sourceDigest: `sha256:${"a".repeat(64)}`,
        context: "/workspace/web",
        imageName: "web",
        tag: "sha-source",
        registry: { type: "orbstack" },
      });
    });

    await Test.run(scratch.deploy(program), { providers: provider });
    await expect(
      Test.run(scratch.deploy(program), { providers: provider }),
    ).rejects.toThrow(/Docker daemon is unavailable/);
    expect(builds).toBe(1);
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("rejects secret-shaped build arguments before invoking a builder", async () => {
    const provider = applicationContainerArtifactProvider({
      build: async () => {
        throw new Error("builder must not run");
      },
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-secret",
    );
    await expect(
      Test.run(
        scratch.deploy(
          Effect.gen(function* () {
            return yield* ApplicationContainerArtifact("artifact.web", {
              deploymentNodeId: "artifact.web",
              sourceDigest: `sha256:${"a".repeat(64)}`,
              context: "/workspace/web",
              imageName: "web",
              buildArgs: { REGISTRY_PASSWORD: "unsafe" },
              registry: { type: "orbstack" },
            });
          }),
        ),
        { providers: provider },
      ),
    ).rejects.toThrow(/Build secrets require an ephemeral secret mount/);
  });

  it("publishes through the host endpoint but returns node-visible references", async () => {
    const provider = applicationContainerArtifactProvider({
      build: async (options) => ({
        deploymentNodeId: "artifact.web",
        sourceDigest: `sha256:${"a".repeat(64)}`,
        immutableReference: `192.168.64.2:32080/chirp/web@sha256:${"b".repeat(64)}`,
        taggedReference: `192.168.64.2:32080/chirp/web:${options.tag}`,
        repository: "192.168.64.2:32080/chirp/web",
        tag: options.tag ?? "latest",
        digest: `sha256:${"b".repeat(64)}`,
        pushed: true,
        platforms: ["linux/arm64"],
      }),
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-projection",
    );
    const result = await Test.run(
      scratch.deploy(
        Effect.gen(function* () {
          return yield* ApplicationContainerArtifact("artifact.web", {
            deploymentNodeId: "artifact.web",
            sourceDigest: `sha256:${"a".repeat(64)}`,
            context: "/workspace/web",
            imageName: "web",
            tag: "sha-source",
            registry: {
              type: "harbor",
              registry: "http://192.168.64.2:32080",
              project: "chirp",
              deploymentRegistry: "http://127.0.0.1:32080",
              deploymentProject: "chirp-runtime",
            },
          });
        }),
      ),
      { providers: provider },
    );
    expect(result.immutableReference).toBe(
      `127.0.0.1:32080/chirp-runtime/web@sha256:${"b".repeat(64)}`,
    );
    expect(result.publishedImmutableReference).toBe(
      `192.168.64.2:32080/chirp/web@sha256:${"b".repeat(64)}`,
    );
    expect(result.taggedReference).toBe(
      "127.0.0.1:32080/chirp-runtime/web:sha-source",
    );
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("bounds independent artifact builds to the safe default across one provider", async () => {
    let active = 0;
    let peak = 0;
    const provider = applicationContainerArtifactProvider({
      build: async (options) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        return {
          deploymentNodeId: `artifact.${options.imageName}`,
          sourceDigest: `sha256:${"a".repeat(64)}`,
          immutableReference: `registry.example/${options.imageName}@sha256:${"b".repeat(64)}`,
          taggedReference: `registry.example/${options.imageName}:test`,
          repository: `registry.example/${options.imageName}`,
          tag: "test",
          digest: `sha256:${"b".repeat(64)}`,
          pushed: true,
          platforms: ["linux/arm64"],
        };
      },
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-concurrency",
    );
    await Test.run(
      scratch.deploy(
        Effect.gen(function* () {
          return yield* Effect.all(
            Array.from({ length: 6 }, (_, index) =>
              ApplicationContainerArtifact(`artifact.worker-${index}`, {
                deploymentNodeId: `artifact.worker-${index}`,
                sourceDigest: `sha256:${"a".repeat(64)}`,
                context: `/workspace/worker-${index}`,
                imageName: `worker-${index}`,
                registry: { type: "orbstack" },
              }),
            ),
            { concurrency: "unbounded" },
          );
        }),
      ),
      { providers: provider },
    );
    expect(peak).toBe(1);
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("shares the safe default across separately materialized provider layers", async () => {
    let active = 0;
    let peak = 0;
    const build = async (options: ContainerBuildOptions) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return {
        deploymentNodeId: `artifact.${options.imageName}`,
        sourceDigest: `sha256:${"a".repeat(64)}`,
        immutableReference: `registry.example/${options.imageName}@sha256:${"b".repeat(64)}`,
        taggedReference: `registry.example/${options.imageName}:test`,
        repository: `registry.example/${options.imageName}`,
        tag: "test",
        digest: `sha256:${"b".repeat(64)}`,
        pushed: true,
        platforms: ["linux/arm64"],
      };
    };
    const providers = [
      applicationContainerArtifactProvider({ build }),
      applicationContainerArtifactProvider({ build }),
    ];
    const fixtures = providers.map((provider, index) => ({
      provider,
      scratch: Test.scratchStack(
        { providers: provider, stage: "test" },
        `archimancy-artifact-provider-layer-${index}`,
      ),
    }));
    await Promise.all(
      fixtures.map(({ provider, scratch }, stackIndex) =>
        Test.run(
          scratch.deploy(
            Effect.gen(function* () {
              return yield* Effect.all(
                Array.from({ length: 3 }, (_, index) =>
                  ApplicationContainerArtifact(
                    `artifact.layer-${stackIndex}-${index}`,
                    {
                      deploymentNodeId: `artifact.layer-${stackIndex}-${index}`,
                      sourceDigest: `sha256:${"a".repeat(64)}`,
                      context: `/workspace/layer-${stackIndex}-${index}`,
                      imageName: `layer-${stackIndex}-${index}`,
                      registry: { type: "orbstack" },
                    },
                  ),
                ),
                { concurrency: "unbounded" },
              );
            }),
          ),
          { providers: provider },
        ),
      ),
    );
    expect(peak).toBe(1);
    await Promise.all(
      fixtures.map(({ provider, scratch }) =>
        Test.run(scratch.destroy(), { providers: provider }),
      ),
    );
  });

  it("adopts an already-published remote OCI tag before acquiring a build slot", async () => {
    let builds = 0;
    const adoptedDigest = `sha256:${"e".repeat(64)}` as const;
    let buildStarted = false;
    let releaseBuild!: () => void;
    const buildGate = new Promise<void>((resolve) => {
      releaseBuild = resolve;
    });

    const provider = applicationContainerArtifactProvider({
      maxConcurrentBuilds: 1,
      remoteTagDigest: async ({ repository, tag }) => {
        if (repository === "app/workloads" && tag === "sha-unchanged") {
          return adoptedDigest;
        }
        return undefined;
      },
      build: async (options) => {
        builds += 1;
        buildStarted = true;
        await buildGate;
        return {
          deploymentNodeId: "artifact.changed",
          sourceDigest: `sha256:${"b".repeat(64)}`,
          immutableReference: `registry.example/app/workloads@sha256:${"c".repeat(64)}`,
          taggedReference: `registry.example/app/workloads:${options.tag}`,
          repository: "registry.example/app/workloads",
          tag: options.tag ?? "latest",
          digest: `sha256:${"c".repeat(64)}`,
          pushed: true,
          platforms: ["linux/arm64"],
        };
      },
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-remote-adopt",
    );
    const registry = {
      type: "oci" as const,
      registry: "https://registry.example",
      fixedRepository: "app/workloads",
    };

    const deployChanged = Test.run(
      scratch.deploy(
        Effect.gen(function* () {
          return yield* ApplicationContainerArtifact("artifact.changed", {
            deploymentNodeId: "artifact.changed",
            sourceDigest: `sha256:${"b".repeat(64)}`,
            context: "/workspace/changed",
            imageName: "app/workloads",
            tag: "sha-changed",
            platform: "linux/arm64",
            existingTagPolicy: "adopt",
            registry,
          });
        }),
      ),
      { providers: provider },
    );

    // Wait for the changed build to hold the single build slot, then verify the
    // unchanged artifact adopts concurrently without waiting on the build gate.
    while (!buildStarted) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const adoptScratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-remote-adopt-hit",
    );
    const adopted = await Test.run(
      adoptScratch.deploy(
        Effect.gen(function* () {
          return yield* ApplicationContainerArtifact("artifact.unchanged", {
            deploymentNodeId: "artifact.unchanged",
            sourceDigest: `sha256:${"a".repeat(64)}`,
            context: "/workspace/unchanged",
            imageName: "app/workloads",
            tag: "sha-unchanged",
            platform: "linux/arm64",
            existingTagPolicy: "adopt",
            registry,
          });
        }),
      ),
      { providers: provider },
    );
    expect(adopted.pushed).toBe(true);
    expect(adopted.adopted).toBe(true);
    expect(adopted.digest).toBe(adoptedDigest);
    expect(adopted.immutableReference).toBe(
      `registry.example/app/workloads@${adoptedDigest}`,
    );
    expect(adopted.platforms).toEqual(["linux/arm64"]);

    releaseBuild();
    const built = await deployChanged;
    expect(builds).toBe(1);
    expect(built.adopted).toBeUndefined();
    await Test.run(adoptScratch.destroy(), { providers: provider });
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("invokes onArtifactPublished for both adopted and freshly pushed non-OrbStack artifacts", async () => {
    const adoptedDigest = `sha256:${"c".repeat(64)}` as const;
    const builtDigest = `sha256:${"d".repeat(64)}` as const;
    const events: Array<{ readonly nodeId: string; readonly digest: string; readonly adopted: boolean }> = [];
    const provider = applicationContainerArtifactProvider({
      remoteTagDigest: async ({ tag }) => (tag === "sha-hit" ? adoptedDigest : undefined),
      build: async (options) => ({
        deploymentNodeId: options.tag === "sha-hit" ? "hit" : "miss",
        sourceDigest: `sha256:${"1".repeat(64)}`,
        immutableReference: `registry.example/example/app@${builtDigest}`,
        taggedReference: `registry.example/example/app:sha-miss`,
        repository: "registry.example/example/app",
        tag: "sha-miss",
        digest: builtDigest,
        pushed: true,
        platforms: ["linux/arm64"],
      }),
      onArtifactPublished: async (artifact, props) => {
        events.push({
          nodeId: props.deploymentNodeId,
          digest: artifact.digest ?? "",
          adopted: artifact.adopted === true,
        });
      },
    });
    const registry = { type: "oci" as const, registry: "registry.example", credentialBinding: "aws-ecr" };
    const scratch = Test.scratchStack({ providers: provider, stage: "test" }, "archimancy-artifact-published-hook");
    await Test.run(
      scratch.deploy(
        Effect.gen(function* () {
          yield* ApplicationContainerArtifact("artifact.hit", {
            deploymentNodeId: "artifact.hit",
            sourceDigest: `sha256:${"2".repeat(64)}`,
            context: "/workspace/hit",
            imageName: "example/app",
            tag: "sha-hit",
            platform: "linux/arm64",
            existingTagPolicy: "adopt",
            registry,
          });
          yield* ApplicationContainerArtifact("artifact.miss", {
            deploymentNodeId: "artifact.miss",
            sourceDigest: `sha256:${"3".repeat(64)}`,
            context: "/workspace/miss",
            imageName: "example/app",
            tag: "sha-miss",
            platform: "linux/arm64",
            existingTagPolicy: "adopt",
            registry,
          });
        }),
      ),
      { providers: provider },
    );
    expect(events).toEqual([
      { nodeId: "artifact.hit", digest: adoptedDigest, adopted: true },
      { nodeId: "artifact.miss", digest: builtDigest, adopted: false },
    ]);
    await Test.run(scratch.destroy(), { providers: provider });
  });

  it("adopts via built-in OCI v2 HEAD manifest probe with Basic and Bearer auth", async () => {
    const basicDigest = `sha256:${"f".repeat(64)}`;
    const bearerDigest = `sha256:${"9".repeat(64)}`;
    const requests: string[] = [];
    const server = createServer((req, res) => {
      const url = req.url ?? "";
      requests.push(`${req.method} ${url}`);
      if (url === "/v2/app/workloads/manifests/sha-basic") {
        const expected = `Basic ${Buffer.from("AWS:secret-token").toString("base64")}`;
        if (req.headers.authorization !== expected) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { "docker-content-digest": basicDigest }).end();
        return;
      }
      if (url === "/v2/app/workloads/manifests/sha-bearer") {
        if (req.headers.authorization === "Bearer issued-jwt") {
          res.writeHead(200, { "docker-content-digest": bearerDigest }).end();
          return;
        }
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        res
          .writeHead(401, {
            "www-authenticate": `Bearer realm="http://127.0.0.1:${port}/token",service="registry.test",scope="repository:app/workloads:pull"`,
          })
          .end();
        return;
      }
      if (url.startsWith("/token?")) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({ token: "issued-jwt" }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const provider = applicationContainerArtifactProvider({
        resolveCredential: async () => ({ username: "AWS", password: "secret-token" }),
      });
      const scratch = Test.scratchStack(
        { providers: provider, stage: "test" },
        "archimancy-artifact-oci-head",
      );
      const registry = {
        type: "oci" as const,
        registry: `http://127.0.0.1:${port}`,
        fixedRepository: "app/workloads",
        credentialBinding: "registry-auth",
        tls: { plainHttp: true },
      };
      const [basicAdopted, bearerAdopted] = await Test.run(
        scratch.deploy(
          Effect.gen(function* () {
            const first = yield* ApplicationContainerArtifact("artifact.basic", {
              deploymentNodeId: "artifact.basic",
              sourceDigest: `sha256:${"a".repeat(64)}`,
              context: "/workspace/basic",
              imageName: "app/workloads",
              tag: "sha-basic",
              platform: "linux/arm64",
              existingTagPolicy: "adopt",
              registry,
            });
            const second = yield* ApplicationContainerArtifact("artifact.bearer", {
              deploymentNodeId: "artifact.bearer",
              sourceDigest: `sha256:${"b".repeat(64)}`,
              context: "/workspace/bearer",
              imageName: "app/workloads",
              tag: "sha-bearer",
              platform: "linux/arm64",
              existingTagPolicy: "adopt",
              registry,
            });
            return [first, second] as const;
          }),
        ),
        { providers: provider },
      );
      expect(basicAdopted.adopted).toBe(true);
      expect(basicAdopted.digest).toBe(basicDigest);
      expect(bearerAdopted.adopted).toBe(true);
      expect(bearerAdopted.digest).toBe(bearerDigest);
      expect(requests).toContain("HEAD /v2/app/workloads/manifests/sha-basic");
      expect(requests).toContain("HEAD /v2/app/workloads/manifests/sha-bearer");
      await Test.run(scratch.destroy(), { providers: provider });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("bypasses remote adoption and forces replace when forceRebuild is enabled", async () => {
    let probes = 0;
    let builds = 0;
    const seenPolicies: Array<string | undefined> = [];
    const builtDigest = `sha256:${"7".repeat(64)}` as const;
    const provider = applicationContainerArtifactProvider({
      forceRebuild: true,
      remoteTagDigest: async () => {
        probes += 1;
        return `sha256:${"8".repeat(64)}`;
      },
      build: async (options) => {
        builds += 1;
        seenPolicies.push(options.existingTagPolicy);
        return {
          deploymentNodeId: "artifact.forced",
          sourceDigest: `sha256:${"c".repeat(64)}`,
          immutableReference: `registry.example/app/workloads@${builtDigest}`,
          taggedReference: `registry.example/app/workloads:${options.tag}`,
          repository: "registry.example/app/workloads",
          tag: options.tag ?? "latest",
          digest: builtDigest,
          pushed: true,
          platforms: ["linux/arm64"],
        };
      },
    });
    const scratch = Test.scratchStack(
      { providers: provider, stage: "test" },
      "archimancy-artifact-force-rebuild",
    );
    const registry = {
      type: "oci" as const,
      registry: "https://registry.example",
      fixedRepository: "app/workloads",
    };
    const rebuilt = await Test.run(
      scratch.deploy(
        Effect.gen(function* () {
          return yield* ApplicationContainerArtifact("artifact.forced", {
            deploymentNodeId: "artifact.forced",
            sourceDigest: `sha256:${"c".repeat(64)}`,
            context: "/workspace/forced",
            imageName: "app/workloads",
            tag: "sha-unchanged",
            platform: "linux/arm64",
            existingTagPolicy: "adopt",
            registry,
          });
        }),
      ),
      { providers: provider },
    );
    expect(probes).toBe(0);
    expect(builds).toBe(1);
    expect(seenPolicies).toEqual(["replace"]);
    expect(rebuilt.adopted).toBeUndefined();
    expect(rebuilt.digest).toBe(builtDigest);
    await Test.run(scratch.destroy(), { providers: provider });
  });
});
// typecast-file-boundary: OCI provider fixtures reconstruct partial artifact outputs to test adoption and immutable identity validation.
