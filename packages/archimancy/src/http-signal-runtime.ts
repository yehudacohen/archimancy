// typecast-file-boundary: signed admission tokens and gateway responses are validated before they are restored to their signal-contract types.
import { type ApplicationAdmissionContextV1, type ApplicationRequestAdmission, canonicalJsonV1String, canonicalJsonV1Value, validateApplicationAdmissionContextV1 } from '@archimancy/core';
import { nodeKeyedDigestBase64Url } from '@archimancy/runtime/node-integrity';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';

/** One signal an HTTP route decides, and the gateway that keeps its requests. */
export interface ApplicationHttpSignalContract {
  /** The signal contract id, such as `tickets.approve-credit.v1`. */
  readonly id: string;
  /** The gateway that serves the signal; the signed admission names it. */
  readonly audience: string;
  /** The gateway's signal base URL; actions post to `<endpoint>/<contract>/<signal>/actions/<action>`. */
  readonly endpoint: string;
}

interface HttpSignalAdmission {
  readonly protocol: 'archimancy.http-signal/v1';
  readonly audience: string;
  readonly contract: string;
  readonly signal: string;
  readonly action: string;
  readonly inputBinding: string;
  readonly admission: ApplicationAdmissionContextV1;
}

const header = 'x-archimancy-http-signal';
const maximumLifetimeMs = 60_000;
const maximumRequestBytes = 1024 * 1024;

/**
 * A gateway refused a decision. `status` is 400 (the action input does not
 * match the signal), 403 (the decider may not take this action), 404 (no such
 * request) or 502; `code` names it for the route's response.
 */
export class ApplicationHttpSignalRejectedError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number) {
    const known = status === 400 || status === 403 || status === 404;
    super(known ? `The signal gateway refused the decision with HTTP ${status}.` : 'The signal gateway failed the decision.');
    this.name = 'ApplicationHttpSignalRejectedError';
    this.status = known ? status : 502;
    this.code = status === 400 ? 'signal_input_invalid' : status === 403 ? 'authorization_denied'
      : status === 404 ? 'signal_not_found' : 'signal_rejected';
  }
}

/**
 * Compiler-owned bridge for `signal.decide(...)` in an admitted handler: it
 * signs the handler's admission for one exact request, action and input, and
 * the gateway that keeps the signal decides it as that principal. The
 * decider is never part of the input.
 */
