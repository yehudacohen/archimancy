/**
 * Shared runtime prelude snippets emitted into generated Node worker modules.
 * Keeping these helpers in one module prevents subtle drift across the
 * compiler's worker emitters.
 */

export const generatedStartupPhaseSource = (phase: string): string =>
  `try { globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]?.('${phase}'); } catch {}`;

export const generatedMainModuleEnteredSource = generatedStartupPhaseSource('main-module-entered');

/** Seconds a Kubernetes HTTP-serving pod waits in `preStop` before `SIGTERM` so EndpointSlice, kube-proxy, and Envoy drain routes cleanly. */
export const generatedHttpPreStopDrainSeconds = 8;

/** Termination grace period for Kubernetes HTTP-serving pods (`8s` preStop drain + in-flight request drain headroom). */
export const generatedHttpTerminationGracePeriodSeconds = 35;

/**
 * Default soft hostname topology spread so multi-replica Deployments (and
 * single-replica Deployments that later scale out) distribute across nodes
 * without blocking single-node clusters.
 */
export function generatedHostnameTopologySpreadConstraints(
  labels: Readonly<Record<string, string>>,
) {
  return [{
    maxSkew: 1,
    topologyKey: 'kubernetes.io/hostname' as const,
    whenUnsatisfiable: 'ScheduleAnyway' as const,
    labelSelector: { matchLabels: { ...labels } },
  }];
}

/**
 * Default preferred hostname `podAntiAffinity` paired with soft
 * `topologySpreadConstraints`. Soft `topologySpreadConstraints` alone can
 * co-locate replicas on a single node when utilization differs across nodes;
 * adding a weight-100 preferred anti-affinity rule strongly steers replicas
 * onto distinct nodes without blocking single-node clusters.
 */
