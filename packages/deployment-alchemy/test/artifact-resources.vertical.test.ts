import {
  type ApplicationArtifactDeploymentNode,
  digestApplicationDeploymentValue,
} from "@archimancy/deployment-contract";
import { describe, expect, it } from "vitest";
import { artifactProps } from "../src/artifact-resources.js";

const FIFTEEN_MINUTES_MS = 15 * 60_000;

describe("Alchemy application artifact resources", () => {
  it("gives every generated artifact a release-grade bounded build timeout", () => {
    expect(artifactProps(artifactNode(), { type: "orbstack" }).timeout).toBe(
      FIFTEEN_MINUTES_MS,
    );
  });

  it("preserves an explicitly authored artifact build timeout", () => {
    expect(
      artifactProps(
        artifactNode({ buildTimeoutMs: 123_456 }),
        { type: "orbstack" },
      ).timeout,
    ).toBe(123_456);
  });

  it("derives a path-independent content-addressed tag across different staging build directories", () => {
    const sourceDigest = digestApplicationDeploymentValue({ bundle: "v1" });
    const baseImage = `node:22-alpine@sha256:${"1".repeat(64)}`;
    const registry = {
      type: "oci" as const,
      registry: "https://registry.example",
      fixedRepository: "app/workloads",
      credentialBinding: "registry-auth",
    };
    const runOne = artifactProps(
      artifactNode(
        {
          contextPath: "/tmp/staging-run-1/typekro/http",
          dockerfilePath: "/tmp/staging-run-1/typekro/http/worker/Dockerfile",
          sourceDigest,
          baseImage,
        },
        digestApplicationDeploymentValue({ run: 1, sourceDigest }),
      ),
      registry,
    );
    const runTwo = artifactProps(
      artifactNode(
        {
          contextPath: "/tmp/staging-run-2/typekro/http",
          dockerfilePath: "/tmp/staging-run-2/typekro/http/worker/Dockerfile",
          sourceDigest,
          baseImage,
        },
        digestApplicationDeploymentValue({ run: 2, sourceDigest }),
      ),
      registry,
    );
    expect(runOne.tag).toMatch(/^sha-[a-f0-9]{32}$/u);
    expect(runOne.tag).toBe(runTwo.tag);
    expect(runOne.platform).toBe("linux/arm64");

    // Any real content input change (sourceDigest, baseImage, relative Dockerfile, or node id) alters the tag.
    const changedSource = artifactProps(
      artifactNode(
        {
          contextPath: "/tmp/staging-run-2/typekro/http",
          dockerfilePath: "/tmp/staging-run-2/typekro/http/worker/Dockerfile",
          sourceDigest: digestApplicationDeploymentValue({ bundle: "v2" }),
          baseImage,
        },
        digestApplicationDeploymentValue({ run: 2, bundle: "v2" }),
      ),
      registry,
    );
    const changedBase = artifactProps(
      artifactNode(
        {
          contextPath: "/tmp/staging-run-2/typekro/http",
          dockerfilePath: "/tmp/staging-run-2/typekro/http/worker/Dockerfile",
          sourceDigest,
          baseImage: `node:22-alpine@sha256:${"2".repeat(64)}`,
        },
        digestApplicationDeploymentValue({ run: 2, base: 2 }),
      ),
      registry,
    );
    expect(changedSource.tag).not.toBe(runOne.tag);
    expect(changedBase.tag).not.toBe(runOne.tag);
  });

  it("falls back to configurationDigest when baseArtifactId chains a parent build", () => {
    const sourceDigest = digestApplicationDeploymentValue({ bundle: "child" });
    const configDigest = digestApplicationDeploymentValue({ childConfig: "abc" });
    const props = artifactProps(
      artifactNode({ sourceDigest, baseArtifactId: "artifact.base" }, configDigest),
      { type: "oci", registry: "https://registry.example", fixedRepository: "app/workloads" },
    );
    expect(props.tag).toBe(`sha-${configDigest.slice(7, 39)}`);
  });
});

function artifactNode(
  descriptor: Readonly<Record<string, string | number>> = {},
  configurationDigestOverride?: string,
): ApplicationArtifactDeploymentNode {
  const connectionDigest = digestApplicationDeploymentValue({
    provider: "kubernetes",
    cluster: "orbstack",
  });
  const configurationDigest =
    configurationDigestOverride ??
    digestApplicationDeploymentValue({
      artifact: "worker",
    });
  return {
    id: "artifact.worker",
    kind: "artifact",
    contractVersion: 1,
    source: {},
    provider: {
      interface: "ContainerArtifact",
      implementation: "typekro",
      version: "1",
    },
    scope: { connectionDigest },
    capabilities: { strategies: ["direct", "kro"], alchemy: true },
    configurationDigest,
    inputs: {},
    outputs: [],
    lifecycle: {
      ownership: "application",
      deletion: "retain",
      adoption: "createOrAdoptExact",
    },
    spec: {
      artifactType: "containerImage",
      sourceDescriptor: {
        contextPath: "/tmp/archimancy-artifact",
        name: "worker",
        sourceDigest: configurationDigest,
        ...descriptor,
      },
    },
  };
}
