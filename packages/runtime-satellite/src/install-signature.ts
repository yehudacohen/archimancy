import { createHash, type KeyObject, sign, timingSafeEqual, verify } from 'node:crypto';

/**
 * HTTP Message Signatures (RFC 9421) with the install key (design 3.6.1).
 * The signature covers the method, the path and query, the body digest
 * (RFC 9530 `content-digest`), the install certificate header, and, in its
 * parameters, the hub-issued nonce, the send time (`created`) and the install
 * (`keyid`). Algorithm: `ed25519`.
 */
export const satelliteSignatureLabel = 'sat';
export const satelliteSignatureTag = 'archimancy-satellite';
export const satelliteCertificateHeader = 'archimancy-install-certificate';
/** Every hub response carries a fresh nonce for the next request. */
export const satelliteNextNonceHeader = 'archimancy-next-nonce';

const coveredComponents = ['@method', '@path', '@query', 'content-digest', satelliteCertificateHeader] as const;

export interface SatelliteSignedRequest {
  readonly method: string;
  /** Path and query. */
  readonly path: string;
  readonly body: Uint8Array;
}

/** The headers a satellite adds to a request. */
export function signSatelliteRequest(request: SatelliteSignedRequest, signer: {
  readonly install: string;
  readonly certificate: string;
  readonly privateKey: KeyObject;
  readonly nonce?: string;
  readonly now: Date;
}): Readonly<Record<string, string>> {
  const headers: Record<string, string> = {
    'content-digest': contentDigest(request.body),
    [satelliteCertificateHeader]: signer.certificate,
  };
  const parameters = signatureParameters({
    created: Math.floor(signer.now.getTime() / 1_000),
    keyid: signer.install,
    ...(signer.nonce ? { nonce: signer.nonce } : {}),
  });
  const base = signatureBase(request, headers, parameters);
  const signature = sign(null, Buffer.from(base, 'utf8'), signer.privateKey).toString('base64');
  return Object.freeze({
    ...headers,
    'signature-input': `${satelliteSignatureLabel}=${parameters}`,
    signature: `${satelliteSignatureLabel}=:${signature}:`,
  });
}

export type SatelliteSignatureCheck =
  | { readonly ok: true; readonly install: string; readonly createdAt: string; readonly nonce?: string }
  | { readonly ok: false; readonly code: 'missing' | 'invalid'; readonly reason: string };

/** Verifies the signature of a request with the install's public key. */
export function verifySatelliteRequestSignature(
  request: SatelliteSignedRequest & { readonly headers: Readonly<Record<string, string>> },
  publicKey: KeyObject,
): SatelliteSignatureCheck {
  const header = (name: string) => headerValue(request.headers, name);
  const input = header('signature-input');
  const signatureField = header('signature');
  const digest = header('content-digest');
  if (!input || !signatureField || !digest || !header(satelliteCertificateHeader)) return { ok: false, code: 'missing', reason: 'signature headers missing' };
  const parsed = parseSignatureInput(input);
  if (!parsed) return { ok: false, code: 'missing', reason: 'signature does not cover the required components' };
  const signatureMatch = new RegExp(`^${satelliteSignatureLabel}=:([A-Za-z0-9+/=]+):$`, 'u').exec(signatureField.trim());
  if (!signatureMatch) return { ok: false, code: 'invalid', reason: 'malformed signature' };
  const expectedDigest = Buffer.from(contentDigest(request.body));
  const presentedDigest = Buffer.from(digest.trim());
  if (expectedDigest.length !== presentedDigest.length || !timingSafeEqual(expectedDigest, presentedDigest)) {
    return { ok: false, code: 'invalid', reason: 'body does not match content-digest' };
  }
  const base = signatureBase(request, request.headers, parsed.parameters);
  if (!verify(null, Buffer.from(base, 'utf8'), publicKey, Buffer.from(signatureMatch[1] ?? '', 'base64'))) {
    return { ok: false, code: 'invalid', reason: 'signature does not verify' };
  }
  return {
    ok: true,
    install: parsed.keyid,
    createdAt: new Date(parsed.created * 1_000).toISOString(),
    ...(parsed.nonce ? { nonce: parsed.nonce } : {}),
  };
}

export function contentDigest(body: Uint8Array): string {
  return `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;
}

export function headerValue(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === wanted) return value;
  return undefined;
}

function signatureParameters(values: { readonly created: number; readonly keyid: string; readonly nonce?: string }): string {
  for (const value of [values.keyid, values.nonce ?? '']) {
    if (!/^[A-Za-z0-9._:-]*$/u.test(value)) throw new Error('Signature parameters are restricted to token characters.');
  }
  const components = coveredComponents.map(component => `"${component}"`).join(' ');
  return `(${components});created=${values.created};keyid="${values.keyid}";alg="ed25519"${values.nonce ? `;nonce="${values.nonce}"` : ''};tag="${satelliteSignatureTag}"`;
}

function parseSignatureInput(field: string): { readonly parameters: string; readonly created: number; readonly keyid: string; readonly nonce?: string } | undefined {
  const prefix = `${satelliteSignatureLabel}=`;
  const value = field.trim();
  if (!value.startsWith(prefix)) return undefined;
  const parameters = value.slice(prefix.length);
  const match = /^\(([^)]*)\);created=(\d+);keyid="([A-Za-z0-9._:-]+)";alg="ed25519"(?:;nonce="([A-Za-z0-9._:-]+)")?;tag="([^"]+)"$/u.exec(parameters);
  if (!match) return undefined;
  const [, components, created, keyid, nonce, tag] = match;
  if (tag !== satelliteSignatureTag || components !== coveredComponents.map(component => `"${component}"`).join(' ')) return undefined;
  // The parameters are re-serialized exactly, so the base is what was signed.
  const normalized = signatureParameters({ created: Number(created), keyid: keyid ?? '', ...(nonce ? { nonce } : {}) });
  if (normalized !== parameters) return undefined;
  return { parameters, created: Number(created), keyid: keyid ?? '', ...(nonce ? { nonce } : {}) };
}

/** RFC 9421 section 2.5. */
function signatureBase(request: SatelliteSignedRequest, headers: Readonly<Record<string, string>>, parameters: string): string {
  const query = request.path.indexOf('?');
  const path = query === -1 ? request.path : request.path.slice(0, query);
  const lines = [
    `"@method": ${request.method.toUpperCase()}`,
    `"@path": ${path || '/'}`,
    `"@query": ${query === -1 ? '?' : request.path.slice(query)}`,
    `"content-digest": ${(headerValue(headers, 'content-digest') ?? '').trim()}`,
    `"${satelliteCertificateHeader}": ${(headerValue(headers, satelliteCertificateHeader) ?? '').trim()}`,
    `"@signature-params": ${parameters}`,
  ];
  return lines.join('\n');
}