export function generatedPreferredHostnamePodAntiAffinity(
  labels: Readonly<Record<string, string>>,
) {
  return {
    podAntiAffinity: {
      preferredDuringSchedulingIgnoredDuringExecution: [{
        weight: 100,
        podAffinityTerm: {
          labelSelector: { matchLabels: { ...labels } },
          topologyKey: 'kubernetes.io/hostname' as const,
        },
      }],
    },
  };
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function rewritePodAntiAffinityRuleSelectors(
  rules: unknown,
  labels: Readonly<Record<string, string>>,
  nestedTermKey: 'podAffinityTerm' | undefined,
): unknown {
  if (!Array.isArray(rules)) return rules;
  return rules.map((entry) => {
    if (!isPlainRecord(entry)) return entry;
    if (nestedTermKey) {
      const term = entry[nestedTermKey];
      if (!isPlainRecord(term)) return entry;
      return {
        ...entry,
        [nestedTermKey]: {
          ...term,
          labelSelector: { matchLabels: { ...labels } },
        },
      };
    }
    return {
      ...entry,
      labelSelector: { matchLabels: { ...labels } },
    };
  });
}

/**
 * Preserves any explicit caller `affinity.podAntiAffinity` untouched, merges
 * default preferred hostname `podAntiAffinity` alongside `nodeAffinity` /
 * `podAffinity` when missing, and optionally rewrites `podAntiAffinity` term
 * selectors to consolidated Deployment selector labels.
 */
export function withDefaultPreferredHostnamePodAntiAffinity(
  labels: Readonly<Record<string, string>>,
  existingAffinity?: unknown,
  options?: { readonly rewriteSelectors?: boolean },
): Record<string, unknown> {
  if (!isPlainRecord(existingAffinity)) {
    return generatedPreferredHostnamePodAntiAffinity(labels);
  }
  const existingAntiAffinity = existingAffinity.podAntiAffinity;
  if (existingAntiAffinity === undefined) {
    return {
      ...existingAffinity,
      ...generatedPreferredHostnamePodAntiAffinity(labels),
    };
  }
  if (!options?.rewriteSelectors || !isPlainRecord(existingAntiAffinity)) {
    return { ...existingAffinity };
  }
  return {
    ...existingAffinity,
    podAntiAffinity: {
      ...existingAntiAffinity,
      ...(existingAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution !== undefined
        ? {
            preferredDuringSchedulingIgnoredDuringExecution: rewritePodAntiAffinityRuleSelectors(
              existingAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution,
              labels,
              'podAffinityTerm',
            ),
          }
        : {}),
      ...(existingAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution !== undefined
        ? {
            requiredDuringSchedulingIgnoredDuringExecution: rewritePodAntiAffinityRuleSelectors(
              existingAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution,
              labels,
              undefined,
            ),
          }
        : {}),
    },
  };
}

/** Default HTTP keep-alive idle timeout (65s), strictly above common 60s load-balancer idle timeouts. */
export const generatedHttpKeepAliveTimeoutMs = 65_000;

/**
 * Emits Node `http.Server` keep-alive and headers timeout configuration so
 * reverse proxies with 60s idle connection pools (such as AWS ALB) do not
 * reuse sockets that Node closed at its 5s default.
 */
export function generatedHttpServerTimeoutsSource(serverVar = 'server'): string {
  return `(() => { const raw = Number((process.env.ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS ?? '').trim()); const keepAliveTimeoutMs = Number.isSafeInteger(raw) && raw > 0 ? raw : ${generatedHttpKeepAliveTimeoutMs}; ${serverVar}.keepAliveTimeout = keepAliveTimeoutMs; ${serverVar}.headersTimeout = Math.max(keepAliveTimeoutMs + 1_000, ${generatedHttpKeepAliveTimeoutMs + 1_000}); })();`;
}

/** Container `lifecycle.preStop` hook using `node` (present in every Archimancy runtime image, including minimal/distroless Node images). */
export const generatedHttpPreStopLifecycle = Object.freeze({
  preStop: Object.freeze({
    exec: Object.freeze({
      command: Object.freeze(['node', '-e', `setTimeout(() => {}, ${generatedHttpPreStopDrainSeconds * 1000})`]),
    }),
  }),
});

export const generatedListenerBoundSource = (serverVar = 'server'): string =>
  `${serverVar}.once('listening', () => { ${generatedStartupPhaseSource('listener-bound')} });`;

export function generatedRequiredEnvSourceFor(label = 'environment variable'): string {
  return `function requiredEnv(name) { const value = process.env[name]; if (!value) throw new Error('Missing required ${label} ' + name); return value; }`;
}

export const generatedRequiredEnvSource = generatedRequiredEnvSourceFor();

export function generatedRequiredIntegerEnvSource(style: 'sentence' | 'range' = 'range'): string {
  return style === 'sentence'
    ? "function requiredIntegerEnv(name, minimum, maximum) { const value = Number(requiredEnv(name)); if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(name + ' must be an integer between ' + minimum + ' and ' + maximum + '.'); return value; }"
    : "function requiredIntegerEnv(name, minimum, maximum) { const value = Number(requiredEnv(name)); if (!Number.isInteger(value) || value < minimum || value > maximum) throw new RangeError(name + ' must be ' + minimum + '..' + maximum); return value; }";
}

export const generatedAbortableSleepSource =
  "function abortableSleep(ms, signal) { if (signal.aborted) return Promise.resolve(); return new Promise((resolve) => { const timeout = setTimeout(done, ms); const abort = () => done(); function done() { clearTimeout(timeout); signal.removeEventListener('abort', abort); resolve(); } signal.addEventListener('abort', abort, { once: true }); }); }";

export function generatedSignalHandlersSource(
  handlerExpression: string,
  options: { readonly passSignal?: boolean; readonly wrapVoid?: boolean } = {},
): string {
  const { passSignal = false, wrapVoid = !passSignal } = options;
  const invoke = (signal: 'SIGTERM' | 'SIGINT') => {
    const call = passSignal ? `${handlerExpression}('${signal}')` : `${handlerExpression}()`;
    return wrapVoid ? `{ void ${call}; }` : call;
  };
  return `process.once('SIGTERM', () => ${invoke('SIGTERM')}); process.once('SIGINT', () => ${invoke('SIGINT')});`;
}

export function generatedCloseServerSource(
  serverVar = 'server',
  options: {
    readonly forceTimeoutMs?: number | string;
    readonly closeIdleConnections?: boolean;
    readonly ignoreNotRunning?: boolean;
    readonly closeAllConnectionsImmediately?: boolean;
    readonly onForceClose?: string;
    readonly rejectOnError?: boolean;
  } = {},
): string {
  const { forceTimeoutMs, closeIdleConnections = false, ignoreNotRunning = false, closeAllConnectionsImmediately = false, onForceClose, rejectOnError = ignoreNotRunning } = options;
  const errCheck = ignoreNotRunning ? "error && error.code !== 'ERR_SERVER_NOT_RUNNING'" : 'error';
  if (forceTimeoutMs !== undefined) {
    const forceAction = `${onForceClose ? `${onForceClose} ` : ''}${serverVar}.closeAllConnections?.();`;
    const idleStep = closeIdleConnections ? ` ${serverVar}.closeIdleConnections?.();` : '';
    const settled = rejectOnError ? `(error) => { clearTimeout(force); if (${errCheck}) reject(error); else resolve(); }` : '() => { clearTimeout(force); resolve(); }';
    return `await new Promise((resolve${rejectOnError ? ', reject' : ''}) => { const force = setTimeout(() => { ${forceAction} }, ${forceTimeoutMs}); force.unref?.();${idleStep} ${serverVar}.close(${settled}); });`;
  }
  const cb = rejectOnError ? `(error) => ${errCheck} ? reject(error) : resolve()` : 'resolve';
  return `await new Promise((resolve${rejectOnError ? ', reject' : ''}) => { ${serverVar}.close(${cb});${closeAllConnectionsImmediately ? ` ${serverVar}.closeAllConnections();` : ''} });`;
}

export function generatedShutdownSource(
  body: string,
  options: { readonly flagName?: string; readonly setNotReady?: boolean; readonly registerSignals?: boolean; readonly onSignalError?: 'ignore' | 'logAndExitCode' } = {},
): string {
  const { flagName = 'stopping', setNotReady = true, registerSignals = true, onSignalError = 'ignore' } = options;
  const header = `async function shutdown() { if (${flagName}) return; ${flagName} = true; ${setNotReady ? 'ready = false; ' : ''}${body} }`;
  if (!registerSignals) return header;
  if (onSignalError === 'logAndExitCode') {
    const invocation = 'void shutdown().catch((error) => { console.error(error); process.exitCode = 1; });';
    return `${header}\nprocess.once('SIGTERM', () => { ${invocation} }); process.once('SIGINT', () => { ${invocation} });`;
  }
  return `${header}\n${generatedSignalHandlersSource('shutdown')}`;
}

export function generatedListenHttpServerSource(options: {
  readonly serverVar?: string;
  readonly portExpression: string;
  readonly hostExpression?: string;
  readonly validatedPort?: { readonly variableName: string; readonly errorMessage: string };
  readonly beforeListen?: string;
}): string {
  const { serverVar = 'server', portExpression, hostExpression = "'0.0.0.0'", validatedPort, beforeListen } = options;
  const lines = validatedPort
    ? [`const ${validatedPort.variableName} = ${portExpression}; if (!Number.isInteger(${validatedPort.variableName}) || ${validatedPort.variableName} < 1 || ${validatedPort.variableName} > 65535) throw new Error(${JSON.stringify(validatedPort.errorMessage)});`]
    : [];
  lines.push(generatedHttpServerTimeoutsSource(serverVar));
  lines.push(generatedListenerBoundSource(serverVar));
  if (beforeListen) lines.push(beforeListen);
  lines.push(`${serverVar}.listen(${validatedPort ? validatedPort.variableName : portExpression}, ${hostExpression});`);
  return lines.join('\n');
}

export function generatedAwaitHttpServerListenSource(options: {
  readonly serverVar?: string;
  readonly portExpression: string;
  readonly hostExpression?: string;
  readonly cleanupErrorListener?: boolean;
}): string {
  const { serverVar = 'server', portExpression, hostExpression = "'127.0.0.1'", cleanupErrorListener = false } = options;
  return cleanupErrorListener
    ? `new Promise((resolve, reject) => { const failed = error => { ${serverVar}.off('error', failed); reject(error); }; ${serverVar}.once('error', failed); ${generatedHttpServerTimeoutsSource(serverVar)} ${generatedListenerBoundSource(serverVar)} ${serverVar}.listen(${portExpression}, ${hostExpression}, () => { ${serverVar}.off('error', failed); resolve(); }); })`
    : `new Promise((resolve, reject) => { ${serverVar}.once('error', reject); ${generatedHttpServerTimeoutsSource(serverVar)} ${generatedListenerBoundSource(serverVar)} ${serverVar}.listen(${portExpression}, ${hostExpression}, resolve); })`;
}

export function generatedHealthProbeBranchSource(options: {
  readonly requestVar?: string;
  readonly responseVar?: string;
  readonly pathExpression?: string;
  readonly livePath: '/live' | '/healthz';
  readonly readyPath: '/ready' | '/readyz';
  readonly methodFilter?: 'GET';
  readonly liveExpression?: string;
  readonly readyExpression: string;
  readonly bodyExpression: string;
  readonly preamble?: string;
}): string {
  const { requestVar = 'incoming', responseVar = 'outgoing', pathExpression = `${requestVar}.url`, livePath, readyPath, methodFilter, liveExpression = 'true', readyExpression, bodyExpression, preamble } = options;
  const pathCheck = `(${pathExpression} === '${livePath}' || ${pathExpression} === '${readyPath}')`;
  const cond = methodFilter ? `${requestVar}.method === '${methodFilter}' && ${pathCheck}` : pathCheck;
  return `if (${cond}) { ${preamble ? `${preamble} ` : ''}const ok = ${pathExpression} === '${livePath}' ? (${liveExpression}) : (${readyExpression}); ${responseVar}.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' }); ${responseVar}.end(JSON.stringify(${bodyExpression})); return; }`;
}

export function generatedHealthProbeServerSource(options: {
  readonly serverVar?: string;
  readonly mode: 'live-and-ready' | 'ready-only';
  readonly readyExpression: string;
  readonly bodyExpression: string;
  readonly preamble?: string;
  readonly rejectUnknownPaths?: boolean;
}): string {
  const { serverVar = 'server', mode, readyExpression, bodyExpression, preamble, rejectUnknownPaths = true } = options;
  const pre = preamble ? `${preamble} ` : '';
  if (mode === 'ready-only') {
    return `const ${serverVar} = createServer((request, response) => { if (request.url !== '/ready') { response.writeHead(404).end(); return; } ${pre}response.writeHead((${readyExpression}) ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify(${bodyExpression})); });`;
  }
  if (!rejectUnknownPaths) {
    return `const ${serverVar} = createServer((request, response) => { ${pre}const healthy = request.url === '/live' || (request.url === '/ready' && (${readyExpression})); response.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' }); response.end(JSON.stringify(${bodyExpression})); });`;
  }
  return `const ${serverVar} = createServer((request, response) => { const live = request.url === '/live'; if (!live && request.url !== '/ready') { response.writeHead(404); response.end(); return; } ${pre}const ok = live || (${readyExpression}); response.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' }); response.end(JSON.stringify(${bodyExpression})); });`;
}

/**
 * Starts `/live` and `/ready` on a dedicated probe thread
 * (`startApplicationEventLoopHealthProbe`), so a worker whose event loop is
 * busy is taken out of service instead of being killed by its liveness probe
 * and restarted into the same work. The result is bound to `serverVar`, whose
 * `close()` returns a promise.
 */
export function generatedEventLoopHealthProbeSource(options: {
  readonly serverVar?: string;
  readonly portExpression: string;
  readonly hostExpression?: string;
  readonly readyExpression: string;
  readonly errorMessage: string;
}): string {
  const { serverVar = 'server', portExpression, hostExpression = "'0.0.0.0'", readyExpression, errorMessage } = options;
  return [
    `const applicationListenPort = ${portExpression}; if (!Number.isInteger(applicationListenPort) || applicationListenPort < 1 || applicationListenPort > 65535) throw new Error(${JSON.stringify(errorMessage)});`,
    `const ${serverVar} = startApplicationEventLoopHealthProbe({ port: applicationListenPort, host: ${hostExpression}, ready: () => (${readyExpression}) });`,
    `${serverVar}.listening.then(() => { ${generatedStartupPhaseSource('listener-bound')} }, (error) => { process.nextTick(() => { throw error; }); });`,
  ].join('\n');
}

export function generatedWriteWebResponseSource(options: { readonly functionName?: string; readonly mode?: 'backpressure-reader' | 'async-iterable' } = {}): string {
  const { functionName = 'writeResponse', mode = 'backpressure-reader' } = options;
  return mode === 'async-iterable'
    ? `async function ${functionName}(outgoing, response) { outgoing.writeHead(response.status, Object.fromEntries(response.headers)); if (!response.body) { outgoing.end(); return; } for await (const chunk of response.body) outgoing.write(chunk); outgoing.end(); }`
    : `async function ${functionName}(outgoing, response) { outgoing.writeHead(response.status, Object.fromEntries(response.headers)); if (!response.body) { outgoing.end(); return; } const reader = response.body.getReader(); while (true) { const { done, value } = await reader.read(); if (done) break; if (!outgoing.write(Buffer.from(value))) await new Promise((resolve) => outgoing.once('drain', resolve)); } outgoing.end(); }`;
}

export function generatedBufferedWebRequestServerSource(options: {
  readonly serverVar?: string;
  readonly origin: string;
  readonly maximumBodyBytes: number;
  readonly handlerExpression: string;
  readonly errorResponse?: { readonly logLabel: string; readonly errorCode: string };
}): string {
  const { serverVar = 'server', origin, maximumBodyBytes, handlerExpression, errorResponse } = options;
  const core = `const body = incoming.method === 'GET' ? undefined : await new Promise((resolve, reject) => { const chunks = []; let size = 0; incoming.on('data', (chunk) => { size += chunk.length; if (size > ${maximumBodyBytes}) { reject(new Error('request_too_large')); incoming.destroy(); } else chunks.push(chunk); }); incoming.on('end', () => resolve(Buffer.concat(chunks))); incoming.on('error', reject); }); const request = new Request(${JSON.stringify(origin)} + (incoming.url || '/'), { method: incoming.method, headers: incoming.headers, ...(body ? { body, duplex: 'half' } : {}) }); const response = await (${handlerExpression})(request); outgoing.statusCode = response.status; response.headers.forEach((value, key) => outgoing.setHeader(key, value)); outgoing.end(Buffer.from(await response.arrayBuffer()));`;
  return errorResponse
    ? `const ${serverVar} = createServer(async (incoming, outgoing) => { try { ${core} } catch (error) { console.error(${JSON.stringify(errorResponse.logLabel)}, error); if (!outgoing.headersSent) outgoing.writeHead(500, { 'content-type': 'application/json' }); outgoing.end(JSON.stringify({ ok: false, error: ${JSON.stringify(errorResponse.errorCode)} })); } });`
    : `const ${serverVar} = createServer(async (incoming, outgoing) => { ${core} });`;
}
