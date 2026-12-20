// Internal lexical splitter for large JavaScript bundles in parse-only preflight.
// Splits only at proven top-level statement boundaries so each chunk can be
// parsed with bounded V8 heap; callers still check parseDiagnostics on every
// chunk and fall back to full-file parsing if any chunk has diagnostics.

export interface TopLevelSourceChunk {
  readonly start: number;
  readonly end: number;
}

const regexAfterKeywords = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await',
  'in', 'instanceof', 'of', 'new', 'else', 'do', 'export', 'default',
]);

const controlParenKeywords = new Set(['if', 'while', 'for', 'with']);

const safeStatementStartKeywords = new Set([
  'var', 'let', 'const', 'function', 'async', 'class', 'export', 'import',
  'if', 'for', 'while', 'switch', 'try', 'throw', 'return', 'break',
  'continue', 'debugger', 'do',
]);

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    || code === 95 || code === 36 || code >= 128;
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function peekNextKeyword(source: string, index: number): string | undefined {
  let cursor = index;
  const length = source.length;
  while (cursor < length) {
    const code = source.charCodeAt(cursor);
    if (isWhitespace(code)) { cursor++; continue; }
    if (code === 47 && cursor + 1 < length) {
      const next = source.charCodeAt(cursor + 1);
      if (next === 47) {
        cursor += 2;
        while (cursor < length && source.charCodeAt(cursor) !== 10 && source.charCodeAt(cursor) !== 13) cursor++;
        continue;
      }
      if (next === 42) {
        cursor += 2;
        while (cursor + 1 < length && !(source.charCodeAt(cursor) === 42 && source.charCodeAt(cursor + 1) === 47)) cursor++;
        if (cursor + 1 >= length) return undefined;
        cursor += 2;
        continue;
      }
    }
    break;
  }
  if (cursor >= length || !isIdentStart(source.charCodeAt(cursor))) return undefined;
  const start = cursor;
  cursor++;
  while (cursor < length && isIdentPart(source.charCodeAt(cursor))) cursor++;
  return source.slice(start, cursor);
}

/** Split canonical JavaScript into contiguous top-level statement chunks of at
 * least `targetChunkBytes`. Returns `undefined` if lexical nesting is unbalanced
 * or ambiguous so the caller fails closed to full-file parsing. */
