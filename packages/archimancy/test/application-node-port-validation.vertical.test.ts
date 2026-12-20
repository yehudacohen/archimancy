import { Cel } from 'typekro';
import { describe, expect, it } from 'vitest';
import { HttpExposure, isNodePortHttpExposureProvider } from '../src/application-providers.js';

describe('NodePort HTTP exposure validation', () => {
  it.each([30_000, 30_080, 32_767])('accepts concrete port %s', (nodePort) => {
    const provider = HttpExposure.nodePort({ host: '127.0.0.1', nodePort });
    expect(provider.nodePort).toBe(nodePort);
    expect(isNodePortHttpExposureProvider(provider)).toBe(true);
  });

  it.each([-1, 0, 80, 29_999, 32_768, 65_535, 30_000.5, Number.NaN, Infinity, -Infinity])(
    'rejects invalid numeric port %s before provider construction',
    (nodePort) => {
      expect(() => HttpExposure.nodePort({ host: '127.0.0.1', nodePort }))
        .toThrow('must be an integer in the Kubernetes NodePort range');
      expect(isNodePortHttpExposureProvider({ kind: 'node-port', host: '127.0.0.1', nodePort })).toBe(false);
    },
  );

  it('retains supported deferred installation references', () => {
    const serialized = '${schema.spec.exposure.nodePort}' as const;
    const expression = Cel.expr<number>('schema.spec.exposure.nodePort');
    for (const nodePort of [serialized, expression]) {
      const provider = HttpExposure.nodePort({ host: '127.0.0.1', nodePort });
      expect(provider.nodePort).toBe(nodePort);
      expect(isNodePortHttpExposureProvider(provider)).toBe(true);
    }
  });

  it.each(['30080', '${metadata.port}', '${schema.spec.}', null, undefined, true, {}, []])(
    'refuses nonnumeric values outside the installation reference grammar',
    (nodePort) => {
      expect(isNodePortHttpExposureProvider({ kind: 'node-port', host: '127.0.0.1', nodePort })).toBe(false);
    },
  );

  it('does not accept a deferred expression outside installation spec', () => {
    const nodePort = Cel.expr<number>('metadata.port');
    expect(() => HttpExposure.nodePort({ host: '127.0.0.1', nodePort }))
      .toThrow('must be an integer in the Kubernetes NodePort range');
  });
});
