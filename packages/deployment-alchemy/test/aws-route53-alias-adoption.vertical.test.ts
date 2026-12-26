// typecast-file-boundary: drives Alchemy's real AWS.Route53.RecordProvider with an in-memory Route 53 HTTP XML server.
import * as Credentials from '@distilled.cloud/aws/Credentials';
import * as Region from '@distilled.cloud/aws/Region';
import * as AWS from 'alchemy/AWS';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import * as HttpClient from 'effect/unstable/http/HttpClient';
import * as HttpClientResponse from 'effect/unstable/http/HttpClientResponse';
import { describe, expect, it } from 'vitest';

interface StoredAliasRecord {
  readonly Name: string;
  readonly Type: string;
  readonly HostedZoneId: string;
  readonly DNSName: string;
  readonly EvaluateTargetHealth: boolean;
}

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function tagValue(xml: string, tag: string): string | undefined {
  return new RegExp(`<${tag}>([^<]*)</${tag}>`, 'u').exec(xml)?.[1];
}

describe('AWS Route 53 ALB alias adoption over existing dualstack records', () => {
  it('adopts an existing dualstack.<alb>. record in-place via UPSERT with zero DELETE or replace', async () => {
    const records: StoredAliasRecord[] = [
      {
        Name: 'app.example.com.',
        Type: 'A',
        HostedZoneId: 'Z35SXDOTRQ7X7K',
        DNSName: 'DUALSTACK.k8s-public-abc123.us-east-1.elb.amazonaws.com.',
        EvaluateTargetHealth: true,
      },
    ];
    const actions: Array<{ action: string; name?: string; type?: string; dnsName?: string; url: string }> = [];

    const httpClient = HttpClient.make((request) =>
      Effect.gen(function* () {
        const parsed = new URL(request.url);
        const respondXml = (body: string) =>
          HttpClientResponse.fromWeb(
            request,
            new Response(body, {
              status: 200,
              headers: { 'content-type': 'text/xml' },
            }),
          );

        if (request.method === 'GET' && parsed.pathname.endsWith('/rrset')) {
          const startName = parsed.searchParams.get('name');
          const startType = parsed.searchParams.get('type');
          const matching = records.filter(
            (entry) => (!startName || entry.Name === startName) && (!startType || entry.Type === startType),
          );
          const xml = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<ListResourceRecordSetsResponse xmlns="https://route53.amazonaws.com/doc/2013-04-01/">',
            '<ResourceRecordSets>',
            ...matching.map((entry) =>
              `<ResourceRecordSet><Name>${escapeXml(entry.Name)}</Name><Type>${escapeXml(entry.Type)}</Type><AliasTarget><HostedZoneId>${escapeXml(entry.HostedZoneId)}</HostedZoneId><DNSName>${escapeXml(entry.DNSName)}</DNSName><EvaluateTargetHealth>${entry.EvaluateTargetHealth}</EvaluateTargetHealth></AliasTarget></ResourceRecordSet>`,
            ),
            '</ResourceRecordSets>',
            '<IsTruncated>false</IsTruncated>',
            '</ListResourceRecordSetsResponse>',
          ].join('');
          return respondXml(xml);
        }

        if (request.method === 'POST' && parsed.pathname.endsWith('/rrset')) {
          const rawBody = request.body._tag === 'Uint8Array'
            ? new TextDecoder().decode(request.body.body)
            : request.body._tag === 'Raw' && typeof request.body.body === 'string'
              ? request.body.body
              : '';
          const action = tagValue(rawBody, 'Action') ?? '';
          const name = tagValue(rawBody, 'Name');
          const type = tagValue(rawBody, 'Type');
          const aliasSection = /<AliasTarget>([\s\S]*?)<\/AliasTarget>/u.exec(rawBody)?.[1] ?? '';
          const hostedZoneId = tagValue(aliasSection, 'HostedZoneId');
          const dnsName = tagValue(aliasSection, 'DNSName');
          const evaluateTargetHealth = tagValue(aliasSection, 'EvaluateTargetHealth') === 'true';
          actions.push({
            action,
            ...(name !== undefined ? { name } : {}),
            ...(type !== undefined ? { type } : {}),
            ...(dnsName !== undefined ? { dnsName } : {}),
            url: parsed.pathname,
          });

          if (action === 'UPSERT' && name && type && hostedZoneId && dnsName) {
            // AWS Route 53 normalizes ALB AliasTarget.DNSName to lowercase dualstack.<alb>.
            const normalized = `dualstack.${dnsName.toLowerCase().replace(/\.$/u, '').replace(/^dualstack\./u, '')}.`;
            const stored: StoredAliasRecord = {
              Name: name,
              Type: type,
              HostedZoneId: hostedZoneId,
              DNSName: normalized,
              EvaluateTargetHealth: evaluateTargetHealth,
            };
            const index = records.findIndex((entry) => entry.Name === name && entry.Type === type);
            if (index >= 0) records[index] = stored;
            else records.push(stored);
          } else if (action === 'DELETE' && name && type && dnsName) {
            const index = records.findIndex(
              (entry) => entry.Name === name && entry.Type === type && entry.DNSName === dnsName,
            );
            if (index < 0) {
              throw new Error(`Route 53 DELETE requires exact AliasTarget.DNSName match (got ${dnsName}).`);
            }
            records.splice(index, 1);
          }

          return respondXml(
            '<?xml version="1.0" encoding="UTF-8"?><ChangeResourceRecordSetsResponse xmlns="https://route53.amazonaws.com/doc/2013-04-01/"><ChangeInfo><Id>/change/C123456</Id><Status>INSYNC</Status><SubmittedAt>2026-12-25T00:00:00.000Z</SubmittedAt></ChangeInfo></ChangeResourceRecordSetsResponse>',
          );
        }

        if (request.method === 'GET' && parsed.pathname.startsWith('/2013-04-01/change/')) {
          return respondXml(
            '<?xml version="1.0" encoding="UTF-8"?><GetChangeResponse xmlns="https://route53.amazonaws.com/doc/2013-04-01/"><ChangeInfo><Id>/change/C123456</Id><Status>INSYNC</Status><SubmittedAt>2026-12-25T00:00:00.000Z</SubmittedAt></ChangeInfo></GetChangeResponse>',
          );
        }

        return HttpClientResponse.fromWeb(request, new Response('not found', { status: 404 }));
      }),
    );

    const awsEnv = Layer.mergeAll(
      Layer.succeed(HttpClient.HttpClient, httpClient),
      Layer.succeed(Region.Region, Effect.succeed('us-east-1')),
      Layer.succeed(Credentials.Credentials, Effect.succeed({
        accessKeyId: Redacted.make('test-access-key'),
        secretAccessKey: Redacted.make('test-secret-key'),
        sessionToken: undefined,
        region: 'us-east-1',
      })),
    );
    const providerLayer = AWS.Route53.RecordProvider().pipe(Layer.provide(awsEnv)) as Layer.Layer<unknown>;
    const provider = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* AWS.Route53.Record.Provider;
      }).pipe(Effect.provide(providerLayer)) as unknown as Effect.Effect<{
        diff(args: { olds: Record<string, unknown>; news: Record<string, unknown> }): Effect.Effect<unknown>;
        read(args: { olds: Record<string, unknown>; output?: Record<string, unknown> }): Effect.Effect<unknown>;
        reconcile(args: {
          news: Record<string, unknown>;
          session: { note(message: string): Effect.Effect<void> };
        }): Effect.Effect<{
          hostedZoneId: string;
          name: string;
          type: string;
          aliasTarget: { hostedZoneId: string; dnsName: string; evaluateTargetHealth: boolean };
        }>;
        delete(args: { output: Record<string, unknown> }): Effect.Effect<void>;
      }>,
    );

    const news = {
      hostedZoneId: 'Z0123456789ABC',
      name: 'app.example.com',
      type: 'A',
      aliasTarget: {
        hostedZoneId: 'Z35SXDOTRQ7X7K',
        dnsName: 'k8s-public-abc123.us-east-1.elb.amazonaws.com',
        evaluateTargetHealth: true,
      },
    };

    const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.runPromise(effect.pipe(Effect.provide(awsEnv)) as Effect.Effect<A, E, never>);

    // Reading the pre-existing live record matches by (hostedZoneId, name, type) regardless of DUALSTACK./trailing dot.
    const observed = await run(provider.read({ olds: news }));
    expect(observed).toEqual({
      hostedZoneId: 'Z0123456789ABC',
      name: 'app.example.com.',
      type: 'A',
      aliasTarget: {
        hostedZoneId: 'Z35SXDOTRQ7X7K',
        dnsName: 'DUALSTACK.k8s-public-abc123.us-east-1.elb.amazonaws.com.',
        evaluateTargetHealth: true,
      },
    });

    // diff against the existing live record must NOT request replacement.
    const adoptDiff = await run(
      provider.diff({ olds: observed as Record<string, unknown>, news }),
    );
    expect(adoptDiff).toBeUndefined();

    // First deploy reconciles via strictly UPSERT (ZERO DELETE actions).
    const notes: string[] = [];
    const output = await run(
      provider.reconcile({
        news,
        session: {
          note: (message) =>
            Effect.sync(() => {
              notes.push(message);
            }),
        },
      }),
    );

    expect(actions).toEqual([
      {
        action: 'UPSERT',
        url: '/2013-04-01/hostedzone/Z0123456789ABC/rrset',
        name: 'app.example.com.',
        type: 'A',
        dnsName: 'k8s-public-abc123.us-east-1.elb.amazonaws.com',
      },
    ]);
    expect(output).toEqual({
      hostedZoneId: 'Z0123456789ABC',
      name: 'app.example.com.',
      type: 'A',
      aliasTarget: {
        hostedZoneId: 'Z35SXDOTRQ7X7K',
        dnsName: 'dualstack.k8s-public-abc123.us-east-1.elb.amazonaws.com.',
        evaluateTargetHealth: true,
      },
    });
    expect(notes).toEqual(['A app.example.com.']);

    // Idempotent re-deploy diff comparing AWS-normalized output against bare ALB hostname must NOT replace.
    const redeployDiff = await run(
      provider.diff({ olds: output as unknown as Record<string, unknown>, news }),
    );
    expect(redeployDiff).toBeUndefined();

    // Subsequent delete uses the exact AWS-normalized output.aliasTarget.dnsName.
    await run(provider.delete({ output: output as unknown as Record<string, unknown> }));
    expect(actions[1]).toEqual({
      action: 'DELETE',
      url: '/2013-04-01/hostedzone/Z0123456789ABC/rrset',
      name: 'app.example.com.',
      type: 'A',
      dnsName: 'dualstack.k8s-public-abc123.us-east-1.elb.amazonaws.com.',
    });
    expect(records).toEqual([]);
  });
});