export function createApplicationHttpSignalRuntime(options: {
  readonly signals: readonly ApplicationHttpSignalContract[];
  readonly admissionSecret: string;
  readonly fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  readonly now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const request = options.fetch ?? globalThis.fetch;
  const signals = new Map(options.signals.map((signal) => {
    const endpoint = new URL(signal.endpoint);
    if (!signal.id || !signal.audience || !['http:', 'https:'].includes(endpoint.protocol)
      || endpoint.username || endpoint.password || endpoint.hash || endpoint.search) {
      throw new Error('archimancy-http-signal-contract-invalid');
    }
    return [signal.id, signal] as const;
  }));
  if (signals.size !== options.signals.length) throw new Error('archimancy-http-signal-contract-duplicate');
  return {
    async decide(
      contractId: string,
      signalId: string,
      action: string,
      input: object,
      decision: { readonly idempotencyKey?: string; readonly signal?: AbortSignal },
      source: ApplicationAdmissionContextV1,
    ): Promise<unknown> {
      const signal = signals.get(contractId);
      if (!signal) throw new Error(`archimancy-http-signal-undeclared: ${contractId}`);
      if (!signalId || !action || !input || typeof input !== 'object' || Array.isArray(input)) {
        throw new ApplicationHttpSignalRejectedError(400);
      }
      const issuedAt = now().getTime();
      const admission = validateApplicationAdmissionContextV1(source, { now: issuedAt });
      const expiresAt = Math.min(issuedAt + maximumLifetimeMs,
        admission.principal.expiresAt ? Date.parse(admission.principal.expiresAt) : Infinity,
        admission.deadline ? Date.parse(admission.deadline) : Infinity);
      if (expiresAt <= issuedAt) throw new Error('archimancy-http-signal-source-expired');
      const body = {
        input: canonicalJsonV1Value(input),
        ...(decision.idempotencyKey ? { idempotencyKey: decision.idempotencyKey } : {}),
      };
      const token = await codec(options.admissionSecret, issuedAt).sign({
        protocol: 'archimancy.http-signal/v1', audience: signal.audience, contract: contractId,
        signal: signalId, action, inputBinding: inputBinding(options.admissionSecret, body), admission,
      }, { issuedAt, expiresAt });
      const timeout = AbortSignal.timeout(expiresAt - issuedAt);
      const response = await request(applicationHttpSignalActionUrl(signal.endpoint, contractId, signalId, action), {
        method: 'POST',
        headers: { 'content-type': 'application/json', [header]: token },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: decision.signal ? AbortSignal.any([decision.signal, timeout]) : timeout,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ApplicationHttpSignalRejectedError(response.status);
      }
      const result: unknown = await response.json();
      const status = result && typeof result === 'object' ? Reflect.get(result, 'status') : undefined;
      if (status !== 'resolved' && status !== 'alreadyResolved') throw new ApplicationHttpSignalRejectedError(502);
      return result;
    },
  };
}

/** The gateway-local action path under a signal base URL. */
export function applicationHttpSignalActionUrl(endpoint: string, contractId: string, signalId: string, action: string): string {
  return `${endpoint.replace(/\/+$/u, '')}/${encodeURIComponent(contractId)}/${encodeURIComponent(signalId)}/actions/${encodeURIComponent(action)}`;
}

/**
 * Verifies a handler's signed decision at the gateway. Returns undefined when
 * the request carries none, so the gateway authenticates it as a public
 * caller; an invalid one fails closed. `allowedOperations` are the handler
 * operations compiled to decide this signal.
 */
export async function verifyApplicationHttpSignalAdmission(options: {
  readonly request: Request;
  readonly admissionSecret: string;
  readonly audience: string;
  readonly basePath: string;
  readonly allowedOperations: Readonly<Record<string, readonly string[]>>;
  readonly now?: Date;
}): Promise<ApplicationRequestAdmission | undefined> {
  const encoded = options.request.headers.get(header);
  if (encoded === null) return undefined;
  const now = (options.now ?? new Date()).getTime();
  const token = (await codec(options.admissionSecret, now).verify(encoded)).payload;
  const admission = validateApplicationAdmissionContextV1(token.admission, { now });
  const url = new URL(options.request.url);
  const base = options.basePath.replace(/\/+$/u, '');
  const segments = url.pathname.startsWith(`${base}/`) ? url.pathname.slice(base.length + 1).split('/') : [];
  const [contract, signal, actions, action] = segments.map((segment) => decodeURIComponent(segment));
  const presented = presentedDecision(await options.request.text());
  if (options.request.method !== 'POST' || segments.length !== 4 || actions !== 'actions'
    || token.audience !== options.audience || token.contract !== contract || token.signal !== signal || token.action !== action
    || !presented || token.inputBinding !== inputBinding(options.admissionSecret, presented)
    || !(options.allowedOperations[token.contract] ?? []).includes(admission.operation.id)) {
    throw new Error('archimancy-http-signal-admission-invalid');
  }
  return { principal: admission.principal, trustedContext: admission.trustedContext.values };
}

function presentedDecision(text: string): object | undefined {
  try {
    if (new TextEncoder().encode(text).byteLength > maximumRequestBytes) return undefined;
    const body: unknown = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
    const idempotencyKey: unknown = Reflect.get(body, 'idempotencyKey');
    return { input: canonicalJsonV1Value(Reflect.get(body, 'input')), ...(typeof idempotencyKey === 'string' && idempotencyKey ? { idempotencyKey } : {}) };
  } catch { return undefined; }
}

function codec(secret: string, now: number) {
  return createSignedEnvelopeCodec<HttpSignalAdmission>({
    purpose: 'archimancy.http-signal-admission/v1',
    keys: staticSignedEnvelopeKeyProvider({ current: { id: 'http-signal-current', key: signedEnvelopeUtf8Key(secret) } }),
    now: () => now, maximumLifetimeMs, maximumEncodedBytes: 64 * 1024,
    validatePayload(value) {
      if (!value || typeof value !== 'object' || Reflect.get(value, 'protocol') !== 'archimancy.http-signal/v1'
        || !['audience', 'contract', 'signal', 'action'].every((field) => {
          const text = Reflect.get(value, field);
          return typeof text === 'string' && text.length > 0;
        })
        || !/^[A-Za-z0-9_-]{43}$/u.test(String(Reflect.get(value, 'inputBinding')))) {
        throw new Error('archimancy-http-signal-token-invalid');
      }
      validateApplicationAdmissionContextV1(Reflect.get(value, 'admission'), { now });
      return value as unknown as HttpSignalAdmission;
    },
  });
}

function inputBinding(secret: string, body: object): string {
  return nodeKeyedDigestBase64Url({
    key: secret,
    purpose: 'archimancy.http-signal-admission.input/v1',
    value: canonicalJsonV1String(body),
  });
}
