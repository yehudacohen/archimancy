import { randomUUID } from 'node:crypto';

interface StoredCookie {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite?: 'Strict' | 'Lax' | 'None';
  readonly expires?: number;
}

interface OriginState {
  readonly cookies: readonly StoredCookie[];
  readonly storage: readonly (readonly [string, string])[];
}

type SendCommand = (method: string, params: object, sessionId?: string) => Promise<Record<string, unknown>>;

/** Retains one browser context's exact-origin cookies and local storage. */
export function originCdpProfile(profile: { readonly origin: string; readonly state?: Uint8Array; readonly keepContext?: true }) {
  const origin = new URL(profile.origin);
  const initial = profile.state ? parseState(profile.state) : undefined;
  let contextId: string | undefined;
  let targetId: string | undefined;
  const marker = `archimancy-restored-${randomUUID()}`;

  return () => {
    let sessionId: string | undefined;
    let contextGranted = false;
    let targetGranted = false;

    return {
      permits(method: string, params: unknown): boolean {
        if (method === 'Target.createBrowserContext') return !contextGranted;
        if (method === 'Target.createTarget') return !targetGranted && contextGranted && field(params, 'browserContextId') === contextId;
        if (method === 'Target.attachToTarget') return !sessionId && targetGranted && field(params, 'targetId') === targetId;
        if (method === 'Target.disposeBrowserContext') return contextGranted && field(params, 'browserContextId') === contextId;
        return true;
      },
      previousResult(method: string): object | undefined {
        if (!profile.keepContext) return undefined;
        if (method === 'Target.createBrowserContext' && contextId) {
          contextGranted = true;
          return { browserContextId: contextId };
        }
        if (method === 'Target.createTarget' && targetId) {
          targetGranted = true;
          return { targetId };
        }
        if (method === 'Target.disposeBrowserContext') return {};
        return undefined;
      },
      async attach(method: string, result: unknown, send: SendCommand) {
        if (method === 'Target.createBrowserContext') {
          contextId = requireId(result, 'browserContextId');
          if (initial?.cookies.length) {
            await send('Storage.setCookies', {
              browserContextId: contextId,
              cookies: initial.cookies.map(cookie => ({ ...cookie, url: profile.origin })),
            });
          }
          contextGranted = true;
        } else if (method === 'Target.createTarget') {
          targetId = requireId(result, 'targetId');
          targetGranted = true;
        } else if (method === 'Target.attachToTarget') {
          sessionId = requireId(result, 'sessionId');
          if (initial?.storage.length) {
            await send('Page.enable', {}, sessionId);
            await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
              if (location.origin !== ${JSON.stringify(profile.origin)} || sessionStorage.getItem(${JSON.stringify(marker)})) return;
              for (const [key, value] of ${JSON.stringify(initial.storage)}) localStorage.setItem(key, value);
              sessionStorage.setItem(${JSON.stringify(marker)}, '1');
            })()` }, sessionId);
          }
        }
      },
      async capture(send: SendCommand): Promise<Uint8Array> {
        if (!contextId || !sessionId) throw new Error('A browser profile needs its attached context.');
        const response = await send('Runtime.evaluate', {
          expression: `location.origin === ${JSON.stringify(profile.origin)} ? Object.entries(localStorage) : null`,
          returnByValue: true,
        }, sessionId);
        const storage = checkedStorage(field(response.result, 'value'));
        const values = await send('Storage.getCookies', { browserContextId: contextId });
        if (!Array.isArray(values.cookies)) throw new Error('The browser did not return its profile cookies.');
        const cookies: StoredCookie[] = [];
        for (const value of values.cookies) {
          const domain = field(value, 'domain');
          // A partitioned cookie must never become an unpartitioned credential.
          if (typeof domain !== 'string' || domain.replace(/^\./u, '') !== origin.hostname
            || field(value, 'partitionKey') !== undefined || field(value, 'partitionKeyOpaque') === true) continue;
          cookies.push(checkedCookie(value));
        }
        return Buffer.from(JSON.stringify({ cookies, storage }));
      },
    };
  };
}

function parseState(bytes: Uint8Array): OriginState {
  try {
    const value: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
    const cookies = field(value, 'cookies');
    if (!Array.isArray(cookies)) throw new Error('Missing cookies.');
    return { cookies: cookies.map(checkedCookie), storage: checkedStorage(field(value, 'storage')) };
  } catch {
    throw new Error('The browser profile format is invalid.');
  }
}

function field(value: unknown, name: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, name) : undefined;
}

function requireId(value: unknown, name: string): string {
  const id = field(value, name);
  if (typeof id !== 'string') throw new Error('The browser did not return a profile context handle.');
  return id;
}

function checkedStorage(items: unknown): OriginState['storage'] {
  if (!Array.isArray(items)) throw new Error('The browser is outside its authorized profile origin.');
  return items.map(entry => {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') {
      throw new Error('The browser profile storage entry is invalid.');
    }
    return [entry[0], entry[1]];
  });
}

function checkedCookie(cookie: unknown): StoredCookie {
  const name = field(cookie, 'name');
  const value = field(cookie, 'value');
  const path = field(cookie, 'path');
  const httpOnly = field(cookie, 'httpOnly');
  const secure = field(cookie, 'secure');
  const sameSite = field(cookie, 'sameSite');
  const expires = field(cookie, 'expires');
  if (typeof name !== 'string' || typeof value !== 'string' || typeof path !== 'string'
    || typeof httpOnly !== 'boolean' || typeof secure !== 'boolean') throw new Error('The browser profile cookie is invalid.');
  return { name, value, path, httpOnly, secure,
    ...(sameSite === 'Strict' || sameSite === 'Lax' || sameSite === 'None' ? { sameSite } : {}),
    ...(typeof expires === 'number' && Number.isFinite(expires) && expires > 0 ? { expires } : {}),
  };
}
