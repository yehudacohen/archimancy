import { visit } from 'jsonc-parser';
import { readBoundedHttpRequestText } from '@archimancy/runtime/http-body';

const maximumJsonDepth = 128;
type GatewayJsonError = 'invalid_json' | 'request_too_large';
type GatewayJsonResult = { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: GatewayJsonError };

/** @internal One unambiguous wire meaning, before object/schema/admission callbacks. */
export function parseUnambiguousGatewayJson(text: string): unknown {
  const objects: Set<string>[] = [];
  let depth = 0;
  const invalid = (): never => { throw new SyntaxError('Invalid gateway JSON.'); };
  const begin = () => { if (++depth > maximumJsonDepth) invalid(); };
  visit(text, {
    onObjectBegin() { begin(); objects.push(new Set()); },
    onObjectProperty(name) {
      const names = objects.at(-1);
      if (!names || names.has(name)) return invalid();
      names.add(name);
    },
    onObjectEnd() { objects.pop(); depth -= 1; },
    onArrayBegin: begin,
    onArrayEnd() { depth -= 1; },
    onError: invalid,
  }, { disallowComments: true, allowTrailingComma: false, allowEmptyContent: false });
  if (depth !== 0 || objects.length !== 0) invalid();
  // Keep ECMAScript JSON value/prototype semantics; the visitor is used only
  // for syntax, depth and decoded-name checks, not object materialization.
  return JSON.parse(text);
}

export function assertGatewayJsonBudget(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError('Gateway maxRequestBytes must be a positive safe integer.');
  }
}

/**
 * @internal Bound bytes while reading, not after Request.text has buffered an
 * arbitrarily large body. Invalid UTF-8, syntax and duplicate decoded names are
 * rejected without disclosing payload/property names. Transport deadlines stay
 * transport-owned; its AbortSignal interrupts a pending read.
 */
export async function readBoundedGatewayJson(request: Request, maxBytes: number): Promise<GatewayJsonResult> {
  assertGatewayJsonBudget(maxBytes);
  const result = await readBoundedHttpRequestText(request, maxBytes);
  if (!result.ok) return { ok: false, error: result.error === 'request_too_large' ? 'request_too_large' : 'invalid_json' };
  if (request.signal.aborted) return { ok: false, error: 'invalid_json' };
  try {
    return { ok: true, value: parseUnambiguousGatewayJson(result.text) };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}

export async function readBoundedGatewayJsonObject(request: Request, maxBytes: number): Promise<
  { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: GatewayJsonError }
> {
  const result = await readBoundedGatewayJson(request, maxBytes);
  if (!result.ok) return result;
  if (!isJsonObject(result.value)) return { ok: false, error: 'invalid_json' };
  return { ok: true, value: result.value };
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
