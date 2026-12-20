import { describe, expect, it } from 'vitest';
import {
  canonicalHttpsUri,
  operatorAuditAnnotations,
  readBoundedResponseText,
  unsupportedOperatorRuntimeConcurrency,
} from '../src/security-bounds.js';
import type { OperatorManifest } from '../src/types.js';

describe('shared security bounds helpers (B7)', () => {
  it('canonicalizes HTTPS and loopback URIs while rejecting non-HTTPS, credentials, and fragments', () => {
    expect(canonicalHttpsUri('HTTPS://API.EXAMPLE.TEST/', 'endpoint')).toBe('https://api.example.test');
    expect(canonicalHttpsUri('https://api.example.test/v1/', 'endpoint')).toBe('https://api.example.test/v1');
    expect(canonicalHttpsUri('http://127.0.0.1:8080/mcp/', 'endpoint')).toBe('http://127.0.0.1:8080/mcp');
    expect(canonicalHttpsUri('http://localhost:3000/', 'endpoint')).toBe('http://localhost:3000');

    expect(() => canonicalHttpsUri('http://api.example.test', 'External MCP endpoint')).toThrow(
      'External MCP endpoint must be an HTTPS URI without credentials or fragment outside loopback.',
    );
    expect(() => canonicalHttpsUri('https://user:pass@api.example.test', 'OAuth issuer')).toThrow(
      'OAuth issuer must be an HTTPS URI without credentials or fragment outside loopback.',
    );
    expect(() => canonicalHttpsUri('https://api.example.test#frag', 'resource')).toThrow(
      'resource must be an HTTPS URI without credentials or fragment outside loopback.',
    );
  });

  it('enforces both declared content-length and streamed byte bounds in readBoundedResponseText', async () => {
    const small = new Response('hello world', { headers: { 'content-length': '11' } });
    await expect(readBoundedResponseText(small, 16)).resolves.toBe('hello world');

    const declaredTooLarge = new Response('short', { headers: { 'content-length': '100' } });
    await expect(
      readBoundedResponseText(declaredTooLarge, 16, {
        createTooLargeError: (bytes, source) => new Error(`too-large:${source}:${bytes}`),
      }),
    ).rejects.toThrow('too-large:declared:100');

    let cancelledReason: unknown;
    let emitted = 0;
    const streamedTooLarge = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          emitted += 1;
          controller.enqueue(new TextEncoder().encode('1234567890'));
          if (emitted >= 5) controller.close();
        },
        cancel(reason) {
          cancelledReason = reason;
        },
      }),
    );
    await expect(
      readBoundedResponseText(streamedTooLarge, 15, {
        cancelReason: 'neutral-limit-exceeded',
        createTooLargeError: (bytes, source) => new Error(`too-large:${source}:${bytes}`),
      }),
    ).rejects.toThrow('too-large:stream:20');
    expect(cancelledReason).toBe('neutral-limit-exceeded');
  });

  it('validates operator runtime concurrency bounds consistently', () => {
    expect(unsupportedOperatorRuntimeConcurrency(undefined)).toBeUndefined();
    expect(
      unsupportedOperatorRuntimeConcurrency({ workerCount: 1, maxInFlightPerResource: 1 }),
    ).toBeUndefined();
    expect(
      unsupportedOperatorRuntimeConcurrency({ workerCount: 2, maxInFlightPerResource: 1 }),
    ).toContain('workerCount');
    expect(
      unsupportedOperatorRuntimeConcurrency({ workerCount: 1, maxInFlightPerResource: 4 }),
    ).toContain('maxInFlightPerResource');
    expect(
      unsupportedOperatorRuntimeConcurrency({ workerCount: 1, maxInFlightPerResource: 1, maxQueueDepth: 10 }),
    ).toContain('maxQueueDepth');
  });

  it('emits canonical audit annotations from an OperatorManifest', () => {
    // typecast: minimal OperatorManifest fixture covering all fields read by operatorAuditAnnotations.
    const manifest = {
      apiVersion: 'archimancy.com/v1alpha1',
      kind: 'OperatorManifest',
      metadata: { name: 'neutral-operator' },
      spec: {
        handlerAbi: 'v1',
        requiresRuntime: '0.1.0',
        ownedCrds: [
          {
            apiVersion: 'neutral.example.test/v1',
            kind: 'Widget',
            plural: 'widgets',
            scope: 'Namespaced',
            storageVersion: 'v1',
            conversionStrategy: 'None',
            versioning: {
              multiVersion: 'singleVersion',
              storageMigration: 'notRequired',
              rollbackSafety: 'schemaCompatibleOnly',
            },
          },
        ],
        handlers: [],
        bundle: {
          buildIdentityDigest: `sha256:${'1'.repeat(64)}`,
          sourceDigest: `sha256:${'2'.repeat(64)}`,
          compilerVersion: '0.1.0',
          artifacts: [],
          supplyChain: {
            posture: {
              signing: 'signed',
              sbom: 'attached',
              provenance: 'slsa-v1',
              admission: 'enforced',
            },
          },
        },
        lifecycle: {
          uninstallController: { domainDataPolicy: { destructive: false } },
          deleteDomainData: { requiresExplicitConfirmation: true },
        },
        security: {
          rbac: { mode: 'leastPrivilege', leastPrivilegeReviewed: true, rules: [] },
          capabilities: [],
          portability: {
            enforcement: 'strict',
            environmentAccess: 'none',
            filesystemAccess: 'none',
            networkAccess: 'none',
            embeddedSecretMaterial: 'none',
            localCredentialPaths: 'none',
            unsupportedNativeModules: 'none',
          },
        },
      },
      // typecast: minimal OperatorManifest fixture covering all fields read by operatorAuditAnnotations.
    } as unknown as OperatorManifest;

    const annotations = operatorAuditAnnotations(manifest);
    expect(annotations['archimancy.com/compiler-version']).toBe('0.1.0');
    expect(annotations['archimancy.com/crd-storage-versions']).toBe('neutral.example.test/v1/Widget=v1');
    expect(annotations['archimancy.com/security-enforcement']).toBe('strict');
    expect(annotations['archimancy.com/delete-domain-data-confirmation']).toBe('required');
    expect(annotations['archimancy.com/supply-chain-signing']).toBe('signed');
  });
});
