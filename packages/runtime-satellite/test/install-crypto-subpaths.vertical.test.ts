import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import {
  exportSatellitePrivateKey,
  generateSatelliteKeyPair,
  importSatellitePrivateKey,
  issueSatelliteInstallCertificate,
  readSatelliteInstallCertificate,
  satellitePublicKeyJwk,
} from '../src/install-certificate.js';
import {
  signSatelliteRequest,
  verifySatelliteRequestSignature,
} from '../src/install-signature.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('runtime-satellite lightweight crypto subpath exports', () => {
  it('declares ./install-certificate and ./install-signature exports in package.json', async () => {
    // typecast: package.json manifest shape.
    const manifest = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8')) as {
      readonly exports: Readonly<Record<string, { readonly types: string; readonly import: string; readonly default: string }>>;
    };
    expect(manifest.exports['./install-certificate']).toEqual({
      types: './dist/install-certificate.d.ts',
      import: './dist/install-certificate.js',
      default: './dist/install-certificate.js',
    });
    expect(manifest.exports['./install-signature']).toEqual({
      types: './dist/install-signature.d.ts',
      import: './dist/install-signature.js',
      default: './dist/install-signature.js',
    });
  });

  it('bundles install-certificate and install-signature with only node:crypto and zero heavy framework dependencies', async () => {
    const result = await build({
      stdin: {
        contents: `
          export {
            exportSatellitePrivateKey,
            generateSatelliteKeyPair,
            importSatellitePrivateKey,
            issueSatelliteInstallCertificate,
            readSatelliteInstallCertificate,
            satelliteKeyThumbprint,
            satellitePublicKeyJwk,
            satellitePublicKeyObject,
            verifySatelliteInstallCertificate,
          } from './src/install-certificate.ts';
          export {
            contentDigest,
            headerValue,
            satelliteCertificateHeader,
            satelliteNextNonceHeader,
            signSatelliteRequest,
            verifySatelliteRequestSignature,
          } from './src/install-signature.ts';
        `,
        resolveDir: packageRoot,
        loader: 'ts',
      },
      bundle: true,
      format: 'esm',
      platform: 'node',
      write: false,
      metafile: true,
      packages: 'external',
    });

    const output = result.outputFiles[0]?.text ?? '';
    const inputs = Object.keys(result.metafile?.inputs ?? {});
    const externalImports = (result.metafile?.outputs
      ? Object.values(result.metafile.outputs).flatMap((entry) => entry.imports.map((imp) => imp.path))
      : []);

    expect(inputs.every((file) => file.endsWith('install-certificate.ts') || file.endsWith('install-signature.ts') || file.endsWith('<stdin>'))).toBe(true);
    expect([...new Set(externalImports)]).toEqual(['node:crypto']);
    expect(output).not.toContain('@archimancy/archimancy');
    expect(output).not.toContain('typekro');
    expect(output).not.toContain('@kubernetes/client-node');
    expect(output).not.toContain('@electric-sql/pglite');
    expect(output.length).toBeLessThan(20_000);
  });

  it('signs and verifies satellite requests end-to-end using only the lightweight subpaths', () => {
    const ca = generateSatelliteKeyPair();
    const installKey = generateSatelliteKeyPair();
    const pem = exportSatellitePrivateKey(installKey.privateKey);
    const restoredKey = importSatellitePrivateKey(pem);
    const now = new Date('2026-12-09T12:00:00.000Z');
    const token = issueSatelliteInstallCertificate({
      authority: { keyId: 'ca-1', privateKey: ca.privateKey },
      satellite: 'neutral-sat',
      install: 'install-1',
      key: satellitePublicKeyJwk(restoredKey),
      trustedContext: { satellite: 'neutral-sat', install: 'install-1' },
      claims: {
        release: '0.1.0',
        timeZone: 'UTC',
        labels: {},
        operator: { id: 'op-1', kind: 'user', role: 'operator' },
        grant: { emit: [], pull: [], call: [] },
      },
      now,
    });

    const parsed = readSatelliteInstallCertificate(token);
    expect(parsed.satellite).toBe('neutral-sat');
    expect(parsed.install).toBe('install-1');

    const body = new TextEncoder().encode(JSON.stringify({ ok: true }));
    const headers = signSatelliteRequest(
      { method: 'POST', path: '/v1/relay', body },
      { install: 'install-1', certificate: token, privateKey: restoredKey, nonce: 'nonce-1', now },
    );
    const verified = verifySatelliteRequestSignature(
      { method: 'POST', path: '/v1/relay', body, headers },
      installKey.publicKey,
    );
    expect(verified).toEqual({
      ok: true,
      install: 'install-1',
      createdAt: '2026-12-09T12:00:00.000Z',
      nonce: 'nonce-1',
    });
  });
});
