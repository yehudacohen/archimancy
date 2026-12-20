import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  digestApplicationParameterDocument,
  readApplicationAwsPlatformOutputs,
  renderApplicationParameterDocumentPointer,
  resolveApplicationParameterDocument,
  splitApplicationParameterDocument,
} from '@archimancy/deployment-contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { runApplicationPlatformOutputsFetch } from '../src/application-platform-outputs-command.js';

const name = '/archimancy/example-platform/outputs';
const arn = `arn:aws:ssm:us-east-1:123456789012:parameter${name}`;

/** Outputs over SSM's 8 KB advanced-tier limit: the neutral platform with a long certificate bundle. */
function largeOutputs(): string {
  const outputs = neutralPlatformOutputs();
  const certificate = `-----BEGIN CERTIFICATE-----\n${'QUJD'.repeat(350)}\n-----END CERTIFICATE-----\n`;
  const document = JSON.stringify({ ...outputs, services: { ...outputs.services, postgres: { ...outputs.services.postgres, caCertificate: certificate.repeat(6) } } });
  expect(document.length).toBeGreaterThan(8192);
  return document;
}

/** Publishes the document as standard-tier parts behind a pointer, as the platform's parameter document does. */
function publish(document: string) {
  const values = new Map<string, string>();
  const selectors = splitApplicationParameterDocument(document).map((part, index) => {
    expect(Buffer.byteLength(part)).toBeLessThanOrEqual(4096);
    values.set(`${name}/parts/${index + 1}:1`, part);
    return `${name}/parts/${index + 1}:1`;
  });
  return { pointer: renderApplicationParameterDocumentPointer(digestApplicationParameterDocument(document), selectors), values };
}

describe('archimancy platform-outputs', () => {
  let directory: string;
  beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), 'archimancy-platform-outputs-')); });
  afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

  it('writes outputs published as parts, verified, for deploy --platform-outputs', async () => {
    const document = largeOutputs();
    const { pointer, values } = publish(document);
    const out = join(directory, 'platform-outputs.json');
    const stdout: string[] = [];
    const requested: unknown[] = [];
    const code = await runApplicationPlatformOutputsFetch({ parameterArn: arn, version: 7, awsProfile: 'example', out },
      { cwd: directory, stdout: line => stdout.push(line), stderr: () => {} },
      async (input) => {
        requested.push(input);
        return { version: 7, document: await resolveApplicationParameterDocument(input.name, pointer, async selector => values.get(selector) ?? '') };
      });
    expect(code).toBe(0);
    expect(requested).toEqual([{ accountId: '123456789012', region: 'us-east-1', awsProfile: 'example', name, version: 7 }]);
    expect(stdout).toEqual(['7']);
    const written = await readFile(out, 'utf8');
    expect(written).toBe(document);
    expect(readApplicationAwsPlatformOutputs(written).services.postgres.caCertificate).toContain('BEGIN CERTIFICATE');
  });

  it('refuses a parameter that is not an SSM parameter ARN, and outputs that do not validate', async () => {
    const io = { cwd: directory, stdout: () => {}, stderr: () => {} };
    const out = join(directory, 'refused.json');
    await expect(runApplicationPlatformOutputsFetch({ parameterArn: name, awsProfile: 'example', out }, io, () => Promise.reject(new Error('no read')))).resolves.toBe(2);
    await expect(runApplicationPlatformOutputsFetch({ parameterArn: arn, awsProfile: 'example', out }, io,
      async () => ({ version: 1, document: JSON.stringify({ apiVersion: 'archimancy.awsPlatformOutputs/v2' }) }))).rejects.toThrow(/Invalid platform outputs/u);
    await expect(readFile(out, 'utf8')).rejects.toThrow();
  });
});
