import { isProxy } from 'node:util/types';
import type { ArtifactWitnessBound } from './artifact-witness-bound.js';

/** Private, lossless DATA encoding. IDs are local to one table, never proof. */
export const resolutionFrameFormat = 'artifact-resolution-frame/v1';
export interface ArtifactResolutionEncoding { readonly format: typeof resolutionFrameFormat; readonly strings: readonly string[]; }
export interface EncodedResolutionRow { readonly query: string; readonly outcome: string; }
export interface EncodedResolutionFrames { readonly encoding: ArtifactResolutionEncoding; readonly rows: readonly EncodedResolutionRow[]; }
type Tape = readonly string[];
type Cell = Readonly<{ participant: string; outcome: Tape }>;
type Frame = Readonly<{ query: Tape; cells: ReadonlyMap<string, Cell>; logicalBytes: number; wireBytes: number }>;
type Recorded = { readonly kind: 'stored' | 'unchanged' | 'changed' | 'invalid' } | { readonly kind: 'bound'; readonly bound: ArtifactWitnessBound };
const maximumBytes = 16 * 1024 * 1024, maximumText = 16384, maximumStrings = 65536;
const prefix = '["artifact-resolution-frame/v1",';
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const bytes = (value: string) => Buffer.byteLength(value);
const id = (index: number) => index.toString(16).padStart(4, '0');
const emptyBytes = bytes(JSON.stringify({ format: resolutionFrameFormat, strings: [], resolutions: [] }));

// Preserve the ORIGINAL quoted lexeme, including escaping/whitespace outside
// it. No JSON normalization, path normalization, hash or semantic omission.
function pieces(value: string): readonly Readonly<{ value: string; intern: boolean }>[] {
  const result: { value: string; intern: boolean }[] = []; let literal = 0;
  for (let start = 0; start < value.length; start++) {
    if (value[start] !== '"') continue;
    let end = start + 1;
    for (; end < value.length; end++) {
      if (value[end] === '\\') { end++; continue; }
      if (value[end] === '"') break;
    }
    if (end >= value.length) break;
    const lexeme = value.slice(start, end + 1);
    if (bytes(lexeme) >= 16) {
      result.push({ value: value.slice(literal, start), intern: false }, { value: lexeme, intern: true }); literal = end + 1;
    }
    start = end;
  }
  result.push({ value: value.slice(literal), intern: false }); return result;
}
function expand(tape: Tape, strings: readonly string[]): string {
  return tape.map((value, index) => index % 2 ? strings[Number.parseInt(value, 16)] ?? '' : value).join('');
}
function row(query: Tape, cells: ReadonlyMap<string, Cell>): EncodedResolutionRow {
  return { query: JSON.stringify([resolutionFrameFormat, query]),
    outcome: JSON.stringify([...cells.values()].sort((a,b) => compare(a.participant,b.participant)).map(cell => [cell.participant,cell.outcome])) };
}

/** Two independent tables are used by discovery: shared frames and native
 * outcomes. Each charges its own dictionary, encoded rows, IDs and structure
 * BEFORE retention. 4 MiB is an encoded-metadata ceiling, not a heap ceiling. */
