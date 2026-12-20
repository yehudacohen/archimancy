// typecast-file-boundary: Fixtures intentionally inspect symbolic and concrete
// JSON values on both sides of the installation materialization boundary.

import { materializeInstallationValue } from '@archimancy/deployment-compiler/installation-materialization';
import { describe, expect, it } from 'vitest';

describe('installation-bound deployment validation', () => {
  it('concretizes exact and interpolated schema references without mutating the authored graph', () => {
    const authored = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: '${schema.spec.name}-gateway',
        namespace: '${schema.spec.name}',
      },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'gateway',
              image: 'registry.example/${schema.spec.version}/gateway',
            }],
          },
        },
      },
    } as const;

    expect(materializeInstallationValue(authored, {
      name: 'chirp-dedicated',
      version: 'sha-1234',
    })).toEqual({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'chirp-dedicated-gateway',
        namespace: 'chirp-dedicated',
      },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'gateway',
              image: 'registry.example/sha-1234/gateway',
            }],
          },
        },
      },
    });
    expect(authored.metadata.namespace).toBe('${schema.spec.name}');
  });

  it('omits absent exact optional fields while preserving explicit false, zero and null', () => {
    const authored = {
      credential: { key: '${schema.spec.inference.credentialKey}' },
      enabled: '${schema.spec.enabled}', count: '${schema.spec.count}',
      nullable: '${schema.spec.nullable}',
    };
    expect(materializeInstallationValue(authored, {
      inference: {}, enabled: false, count: 0, nullable: null,
    })).toEqual({ credential: {}, enabled: false, count: 0, nullable: null });
    expect(materializeInstallationValue(authored, {
      inference: { credentialKey: 'custom-key' },
    })).toEqual({ credential: { key: 'custom-key' } });
    expect(() => materializeInstallationValue('prefix-${schema.spec.missing}', {}))
      .toThrow(/cannot interpolate/);
  });

  it('loads the spec only for references, leaving literal providers independent', () => {
    const unavailable = () => { throw new Error('No installation document'); };
    expect(materializeInstallationValue({ kind: 'deterministic', response: 'literal' }, unavailable))
      .toEqual({ kind: 'deterministic', response: 'literal' });
    expect(() => materializeInstallationValue('${schema.spec.endpoint}', unavailable))
      .toThrow('No installation document');
  });

  it('fails closed when a structured value is interpolated into text', () => {
    expect(() => materializeInstallationValue(
      { value: 'prefix-${schema.spec.provider}' },
      { provider: { kind: 'postgres' } },
    )).toThrow(/cannot interpolate installation path schema\.spec\.provider as text/u);
  });

  it('evaluates the canonical installation equality conditional without executing source text', () => {
    expect(materializeInstallationValue(
      '${(schema.spec.exposure.mode) == "ingress" ? (false) : (true)}',
      { exposure: { mode: 'ingress' } },
    )).toBe(false);
    expect(materializeInstallationValue(
      '${(schema.spec.profile) == "dedicated" ? ("managed") : ("external")}',
      { profile: 'starter' },
    )).toBe('external');
  });

  it('evaluates the canonical nullish default with an exact validated path guard', () => {
    const defaulted = '${has(schema.spec.providers) && has(schema.spec.providers.inference) && has(schema.spec.providers.inference.credentialKey) && dyn(schema.spec.providers.inference.credentialKey) != null ? schema.spec.providers.inference.credentialKey : "apiKey"}';
    expect(materializeInstallationValue(defaulted, {
      providers: { inference: { credentialKey: 'custom-key' } },
    })).toBe('custom-key');
    expect(materializeInstallationValue(defaulted, {
      providers: { inference: {} },
    })).toBe('apiKey');
    expect(materializeInstallationValue(defaulted, {})).toBe('apiKey');

    const mismatchedGuard = defaulted.replace(
      'has(schema.spec.providers.inference.credentialKey)',
      'has(schema.spec.providers.inference.model)',
    );
    expect(materializeInstallationValue(mismatchedGuard, {})).toBe(mismatchedGuard);
  });

  it('preserves schema expressions outside the supported concrete grammar for their owning adapter', () => {
    expect(materializeInstallationValue(
      '${schema.spec.replicas > 1 ? true : false}',
      { replicas: 2 },
    )).toBe('${schema.spec.replicas > 1 ? true : false}');
  });
});
