import * as Credentials from "@distilled.cloud/aws/Credentials";
import * as Region from "@distilled.cloud/aws/Region";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import { describe, expect, it } from "vitest";
import { verifyExternalRoute53HostedZone } from "../src/aws-native-resources.js";

function runWithMockRoute53<A, E>(
  handler: (url: URL, method: string) => Response,
  effect: Effect.Effect<A, E, Credentials.Credentials | Region.Region | HttpClient.HttpClient>,
) {
  const httpClient = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, handler(new URL(request.url), request.method))),
  );
  const layer = Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, httpClient),
    Layer.succeed(Region.Region, Effect.succeed("us-east-1")),
    Layer.succeed(
      Credentials.Credentials,
      Effect.succeed({
        accessKeyId: Redacted.make("AKIAIOSFODNN7EXAMPLE"),
        secretAccessKey: Redacted.make("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"),
        sessionToken: undefined,
        region: "us-east-1",
      }),
    ),
  );
  return Effect.runPromise(effect.pipe(Effect.provide(layer)));
}

function hostedZoneXml(id: string, name: string): Response {
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<GetHostedZoneResponse xmlns="https://route53.amazonaws.com/doc/2013-04-01/">',
    "<HostedZone>",
    `<Id>/hostedzone/${id}</Id>`,
    `<Name>${name}</Name>`,
    "<CallerReference>ref-1</CallerReference>",
    "</HostedZone>",
    "</GetHostedZoneResponse>",
  ].join("");
  return new Response(xml, {
    status: 200,
    headers: { "content-type": "text/xml" },
  });
}

describe("Route 53 external hosted-zone-reference verification", () => {
  it("succeeds when the real Route 53 hosted zone name matches the declared domain (case- and trailing-dot-insensitive)", async () => {
    const requestedPaths: string[] = [];
    const output = await runWithMockRoute53(
      (url, method) => {
        requestedPaths.push(`${method} ${url.pathname}`);
        return hostedZoneXml("Z0123456789SUB", "EDGE.EXAMPLE.COM.");
      },
      verifyExternalRoute53HostedZone("Z0123456789SUB", "edge.example.com"),
    );
    expect(requestedPaths).toEqual(["GET /2013-04-01/hostedzone/Z0123456789SUB"]);
    expect(output).toEqual({
      zoneName: "edge.example.com",
      hostedZoneId: "Z0123456789SUB",
      hostedZoneArn: "arn:aws:route53:::hostedzone/Z0123456789SUB",
    });
  });

  it("fails closed when a subdomain declares an apex hosted zone ID", async () => {
    await expect(
      runWithMockRoute53(
        () => hostedZoneXml("Z0123456789APEX", "example.com."),
        verifyExternalRoute53HostedZone("Z0123456789APEX", "edge.example.com"),
      ),
    ).rejects.toThrow(
      'Route 53 hosted zone Z0123456789APEX has DNS name "example.com", which does not match declared domain "edge.example.com".',
    );
  });

  it("fails closed when GetHostedZone returns 404 NoSuchHostedZone", async () => {
    const notFound = new Response(
      '<?xml version="1.0"?><ErrorResponse xmlns="https://route53.amazonaws.com/doc/2013-04-01/"><Error><Type>Sender</Type><Code>NoSuchHostedZone</Code><Message>No hosted zone found with ID: Z0000MISSING</Message></Error></ErrorResponse>',
      { status: 404, headers: { "content-type": "text/xml" } },
    );
    await expect(
      runWithMockRoute53(
        () => notFound,
        verifyExternalRoute53HostedZone("Z0000MISSING", "edge.example.com"),
      ),
    ).rejects.toThrow(/Failed to read Route 53 hosted zone Z0000MISSING/u);
  });
});