export class ArtifactResolutionFrameStore {
  private readonly strings: string[] = [];
  private readonly dictionary = new Map<string, string>();
  private readonly frames = new Map<string, Frame>();
  private metadataBytes = emptyBytes;
  private cached: EncodedResolutionFrames | undefined;
  constructor(private readonly mode: 'frame' | 'native' = 'frame') {}
  get size(): number { return this.frames.size; }
  observation() { return Object.freeze({ metadataBytes: this.metadataBytes, dictionaryEntries: this.strings.length, frames: this.frames.size }); }
  private queryKey(query: string): string | undefined {
    const tape: string[] = [];
    for (const piece of pieces(query)) {
      const value = piece.intern ? this.dictionary.get(piece.value) : piece.value;
      if (value === undefined) return; tape.push(value);
    }
    return JSON.stringify(tape);
  }
  has(query: string): boolean { const key = this.queryKey(query); return key !== undefined && this.frames.has(key); }
  record(query: string, participant: string, outcome: string): Recorded {
    if (bytes(query) > maximumText || bytes(participant) > 512 || bytes(outcome) > maximumText) return { kind: 'invalid' };
    const priorKey = this.queryKey(query), prior = priorKey === undefined ? undefined : this.frames.get(priorKey);
    const priorId = this.dictionary.get(participant), previous = priorId === undefined ? undefined : prior?.cells.get(priorId);
    if (previous) return { kind: expand(previous.outcome,this.strings) === outcome ? 'unchanged' : 'changed' };
    const bound = (limit: ArtifactWitnessBound['limit'], observed: number, incoming: number, maximum: number): Recorded => ({ kind: 'bound', bound: { limit,observed,incoming,maximum } });
    if (!prior && this.frames.size >= 16384) return bound(this.mode === 'native' ? 'native-resolution-count' : 'session-count',this.frames.size,1,16384);
    if ((prior?.cells.size ?? 0) >= (this.mode === 'native' ? 1 : 16)) return bound('resolution-frame-parts',prior?.cells.size ?? 0,1,this.mode === 'native' ? 1 : 16);
    const logical = [...(prior?.cells.values() ?? [])].map(cell => [this.strings[Number.parseInt(cell.participant,16)] ?? '',expand(cell.outcome,this.strings)]);
    logical.push([participant,outcome]); logical.sort((a,b) => compare(a[0] ?? '',b[0] ?? ''));
    const logicalBytes = this.mode === 'native' ? bytes(outcome) : bytes(JSON.stringify(logical));
    if (logicalBytes > maximumText) return bound(this.mode === 'native' ? 'native-resolution-outcome-bytes' : 'resolution-frame-bytes',0,logicalBytes,maximumText);
    const additions: string[] = [], staged = new Map<string,string>();
    const intern = (value: string) => {
      const found = this.dictionary.get(value) ?? staged.get(value); if (found !== undefined) return found;
      const reference = id(this.strings.length + additions.length); additions.push(value); staged.set(value,reference); return reference;
    };
    const encode = (value: string): Tape => pieces(value).map(piece => piece.intern ? intern(piece.value) : piece.value);
    const queryTape = prior?.query ?? encode(query), participantId = intern(participant), outcomeTape = encode(outcome);
    if (this.strings.length + additions.length > maximumStrings) return bound(this.mode === 'native' ? 'native-resolution-dictionary-count' : 'resolution-frame-dictionary-count',this.strings.length,additions.length,maximumStrings);
    const cells = new Map(prior?.cells); cells.set(participantId,{ participant:participantId,outcome:outcomeTape });
    const encoded = row(queryTape,cells), wireBytes = bytes(JSON.stringify(encoded));
    const dictionaryGrowth = additions.reduce((total,value,index) => total + bytes(JSON.stringify(value)) + (this.strings.length + index ? 1 : 0),0);
    const incoming = dictionaryGrowth + wireBytes - (prior?.wireBytes ?? 0) + (!prior && this.frames.size ? 1 : 0);
    if (this.metadataBytes + incoming > maximumBytes) return bound(this.mode === 'native' ? 'native-resolution-metadata-bytes' : 'resolution-frame-metadata-bytes',this.metadataBytes,incoming,maximumBytes);
    // No fallible callback/await occurs between complete preflight and commit.
    for (const value of additions) { this.dictionary.set(value,id(this.strings.length)); this.strings.push(value); }
    this.frames.set(JSON.stringify(queryTape),{ query:queryTape,cells,logicalBytes,wireBytes });
    this.metadataBytes += incoming; this.cached = undefined; return { kind:'stored' };
  }
  snapshot(): EncodedResolutionFrames {
    if (this.cached) return this.cached;
    const strings = [...this.strings].sort(compare), canonical = new Map(strings.map((value,index) => [value,id(index)]));
    const remap = (reference: string) => canonical.get(this.strings[Number.parseInt(reference,16)] ?? '') ?? '';
    const tape = (value: Tape) => value.map((part,index) => index % 2 ? remap(part) : part);
    const rows = [...this.frames.values()].map(frame => {
      const cells = new Map([...frame.cells.values()].map(cell => { const participant=remap(cell.participant); return [participant,{ participant,outcome:tape(cell.outcome) }]; }));
      return Object.freeze(row(tape(frame.query),cells));
    }).sort((a,b) => compare(a.query,b.query));
    this.cached = Object.freeze({ encoding:Object.freeze({ format:resolutionFrameFormat,strings:Object.freeze(strings) }),rows:Object.freeze(rows) });
    return this.cached;
  }
}

/** Bounded single-row expansion only. Production snapshot comparison keeps
 * compact DATA: never expand all 16,384 rows into a second full graph. */
