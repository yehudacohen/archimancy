import { sha256Hex } from './serialization.js';

/**
 * A document published through a parameter store whose values are size-limited
 * (AWS SSM: 4 KB standard, 8 KB advanced). The document is split into ordered
 * parts stored as parameters under `<name>/parts/`, and the parameter `<name>`
 * holds a small pointer naming each part at an exact version plus the
 * document's digest. A pointer version therefore pins the exact document, and a
 * reader verifies the digest before using it, so a document of any size keeps
 * the identity a single parameter version gave it.
 */
export const applicationParameterDocumentApiVersion = 'archimancy.parameterDocument/v1';

/** The largest part, in UTF-8 bytes: SSM's standard-tier limit, so parts never need the advanced tier. */
export const applicationParameterDocumentPartBytes = 4096;

export interface ApplicationParameterDocumentPointer {
  readonly apiVersion: typeof applicationParameterDocumentApiVersion;
  /** `sha256:<hex>` of the whole document's UTF-8 text. */
  readonly digest: string;
  /** `<name>/parts/<index>:<version>`, in document order, indices from 1. */
  readonly parts: readonly string[];
}

/** Where a pointer at `name` keeps its parts. */
export function applicationParameterDocumentPartsPath(name: string): string {
  return `${name}/parts`;
}

export function digestApplicationParameterDocument(text: string): string {
  return `sha256:${sha256Hex(text)}`;
}

/** Splits text into parts of at most `maxBytes` UTF-8 bytes, never inside a character. */
export function splitApplicationParameterDocument(text: string, maxBytes = applicationParameterDocumentPartBytes): readonly string[] {
  if (text.length === 0) throw new Error('PARAMETER_DOCUMENT_EMPTY: a parameter document needs content.');
  if (!Number.isInteger(maxBytes) || maxBytes < 4) throw new Error('PARAMETER_DOCUMENT_PART_SIZE_INVALID: parts hold at least one character.');
  const parts: string[] = [];
  let current = '';
  let bytes = 0;
  for (const character of text) {
    const size = utf8Length(character);
    if (bytes + size > maxBytes) {
      parts.push(current);
      current = '';
      bytes = 0;
    }
    current += character;
    bytes += size;
  }
  parts.push(current);
  return parts;
}

export function renderApplicationParameterDocumentPointer(digest: string, parts: readonly string[]): string {
  const pointer: ApplicationParameterDocumentPointer = { apiVersion: applicationParameterDocumentApiVersion, digest, parts };
  return JSON.stringify(pointer);
}

/**
 * Resolves the value read from parameter `name` to the document it publishes.
 * A pointer's parts are read at their pinned versions through `readPart`
 * (which receives `<part name>:<version>`), joined, and accepted only when
 * they match the pointer's digest. A value that is not a pointer is a document
 * stored inline, as published before documents were split, and is returned
 * unchanged.
 */
export async function resolveApplicationParameterDocument(
  name: string,
  value: string,
  readPart: (selector: string) => Promise<string>,
): Promise<string> {
  const pointer = parsePointer(value);
  if (!pointer) return value;
  const base = applicationParameterDocumentPartsPath(name);
  pointer.parts.forEach((selector, index) => {
    const separator = selector.lastIndexOf(':');
    const partName = selector.slice(0, separator);
    const version = selector.slice(separator + 1);
    if (separator < 0 || partName !== `${base}/${index + 1}` || !/^[1-9]\d*$/u.test(version)) {
      throw new Error(`PARAMETER_DOCUMENT_INVALID: part ${index + 1} of ${name} must be ${base}/${index + 1}:<version>, not ${selector}.`);
    }
  });
  const parts = await Promise.all(pointer.parts.map(selector => readPart(selector)));
  const document = parts.join('');
  const digest = digestApplicationParameterDocument(document);
  if (digest !== pointer.digest) {
    throw new Error(`PARAMETER_DOCUMENT_DIGEST_MISMATCH: the parts of ${name} hash to ${digest}, but its pointer names ${pointer.digest}.`);
  }
  return document;
}

function parsePointer(value: string): ApplicationParameterDocumentPointer | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Reflect.get(parsed, 'apiVersion') !== applicationParameterDocumentApiVersion) return undefined;
  const digest = Reflect.get(parsed, 'digest');
  const parts = Reflect.get(parsed, 'parts');
  if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(digest)
    || !Array.isArray(parts) || parts.length === 0 || !parts.every((part): part is string => typeof part === 'string')) {
    throw new Error(`PARAMETER_DOCUMENT_INVALID: a ${applicationParameterDocumentApiVersion} pointer needs a sha256 digest and at least one part.`);
  }
  return { apiVersion: applicationParameterDocumentApiVersion, digest, parts };
}

function utf8Length(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}
