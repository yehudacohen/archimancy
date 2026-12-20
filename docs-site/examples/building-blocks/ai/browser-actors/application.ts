import { type } from '@archimancy/archimancy';
import {
  type BrowserCdpSession,
  type BrowserClientAdapter,
  type BrowserEgressGrant,
  browserActor,
  recordBrowserNetwork,
} from '@archimancy/browser';
import { application, ReproEgress, ReproEngines, ReproHost } from './app.js';
import './environments.js'; // declares the profiles that bind the browser, before the actor is included

// One browser per ticket. The actor fences each lease, so a second caller cannot drive the same ticket's browser.
const reproBrowser = application.include(browserActor('tickets.repro-browser.v1', {
  actor: { key: type('string') },
  identity: application.serviceIdentity('repro-browser'),
  host: ReproHost,
  engines: ReproEngines,
  egress: ReproEgress,
}));

// The service owns the destination policy. Customers paste links, so only the inbox's own storefront is granted:
// its exact HTTPS host and port, for two minutes.
const reproducibleHosts = new Set(['shop.example.com']);

export function reproductionGrant(pageUrl: string): BrowserEgressGrant {
  const page = new URL(pageUrl);
  if (page.protocol !== 'https:' || !reproducibleHosts.has(page.hostname)) {
    throw new Error(`${page.origin} is not a page support may reproduce.`);
  }
  return {
    policy: 'support-repro.v1',
    expiresAt: Date.now() + 2 * 60_000,
    destinations: [{ hostname: page.hostname, port: Number(page.port || 443) }],
    authorize: ({ url }) => new URL(url).origin === page.origin,
  };
}

/** One page target, driven over the lease's CDP endpoint. */
export interface CdpPage {
  readonly session: BrowserCdpSession;
  navigate(url: string): Promise<void>;
}

// Records the page's own fetch and XHR calls while it loads, and keeps the ones that failed.
export async function recordFailedCalls(page: CdpPage, pageUrl: string) {
  const recorder = await recordBrowserNetwork(page.session, { redactParameters: ['token'] });
  await page.navigate(pageUrl);
  const { exchanges, dropped } = await recorder.stop();
  const failed = exchanges
    .filter(exchange => exchange.failed !== undefined || (exchange.status ?? 0) >= 400)
    .map(({ method, url, status, failed: error }) => ({ method, url, status: status ?? null, error: error ?? null }));
  return { failed, dropped };
}

// Reproduce the page a customer reported, in the ticket's browser, and return the calls that failed.
export async function reproduceReportedPage(input: { readonly ticketId: string; readonly pageUrl: string }) {
  return reproBrowser(input.ticketId).using(
    { protocol: 'cdp', egress: reproductionGrant(input.pageUrl) },
    cdpPage,
    page => recordFailedCalls(page, input.pageUrl),
  );
}

// A small CDP client. The lease's address works for one connection and only until the lease expires.
const cdpPage: BrowserClientAdapter<CdpPage> = {
  using: (lease, run) => lease.useEndpoint(async address => {
    const socket = new WebSocket(address);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('The browser lease could not connect.')), { once: true });
    });
    let nextId = 0;
    let sessionId: string | undefined;
    const listeners = new Map<string, Set<(params: unknown) => void>>();
    const replies = new Map<number, (reply: { result?: unknown; error?: unknown }) => void>();
    socket.addEventListener('message', message => {
      const data: unknown = JSON.parse(String(message.data));
      if (!data || typeof data !== 'object') return;
      const id: unknown = Reflect.get(data, 'id');
      const method: unknown = Reflect.get(data, 'method');
      if (typeof id === 'number') replies.get(id)?.({ result: Reflect.get(data, 'result'), error: Reflect.get(data, 'error') });
      else if (typeof method === 'string' && Reflect.get(data, 'sessionId') === sessionId) {
        for (const listener of listeners.get(method) ?? []) listener(Reflect.get(data, 'params'));
      }
    });
    const call = (method: string, params: object = {}, session?: string) => new Promise<unknown>((resolve, reject) => {
      const id = ++nextId;
      replies.set(id, reply => {
        replies.delete(id);
        if (reply.error) reject(new Error(`${method} was refused.`));
        else resolve(reply.result);
      });
      socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
    });
    const field = (value: unknown, name: string) => (value && typeof value === 'object' ? Reflect.get(value, name) : undefined);
    const on = (event: string, listener: (params: unknown) => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => { set.delete(listener); };
    };
    try {
      const target = await call('Target.createTarget', { url: 'about:blank' });
      const attached = await call('Target.attachToTarget', { targetId: field(target, 'targetId'), flatten: true });
      const page = field(attached, 'sessionId');
      if (typeof page !== 'string') throw new Error('The browser did not attach a page.');
      sessionId = page;
      await call('Page.enable', {}, page);
      return await run({
        session: { send: (method, params) => call(method, params ?? {}, page), on },
        async navigate(url) {
          const loaded = new Promise<void>(resolve => {
            const off = on('Page.loadEventFired', () => { off(); resolve(); });
            setTimeout(() => { off(); resolve(); }, 15_000);
          });
          await call('Page.navigate', { url }, page);
          await loaded;
          await new Promise(resolve => setTimeout(resolve, 1_000)); // let the page's own calls finish
        },
      });
    } finally {
      socket.close();
    }
  }),
};

export const composition = application.composition;