export function splitTopLevelJavaScriptChunks(source: string, targetChunkBytes: number): readonly TopLevelSourceChunk[] | undefined {
  if (source.length <= targetChunkBytes || targetChunkBytes < 1) {
    return [{ start: 0, end: source.length }];
  }
  const chunks: TopLevelSourceChunk[] = [];
  const length = source.length;
  let chunkStart = 0;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  // Each entry is the braceDepth when entering a template `${` interpolation.
  const templateBraceStack: number[] = [];
  // Tracks whether the corresponding `(` belongs to if/while/for/with so its
  // matching `)` allows a following regex literal.
  const parenIsControl: boolean[] = [];
  let expectRegex = true;
  let lastWord = '';
  let afterDot = false;
  let cursor = 0;

  const maybeSplit = (boundaryEnd: number) => {
    if (braceDepth !== 0 || parenDepth !== 0 || bracketDepth !== 0 || templateBraceStack.length !== 0) return;
    if (boundaryEnd - chunkStart >= targetChunkBytes && boundaryEnd < length) {
      chunks.push({ start: chunkStart, end: boundaryEnd });
      chunkStart = boundaryEnd;
    }
  };

  while (cursor < length) {
    const code = source.charCodeAt(cursor);
    if (isWhitespace(code)) { cursor++; continue; }

    // Comments or regex literal or division operator.
    if (code === 47) { // '/'
      const next = cursor + 1 < length ? source.charCodeAt(cursor + 1) : -1;
      if (next === 47) { // line comment
        cursor += 2;
        while (cursor < length && source.charCodeAt(cursor) !== 10 && source.charCodeAt(cursor) !== 13) cursor++;
        continue;
      }
      if (next === 42) { // block comment
        cursor += 2;
        let closed = false;
        while (cursor + 1 < length) {
          if (source.charCodeAt(cursor) === 42 && source.charCodeAt(cursor + 1) === 47) {
            cursor += 2; closed = true; break;
          }
          cursor++;
        }
        if (!closed) return undefined;
        continue;
      }
      if (expectRegex) {
        cursor++;
        let inClass = false;
        let closed = false;
        while (cursor < length) {
          const ch = source.charCodeAt(cursor);
          if (ch === 92) { cursor += 2; continue; } // escape
          if (ch === 10 || ch === 13) return undefined;
          if (inClass) {
            if (ch === 93) inClass = false;
          } else if (ch === 91) {
            inClass = true;
          } else if (ch === 47) {
            cursor++; closed = true; break;
          }
          cursor++;
        }
        if (!closed) return undefined;
        while (cursor < length && isIdentPart(source.charCodeAt(cursor))) cursor++;
        expectRegex = false; lastWord = ''; afterDot = false;
        continue;
      }
      // Division or /=
      cursor += next === 61 ? 2 : 1;
      expectRegex = true; lastWord = ''; afterDot = false;
      continue;
    }

    // String literals
    if (code === 39 || code === 34) { // ' or "
      const quote = code;
      cursor++;
      let closed = false;
      while (cursor < length) {
        const ch = source.charCodeAt(cursor);
        if (ch === 92) { cursor += 2; continue; }
        if (ch === quote) { cursor++; closed = true; break; }
        cursor++;
      }
      if (!closed) return undefined;
      expectRegex = false; lastWord = ''; afterDot = false;
      continue;
    }

    // Template literal start
    if (code === 96) { // `
      cursor++;
      let closed = false;
      while (cursor < length) {
        const ch = source.charCodeAt(cursor);
        if (ch === 92) { cursor += 2; continue; }
        if (ch === 36 && cursor + 1 < length && source.charCodeAt(cursor + 1) === 123) { // ${
          templateBraceStack.push(braceDepth);
          braceDepth++;
          cursor += 2;
          expectRegex = true; lastWord = ''; afterDot = false;
          closed = true;
          break;
        }
        if (ch === 96) {
          cursor++;
          expectRegex = false; lastWord = ''; afterDot = false;
          closed = true;
          break;
        }
        cursor++;
      }
      if (!closed) return undefined;
      continue;
    }

    // Identifiers and keywords (also handles \u escapes conservatively by returning undefined on escaped keyword ambiguity if needed)
    if (isIdentStart(code) || code === 92) {
      if (code === 92) return undefined; // Escaped identifier: fall back to full-file parser.
      const start = cursor;
      cursor++;
      while (cursor < length && isIdentPart(source.charCodeAt(cursor))) cursor++;
      const word = source.slice(start, cursor);
      if (afterDot) {
        expectRegex = false;
        lastWord = '';
      } else {
        expectRegex = regexAfterKeywords.has(word);
        lastWord = word;
      }
      afterDot = false;
      continue;
    }

    // Numbers
    if (code >= 48 && code <= 57) {
      cursor++;
      while (cursor < length) {
        const ch = source.charCodeAt(cursor);
        if (isIdentPart(ch) || ch === 46) { cursor++; continue; }
        if ((ch === 43 || ch === 45) && (source.charCodeAt(cursor - 1) === 101 || source.charCodeAt(cursor - 1) === 69)) {
          cursor++; continue;
        }
        break;
      }
      expectRegex = false; lastWord = ''; afterDot = false;
      continue;
    }

    // Grouping delimiters
    if (code === 123) { // {
      braceDepth++; cursor++; expectRegex = true; lastWord = ''; afterDot = false;
      continue;
    }
    if (code === 125) { // }
      braceDepth--;
      if (braceDepth < 0) return undefined;
      cursor++;
      // Resuming a template literal after `${ ... }`
      if (templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === braceDepth) {
        templateBraceStack.pop();
        let closed = false;
        while (cursor < length) {
          const ch = source.charCodeAt(cursor);
          if (ch === 92) { cursor += 2; continue; }
          if (ch === 36 && cursor + 1 < length && source.charCodeAt(cursor + 1) === 123) {
            templateBraceStack.push(braceDepth);
            braceDepth++;
            cursor += 2;
            expectRegex = true; lastWord = ''; afterDot = false;
            closed = true;
            break;
          }
          if (ch === 96) {
            cursor++;
            expectRegex = false; lastWord = ''; afterDot = false;
            closed = true;
            break;
          }
          cursor++;
        }
        if (!closed) return undefined;
        continue;
      }
      expectRegex = true; lastWord = ''; afterDot = false;
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && templateBraceStack.length === 0
        && cursor - chunkStart >= targetChunkBytes) {
        const nextWord = peekNextKeyword(source, cursor);
        if (nextWord && safeStatementStartKeywords.has(nextWord)) maybeSplit(cursor);
      }
      continue;
    }
    if (code === 40) { // (
      parenIsControl.push(controlParenKeywords.has(lastWord));
      parenDepth++; cursor++; expectRegex = true; lastWord = ''; afterDot = false;
      continue;
    }
    if (code === 41) { // )
      parenDepth--;
      if (parenDepth < 0) return undefined;
      const wasControl = parenIsControl.pop() === true;
      cursor++; expectRegex = wasControl; lastWord = ''; afterDot = false;
      continue;
    }
    if (code === 91) { // [
      bracketDepth++; cursor++; expectRegex = true; lastWord = ''; afterDot = false;
      continue;
    }
    if (code === 93) { // ]
      bracketDepth--;
      if (bracketDepth < 0) return undefined;
      cursor++; expectRegex = false; lastWord = ''; afterDot = false;
      continue;
    }

    // Semicolon: cleanest top-level split point!
    if (code === 59) { // ;
      cursor++; expectRegex = true; lastWord = ''; afterDot = false;
      maybeSplit(cursor);
      continue;
    }

    // Dot / optional chaining
    if (code === 46) { // .
      if (cursor + 2 < length && source.charCodeAt(cursor + 1) === 46 && source.charCodeAt(cursor + 2) === 46) {
        cursor += 3; expectRegex = true; lastWord = ''; afterDot = false;
      } else {
        cursor++; expectRegex = false; lastWord = ''; afterDot = true;
      }
      continue;
    }

    // ++ and -- preserve postfix vs prefix conservatively; after ++/-- treat as value unless followed by regex (rare; safe because parseDiagnostics verifies every chunk)
    if ((code === 43 && cursor + 1 < length && source.charCodeAt(cursor + 1) === 43)
      || (code === 45 && cursor + 1 < length && source.charCodeAt(cursor + 1) === 45)) {
      cursor += 2;
      // If we weren't expecting a regex (postfix `x++`), `/` is division; if we were (prefix `++x`), next is operand.
      lastWord = ''; afterDot = false;
      continue;
    }

    // Optional chaining `?.`
    if (code === 63 && cursor + 1 < length && source.charCodeAt(cursor + 1) === 46
      && !(cursor + 2 < length && source.charCodeAt(cursor + 2) >= 48 && source.charCodeAt(cursor + 2) <= 57)) {
      cursor += 2; expectRegex = false; lastWord = ''; afterDot = true;
      continue;
    }

    // Other operators/punctuation
    cursor++; expectRegex = true; lastWord = ''; afterDot = false;
  }

  if (braceDepth !== 0 || parenDepth !== 0 || bracketDepth !== 0 || templateBraceStack.length !== 0) {
    return undefined;
  }
  if (chunkStart < length) chunks.push({ start: chunkStart, end: length });
  return chunks;
}
