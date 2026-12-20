/**
 * Neutrality checks for metadata-driven products: product code interprets
 * admitted definitions and never names the kinds, categories, vendors or
 * sources those definitions describe. A product lists the terms (usually read
 * from its own definitions) and runs this over its source files in its build.
 */

/**
 * Every word of `text`: each identifier whole and split at `-`, `_`, `.` and
 * camelCase boundaries, lowercased, with accents removed (`Café` is `cafe`).
 */
export function neutralityWords(text: string): ReadonlySet<string> {
  const out = new Set<string>();
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '');
  for (const identifier of plain.match(/[A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z0-9]+)*/gu) ?? []) {
    out.add(identifier.toLowerCase());
    for (const part of identifier.split(/[-_.]/u)) {
      out.add(part.toLowerCase());
      for (const piece of part.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+/gu) ?? []) out.add(piece.toLowerCase());
    }
  }
  return out;
}

export interface NeutralityFinding {
  readonly file: string;
  readonly line: number;
  readonly term: string;
}

/**
 * Lines of `files` that name one of `terms` (compared case-insensitively, as
 * whole words or identifier parts). A line that must name one, such as a field
 * of another system's contract, says so with `neutrality-ignore`.
 */
export function findNamedTerms(files: readonly { readonly path: string; readonly text: string }[], terms: readonly string[]): readonly NeutralityFinding[] {
  const wanted = new Set(terms.map(term => term.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()).filter(Boolean));
  const findings: NeutralityFinding[] = [];
  for (const { path, text } of files) {
    text.split('\n').forEach((line, index) => {
      if (line.includes('neutrality-ignore')) return;
      for (const word of neutralityWords(line)) if (wanted.has(word)) findings.push({ file: path, line: index + 1, term: word });
    });
  }
  return findings;
}
