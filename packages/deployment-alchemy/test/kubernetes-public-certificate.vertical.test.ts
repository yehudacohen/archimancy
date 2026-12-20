import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isApplicationPemCertificateBundle, validateApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import { KubeConfig } from '@kubernetes/client-node';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { applicationEksProductPostgresConnection } from '../src/eks-product-postgres-connection.js';
import { readApplicationKubernetesPublicCertificate } from '../src/kubernetes-public-certificate.js';

let directory: string;
let certificate: string;
let privateKey: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'archimancy-public-certificate-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(directory, 'ca.key'),
    '-out', join(directory, 'ca.crt'), '-days', '1', '-subj', '/CN=neutral-ca'], { stdio: 'ignore' });
  certificate = readFileSync(join(directory, 'ca.crt'), 'utf8');
  privateKey = readFileSync(join(directory, 'ca.key'), 'utf8');
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** An operator's CA Secret holds the public certificate and its private key side by side. */
function secretTransport(data: Readonly<Record<string, string>>, status = 200) {
  const requests: string[] = [];
  const transport = async ({ path }: { readonly path: string }) => {
    requests.push(path);
    return { status, body: { data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Buffer.from(value).toString('base64')])) } };
  };
  return { transport, requests };
}

it('publishes only the public certificate of a CA Secret, never its key material', async () => {
  const { transport, requests } = secretTransport({ 'ca.crt': certificate, 'ca.key': privateKey });
  const published = await readApplicationKubernetesPublicCertificate(transport, { namespace: 'neutral-db', name: 'neutral-ca', key: 'ca.crt' });
  expect(requests).toEqual(['/api/v1/namespaces/neutral-db/secrets/neutral-ca']);
  expect(published.certificate.trim()).toBe(certificate.trim());
  expect(JSON.stringify(published)).not.toContain('PRIVATE KEY');
  // A key that holds anything but certificates is refused, so key material can't be published by mistake.
  await expect(readApplicationKubernetesPublicCertificate(transport, { namespace: 'neutral-db', name: 'neutral-ca', key: 'ca.key' }))
    .rejects.toThrow('KUBERNETES_PUBLIC_CERTIFICATE_INVALID');
  await expect(readApplicationKubernetesPublicCertificate(secretTransport({ 'ca.crt': `${certificate}${privateKey}` }).transport,
    { namespace: 'neutral-db', name: 'neutral-ca', key: 'ca.crt' })).rejects.toThrow('KUBERNETES_PUBLIC_CERTIFICATE_INVALID');
  await expect(readApplicationKubernetesPublicCertificate(secretTransport({}, 403).transport,
    { namespace: 'neutral-db', name: 'neutral-ca', key: 'ca.crt' })).rejects.toThrow('KUBERNETES_PUBLIC_CERTIFICATE_UNAVAILABLE');
});

it('admits a published server CA in platform outputs only as certificates', () => {
  expect(isApplicationPemCertificateBundle(certificate)).toBe(true);
  expect(isApplicationPemCertificateBundle(`${certificate}${certificate}`)).toBe(true);
  expect(isApplicationPemCertificateBundle(`${certificate}${privateKey}`)).toBe(false);
  expect(isApplicationPemCertificateBundle(privateKey)).toBe(false);
  const errors = (caCertificate: string) => validateApplicationAwsPlatformOutputs({ apiVersion: 'archimancy.awsPlatformOutputs/v1alpha1',
    services: { postgres: { namespace: 'neutral-db', service: 'neutral-rw', port: 5432, caCertificate } } })
    .filter(error => error.includes('caCertificate'));
  expect(errors(certificate)).toEqual([]);
  expect(errors(`${certificate}${privateKey}`)).toEqual(['services.postgres.caCertificate must be PEM certificates only']);
});

it('verifies shared-database TLS against the CA the platform publishes, and refuses when none is published', async () => {
  const kubeConfig = new KubeConfig();
  kubeConfig.loadFromOptions({ clusters: [{ name: 'neutral', server: 'https://127.0.0.1:1', skipTLSVerify: false }],
    users: [{ name: 'neutral' }], contexts: [{ name: 'neutral', cluster: 'neutral', user: 'neutral' }], currentContext: 'neutral' });
  const service = { namespace: 'neutral-db', service: 'neutral-rw', port: 5432 };
  await expect(applicationEksProductPostgresConnection(kubeConfig, { ...service, caCertificate: certificate }).serverAuthority())
    .resolves.toEqual({ certificateAuthority: certificate, serverName: 'neutral-rw.neutral-db.svc' });
  await expect(applicationEksProductPostgresConnection(kubeConfig, service).serverAuthority())
    .rejects.toThrow('PRODUCT_POSTGRES_CA_UNPUBLISHED');
  // The shared server is never reached without TLS.
  await expect(applicationEksProductPostgresConnection(kubeConfig, { ...service, caCertificate: certificate })
    .connect('postgres://u:p@neutral-rw.neutral-db.svc.cluster.local:5432/app?sslmode=disable'))
    .rejects.toThrow('PRODUCT_POSTGRES_TLS_REQUIRED');
});
