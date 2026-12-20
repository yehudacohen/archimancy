import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { isAbsolute } from 'node:path';
import { type BrowserEgressProvider, type BrowserEngineConnection, type BrowserEngineProvider, BrowserEngineUnavailable, type BrowserRenderMode } from '@archimancy/browser';
import { isProcessActorRuntimeError, type ProcessHandle, type ProcessTemplate } from '@archimancy/runtime/process-actor-runtime';
import { originCdpProfile } from './profile-cdp.js';
import { openCdpGateway } from './protocol-gateway.js';

export interface LocalBrowserEngineArtifact {
  readonly executable: string;
  readonly version: string;
  readonly artifactDigest: `sha256:${string}`;
}

export function localMoliBrowserEngine(artifact: LocalBrowserEngineArtifact, options: { readonly optionalResources?: boolean } = {}): BrowserEngineProvider {
  return createLocalEngine('moli', artifact, options.optionalResources ?? false);
}

export function localChromiumBrowserEngine(artifact: LocalBrowserEngineArtifact): BrowserEngineProvider {
  return createLocalEngine('chromium', artifact);
}

/** Selects transparent host-and-port enforcement supplied by the isolated process host. */
export function isolatedBrowserEgress(): BrowserEgressProvider {
  return {
    scope: 'isolated',
    async open({ grant }) {
      return {
        processPolicy: { kind: 'allow', hosts: grant.destinations.map(({ hostname, port }) => `${hostname}:${port}`) },
        close: async () => { /* The selected host tears down the actor's egress with the process. */ },
      };
    },
  };
}

/** Connects to the browser executable in the exact registered sandbox template. */
export function isolatedProcessBrowserEngine(options: {
  readonly descriptor: BrowserEngineProvider['descriptor'];
  readonly template: (mode: BrowserRenderMode) => ProcessTemplate;
}): BrowserEngineProvider {
  const { descriptor, template } = options;
  if (!descriptor.protocols.includes('cdp') || !/^sha256:[0-9a-f]{64}$/u.test(descriptor.artifactDigest)) {
    throw new TypeError('An isolated browser engine requires a pinned CDP artifact.');
  }
  return {
    descriptor,
    async open(input) {
      const { runtime, egress, mode, actor, protocol } = input;
      if (runtime.capabilities.isolation === 'none' || !runtime.capabilities.egressEnforced || egress.processPolicy.kind !== 'allow' || protocol !== 'cdp') {
        throw new Error('The selected browser host cannot enforce this isolated CDP profile.');
      }
      const handle = await runtime.ensure({ actor, template: template(mode), egress: egress.processPolicy });
      return attachCdp(input, handle, descriptor.kind);
    },
  };
}

function createLocalEngine(kind: 'moli' | 'chromium', artifact: LocalBrowserEngineArtifact, optionalResources = false): BrowserEngineProvider {
  if (!isAbsolute(artifact.executable) || !artifact.version || !/^sha256:[0-9a-f]{64}$/u.test(artifact.artifactDigest)) {
    throw new TypeError('Local browser engines require a pinned executable artifact.');
  }
  return {
    descriptor: { kind, version: artifact.version, artifactDigest: artifact.artifactDigest, protocols: ['cdp'], modes: ['dom', 'layout'],
      ...(kind === 'chromium' ? { originProfileCheckpoint: true } : {}),
    },
    async open(input) {
      const { runtime, actor, egress, mode } = input;
      if (runtime.capabilities.isolation !== 'none' || egress.processPolicy.kind !== 'unenforced' || !egress.proxy) {
        throw new Error('The Local browser engine requires the development process host.');
      }
      const proxy = new URL(egress.proxy);
      if (proxy.protocol !== 'http:' || proxy.hostname !== '127.0.0.1' || proxy.origin !== egress.proxy || !proxy.port) {
        throw new Error('The Local browser engine needs its loopback egress proxy.');
      }
      try {
        if (await digestExecutable(artifact.executable) !== artifact.artifactDigest) throw new Error('The browser engine artifact differs from its pin.');
      } catch (cause) {
        if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT') throw new BrowserEngineUnavailable(kind);
        throw cause;
      }
      const { executable } = artifact;
      const command: [string, ...string[]] = kind === 'moli'
        ? [executable, 'serve', '--host', '127.0.0.1', '--port', '{{port.http}}', '--profile-dir', '{{state}}', '--http-proxy', proxy.origin, ...(mode === 'layout' ? ['--layout'] : []), ...(optionalResources ? ['--resource'] : [])]
        : [executable, '--headless', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port={{port.http}}', '--user-data-dir={{state}}', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', `--proxy-server=${proxy.origin}`, '--proxy-bypass-list=<-loopback>', 'about:blank'];
      const handle = await runtime.ensure({
        actor,
        template: {
          name: kind, command,
          // Force proxy configuration even when the host inherits ambient variables.
          environment: { no_proxy: '', NO_PROXY: '' },
          ports: { http: { protocol: 'http', readiness: { path: '/json/version', timeoutMs: 10_000 } } },
        },
        egress: egress.processPolicy,
      }).catch((cause: unknown) => {
        if (isProcessActorRuntimeError(cause, 'PROCESS_ACTOR_START_FAILED')) throw new BrowserEngineUnavailable(kind);
        throw cause;
      });
      return attachCdp(input, handle, kind);
    },
  };
}