export function decodeArtifactResolutionFrame(value: EncodedResolutionRow, encoding: ArtifactResolutionEncoding): Readonly<{query:string;parts:readonly (readonly [string,string])[]}> | undefined {
  try {
    if (!value.query.startsWith(prefix) || bytes(value.query) > 131072 || bytes(value.outcome) > 131072
      || encoding.format !== resolutionFrameFormat || encoding.strings.length > maximumStrings) return;
    const reference = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{4}$/.test(value) && Number.parseInt(value,16) < encoding.strings.length;
    const decode = (value: unknown): string | undefined => {
      if (!Array.isArray(value) || value.length % 2 !== 1 || value.length > 16385) return;
      let result = '', expandedBytes = 0;
      for (let index=0;index<value.length;index++) {
        const piece: unknown=value[index]; if (typeof piece !== 'string' || (index % 2 && !reference(piece))) return;
        const text = index % 2 ? encoding.strings[Number.parseInt(piece,16)] : piece;
        if (text === undefined) return; expandedBytes += bytes(text);
        if (expandedBytes > maximumText) return; result += text;
      }
      return result;
    };
    const queryValue: unknown=JSON.parse(value.query), cells: unknown=JSON.parse(value.outcome);
    if (!Array.isArray(queryValue) || queryValue.length !== 2 || queryValue[0] !== resolutionFrameFormat || !Array.isArray(cells) || cells.length < 1 || cells.length > 16) return;
    const query=decode(queryValue[1]); if (query === undefined) return;
    const parts: [string,string][]=[];
    for (const cell of cells) {
      if (!Array.isArray(cell) || cell.length !== 2 || !reference(cell[0])) return;
      const participant=encoding.strings[Number.parseInt(cell[0],16)], outcome=decode(cell[1]);
      if (participant === undefined || bytes(participant) > 512 || outcome === undefined || parts.some(row => row[0] === participant)) return;
      parts.push([participant,outcome]);
    }
    if (bytes(JSON.stringify(parts)) > maximumText) return;
    return Object.freeze({ query,parts:Object.freeze(parts.map(part => Object.freeze(part))) });
  } catch { return; }
}

/** Reconstruct one bounded row at a time and require exact canonical encoding.
 * This rejects unused/missing dictionary words, invalid refs and unknown tags. */
export function validArtifactResolutionFrames(rows: readonly EncodedResolutionRow[], encoding: ArtifactResolutionEncoding | undefined): boolean {
  try {
    if (rows.length > 16384) return false;
    if (rows.some(row => row.query.startsWith('[\"artifact-resolution-frame/') && !row.query.startsWith(prefix))) return false;
    const framed=rows.filter(row => row.query.startsWith(prefix));
    if (!encoding) return framed.length === 0;
    if (encoding.format !== resolutionFrameFormat || Object.keys(encoding).sort().join(',') !== 'format,strings'
      || !Array.isArray(encoding.strings) || !framed.length || framed.length > 16384 || encoding.strings.length > maximumStrings) return false;
    let total=emptyBytes;
    for (const [index,value] of encoding.strings.entries()) {
      if (typeof value !== 'string' || bytes(value) > maximumText || (index > 0 && compare(encoding.strings[index-1] ?? '',value) >= 0)) return false;
      total += bytes(JSON.stringify(value)) + (index ? 1 : 0); if (total > maximumBytes) return false;
    }
    for (const [index,value] of framed.entries()) {
      if (bytes(value.query) > 131072 || bytes(value.outcome) > 131072) return false;
      total += bytes(JSON.stringify(value)) + (index ? 1 : 0); if (total > maximumBytes) return false;
    }
    const store=new ArtifactResolutionFrameStore();
    for (const value of framed) {
      const decoded=decodeArtifactResolutionFrame(value,encoding); if (!decoded) return false;
      for (const [participant,outcome] of decoded.parts) if (store.record(decoded.query,participant,outcome).kind !== 'stored') return false;
    }
    const expected=store.snapshot();
    return JSON.stringify(expected.encoding) === JSON.stringify(encoding)
      && JSON.stringify(expected.rows) === JSON.stringify([...framed].sort((a,b) => compare(a.query,b.query)));
  } catch { return false; }
}

/** Store-returned DATA is checked before copying. No iterable, accessor or
 * proxy can run while owning the pre-await dictionary snapshot. */
export function copyArtifactResolutionEncoding(value: unknown): ArtifactResolutionEncoding | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || isProxy(value)
    || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) throw Error('RESOLUTION_ENCODING_INVALID');
  const data = (object: object,key: string) => {
    const descriptor=Object.getOwnPropertyDescriptor(object,key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor,'value')) throw Error('RESOLUTION_ENCODING_INVALID');
    return descriptor.value;
  };
  if (data(value,'format') !== resolutionFrameFormat) throw Error('RESOLUTION_ENCODING_INVALID');
  const source: unknown=data(value,'strings');
  if (!Array.isArray(source) || isProxy(source) || source.length > maximumStrings) throw Error('RESOLUTION_ENCODING_INVALID');
  const strings: string[]=[]; let total=emptyBytes;
  for (let index=0;index<source.length;index++) {
    const word: unknown=data(source,String(index));
    if (typeof word !== 'string' || word.length > maximumText || bytes(word) > maximumText
      || (index > 0 && compare(strings[index-1] ?? '',word) >= 0)) throw Error('RESOLUTION_ENCODING_INVALID');
    total += bytes(JSON.stringify(word)) + (index ? 1 : 0);
    if (total > maximumBytes) throw Error('RESOLUTION_ENCODING_INVALID'); strings.push(word);
  }
  return Object.freeze({format:resolutionFrameFormat,strings:Object.freeze(strings)});
}
