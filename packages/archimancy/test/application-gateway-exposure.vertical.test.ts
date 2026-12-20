import { describe, expect, it } from 'vitest';
import { app, ApplicationHost, HttpExposure } from '../src/index.js';

const gateway = { name: 'internal', namespace: 'platform-gateway' };

describe('Gateway HTTP exposure', () => {
  it('builds a binding with the https listener by default and refuses bad inputs', () => {
    expect(HttpExposure.gateway({ gateway, hostnames: ['web.staging.example.test'] })).toEqual({
      kind: 'gateway', gateway, listener: 'https', scheme: 'https', hostnames: ['web.staging.example.test'],
    });
    expect(() => HttpExposure.gateway({ gateway, hostnames: [] })).toThrow(/at least one hostname/u);
    expect(() => HttpExposure.gateway({ gateway, hostnames: ['*.staging.example.test'] })).toThrow(/without a wildcard/u);
    expect(() => HttpExposure.gateway({ gateway: { name: 'Internal', namespace: 'x' }, hostnames: ['a.example.test'] })).toThrow(/Kubernetes name/u);
  });

  it('refuses another hostname, TLS and DNS, which the Gateway owner holds', () => {
    const exposure = (hostnames: readonly string[], extra: object = {}) => {
      const application = app('gateway-exposure', { namespace: 'web-staging' });
      const host = application.provide(ApplicationHost, ApplicationHost.managed({ namespace: 'web-staging' }));
      application.provide(HttpExposure, HttpExposure.gateway({ gateway, hostnames: ['web.staging.example.test'] }));
      return () => application.expose('web', { service: host, hostnames, ...extra });
    };
    expect(exposure(['web.staging.example.test'])).not.toThrow();
    expect(exposure(['other.staging.example.test'])).toThrow(/cannot claim hostname "other\.staging\.example\.test"/u);
    expect(exposure(['web.staging.example.test'], { tls: { mode: 'managed' } })).toThrow(/owns its certificate/u);
    expect(exposure(['web.staging.example.test'], { dns: { mode: 'managed' } })).toThrow(/cannot publish DNS/u);
  });

  it('refuses invalid host scheduling', () => {
    expect(() => ApplicationHost.managed({ scheduling: { topologySpreadConstraints: [{ topologyKey: 'zone', maxSkew: 0, whenUnsatisfiable: 'ScheduleAnyway' }] } })).toThrow(/positive integer maxSkew/u);
    expect(() => ApplicationHost.managed({ scheduling: { tolerations: [{ operator: 'Exists', value: 'x' }] } })).toThrow(/no value with Exists/u);
  });

  it('passes the admitted hostname and protocol on a single-host route', () => {
    const application = app('gateway-exposure', { namespace: 'web-staging' });
    const host = application.provide(ApplicationHost, ApplicationHost.managed({ namespace: 'web-staging' }));
    application.expose('web', { service: host, provider: HttpExposure.gateway({ gateway, hostnames: ['web.staging.example.test'] }) });
    const graph = application.composition.toYaml();
    expect(graph).toMatch(/name: x-forwarded-host\s+value: web\.staging\.example\.test/u);
    expect(graph).toMatch(/name: x-forwarded-proto\s+value: https/u);
    expect(graph).not.toContain('URLRewrite');
  });

  it('passes x-forwarded-proto on a multi-host route without pinning a single x-forwarded-host', () => {
    const application = app('gateway-exposure', { namespace: 'web-staging' });
    const host = application.provide(ApplicationHost, ApplicationHost.managed({ namespace: 'web-staging' }));
    application.expose('web', {
      service: host,
      provider: HttpExposure.gateway({
        gateway,
        hostnames: ['web.staging.example.test', 's1.staging.example.test'],
      }),
    });
    const graph = application.composition.toYaml();
    expect(graph).not.toContain('x-forwarded-host');
    expect(graph).toMatch(/name: x-forwarded-proto\s+value: https/u);
  });
});

describe('LAN HTTP exposure (satellites)', () => {
  it('builds a satellite-served binding on 8443 by default and refuses a bad port', () => {
    expect(HttpExposure.lan()).toEqual({ kind: 'lan', port: 8443 });
    expect(HttpExposure.lan({ port: 9443 })).toEqual({ kind: 'lan', port: 9443 });
    expect(() => HttpExposure.lan({ port: 0 })).toThrow(/TCP port/u);
    expect(() => HttpExposure.lan({ port: 70_000 })).toThrow(/TCP port/u);
  });

  it('has no cluster exposure: a cluster deployment refuses it by name', () => {
    const application = app('lan-exposure', { namespace: 'web-staging' });
    const host = application.provide(ApplicationHost, ApplicationHost.managed({ namespace: 'web-staging' }));
    expect(() => application.expose('register', { service: host, provider: HttpExposure.lan() })).toThrow(/served by a satellite runtime/u);
  });
});
