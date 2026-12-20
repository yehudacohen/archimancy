import { boundFetch } from './bound-fetch.js';
import type { ApplicationCommandProgress, ApplicationCommandSubmission, ApplicationCommandTransport } from './protocol.js';

export interface HttpApplicationCommandTransportOptions {
  readonly baseUrl?: string;
  readonly credentials?: RequestCredentials;
  readonly headers?: Readonly<Record<string, string>> | (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>);
  readonly fetch?: typeof globalThis.fetch;
  readonly maxResponseBytes?: number;
}

// typecast-boundary: bounded JSON responses are validated against the versioned command protocol before exposure to callers.
export function createHttpApplicationCommandTransport(options: HttpApplicationCommandTransportOptions = {}): ApplicationCommandTransport {
  const request = boundFetch(options.fetch);
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
  const maxResponseBytes = options.maxResponseBytes ?? 256 * 1024;
  const send = async (command: string, operation: 'submit' | 'execute' | 'progress' | 'reconcile', body: unknown, signal?: AbortSignal): Promise<ApplicationCommandProgress> => {
    const response = await request(`${baseUrl}/commands/${encodeURIComponent(command)}/${operation}`, { method: 'POST', credentials: options.credentials ?? 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json', ...await resolvedHeaders(options.headers) }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
    if (!response.ok) throw await responseError(response, `Command ${operation} for ${command} failed`, maxResponseBytes);
    const progress = JSON.parse(await boundedText(response, maxResponseBytes)) as ApplicationCommandProgress;
    validateProgress(progress, command);
    return progress;
  };
  return {
    async submit(command, input, requestOptions) {
      const progress = await send(command, 'submit', { input, commandId: requestOptions.commandId, idempotencyKey: requestOptions.idempotencyKey, ...(requestOptions.expectedRevision ? { expectedRevision: requestOptions.expectedRevision } : {}) }, requestOptions.signal);
      if (progress.transport !== 'acknowledged' || !progress.progressCursor || (progress.durableResult !== 'pending' && progress.durableResult !== 'unknown')) throw new Error(`Command submission for ${command} violates the Archimancy command protocol.`);
      return progress as ApplicationCommandSubmission;
    },
    async execute(command, input, requestOptions) {
      const progress = await send(
        command,
        'execute',
        {
          input,
          commandId: requestOptions.commandId,
          idempotencyKey: requestOptions.idempotencyKey,
          ...(requestOptions.expectedRevision ? { expectedRevision: requestOptions.expectedRevision } : {}),
          ...(requestOptions.waitMs !== undefined ? { waitMs: requestOptions.waitMs } : {}),
        },
        requestOptions.signal,
      );
      if (progress.transport !== 'acknowledged' || !progress.progressCursor) {
        throw new Error(`Command execution for ${command} violates the Archimancy command protocol.`);
      }
      return progress;
    },
    progress(command, cursor, requestOptions = {}) { return send(command, 'progress', { cursor }, requestOptions.signal); },
    reconcile(command, identity, requestOptions = {}) { return send(command, 'reconcile', identity, requestOptions.signal); },
  };
}

function validateProgress(progress: ApplicationCommandProgress, command: string): void {
  if (progress.protocol !== 'archimancy.command/v1alpha1' || progress.command !== command || !progress.commandId || !progress.correlationId || !['idle', 'submitting', 'acknowledged', 'failed'].includes(progress.transport) || !['unknown', 'pending', 'succeeded', 'rejected', 'failed'].includes(progress.durableResult)) throw new Error(`Command response for ${command} violates the Archimancy command protocol.`);
  if (progress.durableResult === 'rejected' && !progress.rejection) throw new Error(`Rejected command response for ${command} omits its declared rejection.`);
  if (progress.durableResult === 'failed' && !safeTerminalFailure(progress.failure)) throw new Error(`Failed command response for ${command} omits its safe terminal failure.`);
}

function safeTerminalFailure(failure: ApplicationCommandProgress['failure']): boolean {
  if (failure?.code === 'processing_failed' || failure?.code === 'authorization_denied') return true;
  return failure?.code === 'database_refused' && typeof failure.refusal === 'object' && failure.refusal !== null
    && typeof failure.refusal.reason === 'string' && typeof failure.refusal.sqlState === 'string';
}

async function resolvedHeaders(headers: HttpApplicationCommandTransportOptions['headers']): Promise<Readonly<Record<string, string>>> { if (!headers) return {}; return typeof headers === 'function' ? headers() : headers; }
async function boundedText(response: Response, maxBytes: number): Promise<string> { const text = await response.text(); if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error(`HTTP response exceeded the ${maxBytes}-byte Archimancy command-client limit.`); return text; }
async function responseError(response: Response, prefix: string, maxBytes: number): Promise<Error> { const text = await boundedText(response, Math.min(maxBytes, 16 * 1024)).catch(() => 'response body exceeded diagnostic limit'); return new Error(`${prefix}: HTTP ${response.status}${text ? `: ${text}` : ''}`); }
