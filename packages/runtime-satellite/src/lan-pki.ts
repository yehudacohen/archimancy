import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';

/**
 * The X.509 pieces of the LAN certificate contract, on pkijs over WebCrypto:
 * the install's CSR, reading the one name a CSR asks for, and issuing a
 * certificate (used by the local test CA; the hub's issuer is an ACME CA).
 * Nothing here holds state or installs a global.
 */
const engine = new pkijs.CryptoEngine({ name: 'webcrypto', crypto: globalThis.crypto });
const oid = {
  commonName: '2.5.4.3',
  extensionRequest: '1.2.840.113549.1.9.14',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  nameConstraints: '2.5.29.30',
  subjectKeyIdentifier: '2.5.29.14',
  authorityKeyIdentifier: '2.5.29.35',
  serverAuth: '1.3.6.1.5.5.7.3.1',
} as const;
const dnsNameType = 2;
export const lanKeyAlgorithm = { name: 'ECDSA', namedCurve: 'P-256' } as const;

export function pem(label: string, der: ArrayBuffer): string {
  const base64 = Buffer.from(der).toString('base64').replace(/(.{64})/gu, '$1\n').replace(/\n$/u, '');
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`;
}

function der(label: string, text: string): ArrayBuffer {
  const match = new RegExp(`-----BEGIN ${label}-----([\\s\\S]+?)-----END ${label}-----`, 'u').exec(text);
  if (!match?.[1]) throw new TypeError(`No ${label} PEM block.`);
  const bytes = Buffer.from(match[1].replace(/\s+/gu, ''), 'base64');
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function distinguishedName(commonName: string): pkijs.RelativeDistinguishedNames {
  return new pkijs.RelativeDistinguishedNames({
    typesAndValues: [new pkijs.AttributeTypeAndValue({ type: oid.commonName, value: new asn1js.Utf8String({ value: commonName }) })],
  });
}

const extension = (extnID: string, critical: boolean, value: { toSchema(): asn1js.BaseBlock } | asn1js.BaseBlock) => new pkijs.Extension({
  extnID,
  critical,
  extnValue: ('toSchema' in value ? value.toSchema() : value).toBER(false),
});

const dnsNames = (names: readonly string[]) => new pkijs.GeneralNames({ names: names.map(value => new pkijs.GeneralName({ type: dnsNameType, value })) });

/** A PKCS #10 request naming exactly `name` (subject CN and the only DNS SAN), signed by `keys`. */
export async function lanCertificateSigningRequest(name: string, keys: CryptoKeyPair): Promise<string> {
  const request = new pkijs.CertificationRequest();
  request.subject = distinguishedName(name);
  await request.subjectPublicKeyInfo.importKey(keys.publicKey, engine);
  request.attributes = [new pkijs.Attribute({
    type: oid.extensionRequest,
    values: [new pkijs.Extensions({ extensions: [extension(oid.subjectAltName, false, dnsNames([name]))] }).toSchema()],
  })];
  await request.sign(keys.privateKey, 'SHA-256', engine);
  return pem('CERTIFICATE REQUEST', request.toSchema().toBER(false));
}

/** A verified CSR and the one DNS name it asks for; `undefined` when it isn't exactly that. */
export async function readLanCertificateSigningRequest(csr: string): Promise<{ readonly name: string; readonly request: pkijs.CertificationRequest } | undefined> {
  let request: pkijs.CertificationRequest;
  try {
    request = pkijs.CertificationRequest.fromBER(der('CERTIFICATE REQUEST', csr));
    if (!await request.verify(engine)) return undefined;
  } catch {
    return undefined;
  }
  const requested = (request.attributes ?? []).filter(attribute => attribute.type === oid.extensionRequest);
  if (requested.length !== 1 || requested[0]?.values.length !== 1) return undefined;
  const extensions = new pkijs.Extensions({ schema: requested[0].values[0] }).extensions.filter(entry => entry.extnID === oid.subjectAltName);
  if (extensions.length !== 1 || !extensions[0]) return undefined;
  const parsed = asn1js.fromBER(extensions[0].extnValue.getValue());
  if (parsed.offset === -1) return undefined;
  const names = new pkijs.GeneralNames({ schema: parsed.result }).names;
  if (names.length !== 1 || names[0]?.type !== dnsNameType || typeof names[0].value !== 'string') return undefined;
  const name = names[0].value.toLowerCase();
  const common = request.subject.typesAndValues.filter(entry => entry.type === oid.commonName).map(entry => String(entry.value.valueBlock.value).toLowerCase());
  if (common.length > 1 || (common.length === 1 && common[0] !== name)) return undefined;
  return { name, request };
}

/** A certificate authority: its certificate (PEM) and what signing with it needs. */
export interface LanCertificateAuthority {
  readonly pem: string;
  readonly certificate: pkijs.Certificate;
  readonly privateKey: CryptoKey;
  readonly keyIdentifier: ArrayBuffer;
}

async function keyIdentifier(certificate: pkijs.Certificate): Promise<ArrayBuffer> {
  return engine.digest({ name: 'SHA-1' }, certificate.subjectPublicKeyInfo.subjectPublicKey.valueBlock.valueHex);
}

function serialNumber(): asn1js.Integer {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // Positive and minimal in DER: the top bit clear, the first octet never zero (a leading zero octet is illegal padding).
  bytes[0] = ((bytes[0] ?? 0) & 0x7f) | 0x40;
  return new asn1js.Integer({ valueHex: bytes.buffer });
}

// KeyUsage bits are numbered from the most significant bit: digitalSignature 0, keyCertSign 5, cRLSign 6.
const keyUsage = (byte: number, unusedBits: number) => new asn1js.BitString({ valueHex: Uint8Array.of(byte).buffer, unusedBits });

/** A self-signed CA whose name constraint permits only DNS names under `permittedDomain`. */
export async function lanCertificateAuthority(input: { readonly commonName: string; readonly permittedDomain: string; readonly notBefore: Date; readonly notAfter: Date }): Promise<LanCertificateAuthority> {
  const keys = await crypto.subtle.generateKey(lanKeyAlgorithm, true, ['sign', 'verify']);
  const certificate = new pkijs.Certificate();
  certificate.version = 2;
  certificate.serialNumber = serialNumber();
  certificate.issuer = distinguishedName(input.commonName);
  certificate.subject = distinguishedName(input.commonName);
  certificate.notBefore.value = input.notBefore;
  certificate.notAfter.value = input.notAfter;
  await certificate.subjectPublicKeyInfo.importKey(keys.publicKey, engine);
  const identifier = await keyIdentifier(certificate);
  certificate.extensions = [
    extension(oid.basicConstraints, true, new pkijs.BasicConstraints({ cA: true, pathLenConstraint: 0 })),
    extension(oid.keyUsage, true, keyUsage(0x06, 1)),
    extension(oid.nameConstraints, true, new pkijs.NameConstraints({
      permittedSubtrees: [new pkijs.GeneralSubtree({ base: new pkijs.GeneralName({ type: dnsNameType, value: input.permittedDomain }) })],
    })),
    extension(oid.subjectKeyIdentifier, false, new asn1js.OctetString({ valueHex: identifier })),
  ];
  await certificate.sign(keys.privateKey, 'SHA-256', engine);
  return { pem: pem('CERTIFICATE', certificate.toSchema().toBER(false)), certificate, privateKey: keys.privateKey, keyIdentifier: identifier };
}

/** A TLS server certificate for `name`, for the key in `request`, signed by `authority`. */
export async function issueLanServerCertificate(authority: LanCertificateAuthority, input: { readonly name: string; readonly request: pkijs.CertificationRequest; readonly notBefore: Date; readonly notAfter: Date }): Promise<{ readonly pem: string; readonly notAfter: Date }> {
  const certificate = new pkijs.Certificate();
  certificate.version = 2;
  certificate.serialNumber = serialNumber();
  certificate.issuer = authority.certificate.subject;
  certificate.subject = distinguishedName(input.name);
  certificate.notBefore.value = input.notBefore;
  certificate.notAfter.value = input.notAfter;
  certificate.subjectPublicKeyInfo = input.request.subjectPublicKeyInfo;
  certificate.extensions = [
    extension(oid.basicConstraints, true, new pkijs.BasicConstraints({ cA: false })),
    extension(oid.keyUsage, true, keyUsage(0x80, 7)),
    extension(oid.extKeyUsage, false, new pkijs.ExtKeyUsage({ keyPurposes: [oid.serverAuth] })),
    extension(oid.subjectAltName, false, dnsNames([input.name])),
    extension(oid.authorityKeyIdentifier, false, new pkijs.AuthorityKeyIdentifier({ keyIdentifier: new asn1js.OctetString({ valueHex: authority.keyIdentifier }) })),
  ];
  await certificate.sign(authority.privateKey, 'SHA-256', engine);
  return { pem: pem('CERTIFICATE', certificate.toSchema().toBER(false)), notAfter: input.notAfter };
}