async function attachCdp(input: Parameters<BrowserEngineProvider['open']>[0], handle: ProcessHandle, kind: string) {
  const { runtime, scripts, expiresAt, profile } = input;
  try {
    const endpoint = await runtime.endpoint(handle, 'http');
    const origin = new URL(endpoint.origin);
    const response = await fetch(new URL('/json/version', origin), { headers: endpoint.headers, signal: AbortSignal.timeout(3_000), redirect: 'error' });
    if ([401, 403, 429].includes(response.status)) throw new Error('The browser process endpoint refused admission.');
    if (!response.ok) throw new BrowserEngineUnavailable(kind);
    const metadata: unknown = await response.json();
    const path = metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'webSocketDebuggerUrl') : undefined;
    if (typeof path !== 'string') throw new BrowserEngineUnavailable(kind);
    const advertised = URL.parse(path);
    if (!advertised || !['ws:', 'wss:'].includes(advertised.protocol) || advertised.username || advertised.password
      || advertised.search || advertised.hash || !advertised.pathname.startsWith('/devtools/browser')) {
      throw new Error('The browser engine advertised an invalid debugging path.');
    }
    if (runtime.capabilities.isolation === 'none' && advertised.host !== origin.host) {
      throw new Error('The browser engine advertised an endpoint outside its process.');
    }
    // Keep the sealed router authority and take only the browser-controlled path.
    const shipped = metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'User-Agent') : undefined;
    const defaultUserAgent = typeof shipped === 'string' && shipped.length > 0 && shipped.length <= 512 ? shipped : undefined;
    const websocket = new URL(advertised.pathname, origin);
    websocket.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
    const retained = profile ? originCdpProfile(profile) : undefined;
    const destroy = () => runtime.release(handle, 'destroy');
    async function lease(until: number): Promise<BrowserEngineConnection> {
      const gateway = await openCdpGateway(websocket, until, scripts, retained, profile?.keepContext === true, endpoint.headers);
      return {
        ...(defaultUserAgent ? { defaultUserAgent } : {}),
        useEndpoint: gateway.useEndpoint,
        ...(gateway.captureProfile ? { captureProfile: gateway.captureProfile } : {}),
        ...(profile?.keepContext ? { async park() {
          await gateway.close();
          return { async reopen(expiry: number) {
            if ((await runtime.observe(handle)).phase !== 'running') throw new BrowserEngineUnavailable(kind);
            return lease(expiry);
          }, close: destroy };
        } } : {}),
        async close() { try { await gateway.close(); } finally { await destroy(); } },
      };
    }
    return await lease(expiresAt);
  } catch (cause) {
    await runtime.release(handle, 'destroy');
    throw cause;
  }
}

async function digestExecutable(executable: string): Promise<`sha256:${string}`> {
  const digest = createHash('sha256');
  for await (const block of createReadStream(executable)) digest.update(block);
  return `sha256:${digest.digest('hex')}`;
}
