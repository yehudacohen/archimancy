export const DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const NITRO_NODE_SERVER_ENTRY_PATTERN = /\/presets\/node\/runtime\/node-(?:server|cluster)\.mjs$/u;
export const NITRO_NODE_SERVER_PRESETS: ReadonlySet<string> = new Set(['node', 'node-server', 'node-cluster']);

export interface NitroNodeHttpKeepAlivePluginOptions {
  /** Invoked whenever a Nitro Node server entry is patched (or already patched). */
  readonly onPatched?: (entryId: string) => void;
}

export function injectNitroNodeKeepAliveTimeouts(code: string): string | null {
  const match = /\bconst\s+server\s*=\s*serve\s*\(/u.exec(code);
  if (!match) return null;
  let index = match.index + match[0].length;
  let depth = 1;
  while (index < code.length && depth > 0) {
    const ch = code[index];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    index += 1;
  }
  if (depth !== 0) return null;
  if (code[index] === ';') index += 1;
  const snippet = [
    '(() => {',
    "  const raw = Number((process.env.ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS ?? '').trim());",
    `  const keepAliveTimeoutMs = Number.isSafeInteger(raw) && raw > 0 ? raw : ${DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS};`,
    '  const nodeServer = server?.node?.server;',
    "  if (nodeServer && typeof nodeServer === 'object') {",
    '    nodeServer.keepAliveTimeout = keepAliveTimeoutMs;',
    `    nodeServer.headersTimeout = Math.max(keepAliveTimeoutMs + 1_000, ${DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS + 1_000});`,
    '  }',
    '})();',
  ].join('\n');
  return `${code.slice(0, index)}\n${snippet}\n${code.slice(index)}`;
}

function failKeepAlivePatch(context: unknown, message: string): never {
  if (
    context !== null
    && typeof context === 'object'
    && 'error' in context
    && typeof context.error === 'function'
  ) {
    context.error(message);
  }
  throw new Error(message);
}

/**
 * Verifies that a Nitro build targeting a Node server preset actually patched
 * its `node-server` or `node-cluster` entry with keep-alive and header timeouts.
 * Non-Node presets (such as `cloudflare-pages`, `bun`, or `vercel`) are ignored.
 */
export function verifyNitroNodeKeepAlivePatched(preset: string | undefined, patched: boolean): void {
  if (preset && NITRO_NODE_SERVER_PRESETS.has(preset) && !patched) {
    throw new Error(
      `NITRO_KEEPALIVE_ENTRY_NOT_MATCHED: Nitro built with Node preset "${preset}" but no node-server/node-cluster entry was patched with keepAliveTimeout/headersTimeout. Update @archimancy/tanstack-start's nitro-keepalive entry pattern to match the installed Nitro runtime.`,
    );
  }
}

/**
 * Rollup/Rolldown plugin for Nitro's `node-server` and `node-cluster` entries
 * that configures Node `http.Server` keep-alive (`65s` default, configurable via
 * `ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS`) and `headersTimeout` strictly above
 * common `60s` reverse-proxy/ALB idle timeouts.
 *
 * Fails closed if a matched Nitro Node server entry no longer contains the
 * expected `const server = serve(...)` call so upstream Nitro drift cannot
 * silently revert builds back to Node's 5s default.
 */
export function nitroNodeHttpKeepAlivePlugin(options: NitroNodeHttpKeepAlivePluginOptions = {}) {
  return {
    name: '@archimancy/tanstack-start-node-keepalive',
    transform(this: unknown, code: string, id: string) {
      const normalizedId = id.replaceAll('\\', '/');
      const cleanId = normalizedId.split('?')[0] ?? normalizedId;
      if (!NITRO_NODE_SERVER_ENTRY_PATTERN.test(cleanId)) return null;
      if (code.includes('ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS') && code.includes('keepAliveTimeout')) {
        options.onPatched?.(cleanId);
        return null;
      }
      const updated = injectNitroNodeKeepAliveTimeouts(code);
      if (updated === null) {
        failKeepAlivePatch(
          this,
          `NITRO_KEEPALIVE_PATCH_FAILED: could not locate "const server = serve(...)" in Nitro Node server entry "${cleanId}". Update @archimancy/tanstack-start's nitro-keepalive transform to match the installed Nitro runtime.`,
        );
      }
      options.onPatched?.(cleanId);
      return { code: updated, map: null };
    },
  };
}

/**
 * Creates a paired Rollup/Rolldown plugin and Nitro lifecycle hooks so builds
 * fail closed both when a matched Node entry drifts internally and when a Node
 * preset completes without matching any `node-server`/`node-cluster` entry.
 */
export function createNitroNodeHttpKeepAliveIntegration() {
  let patched = false;
  let observedPreset: string | undefined;
  return {
    plugin: nitroNodeHttpKeepAlivePlugin({
      onPatched: () => {
        patched = true;
      },
    }),
    hooks: {
      'build:before'(nitroInstance?: { readonly options?: { readonly preset?: string } }) {
        patched = false;
        observedPreset = nitroInstance?.options?.preset;
      },
      compiled(nitroInstance?: { readonly options?: { readonly preset?: string } }) {
        verifyNitroNodeKeepAlivePatched(nitroInstance?.options?.preset ?? observedPreset, patched);
      },
    },
    isPatched: () => patched,
  };
}
