export const DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const NITRO_NODE_SERVER_ENTRY_PATTERN = /\/presets\/node\/runtime\/node-(?:server|cluster)\.mjs$/u;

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
    "  const raw = Number.parseInt(process.env.ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS ?? '', 10);",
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

/**
 * Rollup/Rolldown plugin for Nitro's `node-server` and `node-cluster` entries
 * that configures Node `http.Server` keep-alive (`65s` default, configurable via
 * `ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS`) and `headersTimeout` strictly above
 * common `60s` reverse-proxy/ALB idle timeouts.
 */
export function nitroNodeHttpKeepAlivePlugin() {
  return {
    name: '@archimancy/tanstack-start-node-keepalive',
    transform(code: string, id: string) {
      if (!NITRO_NODE_SERVER_ENTRY_PATTERN.test(id.replaceAll('\\', '/'))) return null;
      const updated = injectNitroNodeKeepAliveTimeouts(code);
      return updated === null ? null : { code: updated, map: null };
    },
  };
}
