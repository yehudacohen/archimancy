import { posix, relative, sep } from 'node:path';

export interface ArchimancyStudioVitePluginOptions {
  /** Explicit dev-mode switch. Even when `true`, the plugin is strictly disabled during production builds (`command !== 'serve'`). */
  readonly enabled?: boolean;
  /** Loopback `@archimancy/dev` daemon origin proxied for `/__studio`, `/v1/studio`, and `/v1/events`. Defaults to `ARCHIMANCY_DEV_PORTAL_ORIGIN` or `http://127.0.0.1:4388`. */
  readonly daemonOrigin?: string;
  /** Workspace root used to normalize `data-archimancy-source` to clean repo-relative POSIX paths. */
  readonly rootDir?: string;
  /** HTML attribute stamped onto JSX elements during `serve`. Defaults to `data-archimancy-source`. */
  readonly attributeName?: string;
  /** Whether to inject `/__studio/overlay.js` into dev HTML responses. Defaults to `true`. */
  readonly injectOverlay?: boolean;
  /** Script path injected into dev HTML responses. Defaults to `/__studio/overlay.js`. */
  readonly overlayScriptPath?: string;
  /** File extensions eligible for JSX source stamping. Defaults to `['.tsx', '.jsx']`. */
  readonly extensions?: readonly string[];
}

export interface StudioViteProxyTarget {
  readonly target: string;
  readonly changeOrigin: boolean;
}

export interface StudioVitePlugin {
  readonly name: 'archimancy:studio-dev-source-map';
  readonly apply: 'serve';
  readonly enforce: 'pre';
  config(
    userConfig?: { readonly root?: string },
    env?: { readonly command?: string; readonly mode?: string },
  ): {
    readonly server?: {
      readonly proxy: Readonly<Record<string, StudioViteProxyTarget>>;
    };
  };
  configResolved(config: { readonly command?: string; readonly root?: string }): void;
  transform(
    code: string,
    id: string,
  ): { readonly code: string; readonly map: null } | null;
  transformIndexHtml(html: string): string;
}

export interface StampJsxSourceLocationsOptions {
  readonly attributeName?: string;
}

const DEFAULT_DAEMON_ORIGIN = 'http://127.0.0.1:4388';
const DEFAULT_ATTRIBUTE_NAME = 'data-archimancy-source';
const DEFAULT_OVERLAY_SCRIPT_PATH = '/__studio/overlay.js';
const DEFAULT_EXTENSIONS = Object.freeze(['.tsx', '.jsx']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function validateLoopbackDaemonOrigin(rawOrigin: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new Error(`STUDIO_VITE_DAEMON_ORIGIN_INVALID: Invalid daemonOrigin URL ${JSON.stringify(rawOrigin)}.`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `STUDIO_VITE_DAEMON_ORIGIN_NON_LOOPBACK: @archimancy/studio/vite proxy target must be loopback (127.0.0.1, localhost, or [::1]); received ${JSON.stringify(rawOrigin)}.`,
    );
  }
  return parsed.origin;
}

function normalizeRelativePosixPath(filePath: string, rootDir: string): string {
  const cleanId = filePath.split('?')[0]?.split('#')[0] ?? filePath;
  const rel = rootDir ? relative(rootDir, cleanId) : cleanId;
  const normalized = rel.split(sep).join(posix.sep).replace(/^\.\//u, '');
  return normalized.length > 0 ? normalized : cleanId.split(sep).join(posix.sep);
}

function shouldTransformFile(id: string, extensions: readonly string[]): boolean {
  const clean = id.split('?')[0]?.split('#')[0] ?? id;
  if (clean.includes('/node_modules/') || clean.includes('\\node_modules\\')) return false;
  return extensions.some((ext) => clean.endsWith(ext));
}

function isIdentifierStart(ch: string): boolean {
  return /[A-Za-z_$]/u.test(ch);
}

function isIdentifierPart(ch: string): boolean {
  return /[A-Za-z0-9_$.-]/u.test(ch);
}

function previousNonWhitespaceChar(source: string, index: number): string {
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = source[i];
    if (ch && !/\s/u.test(ch)) return ch;
  }
  return '';
}

function isLikelyJsxContext(source: string, ltIndex: number): boolean {
  const prev = previousNonWhitespaceChar(source, ltIndex);
  if (prev === '') return true;
  if ('(=,:?[&|!{>;\n'.includes(prev)) return true;
  if (prev === ')') return false;
  // Handle `return <div` or `yield <div` or `await <div` or `case <div`
  let end = ltIndex - 1;
  while (end >= 0 && /\s/u.test(source[end] ?? '')) end -= 1;
  let start = end;
  while (start >= 0 && /[A-Za-z0-9_$]/u.test(source[start] ?? '')) start -= 1;
  const word = source.slice(start + 1, end + 1);
  return word === 'return' || word === 'yield' || word === 'await' || word === 'case' || word === 'default';
}

function computeLineStarts(source: string): readonly number[] {
  const starts: number[] = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function lineAndColumnAt(lineStarts: readonly number[], offset: number): { readonly line: number; readonly column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const start = lineStarts[mid] ?? 0;
    const next = lineStarts[mid + 1] ?? Number.POSITIVE_INFINITY;
    if (offset >= start && offset < next) {
      return { line: mid + 1, column: offset - start + 1 };
    }
    if (offset < start) high = mid - 1;
    else low = mid + 1;
  }
  const lastStart = lineStarts[lineStarts.length - 1] ?? 0;
  return { line: lineStarts.length, column: offset - lastStart + 1 };
}

function skipString(source: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return source.length;
}

function skipBracedExpression(source: string, start: number): number {
  let depth = 1;
  let i = start + 1;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(source, i, ch);
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      i = close === -1 ? source.length : close + 2;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    i += 1;
  }
  return i;
}

/**
 * Pure dev-only source transform that stamps `data-archimancy-source="rel/path.tsx:line:col"`
 * onto JSX opening tags while skipping fragments, TypeScript generics, comments,
 * strings, and elements that already carry the attribute.
 */
export function stampJsxSourceLocations(
  code: string,
  relativePath: string,
  options: StampJsxSourceLocationsOptions = {},
): { readonly code: string; readonly stampedCount: number } {
  const attributeName = options.attributeName?.trim() || DEFAULT_ATTRIBUTE_NAME;
  const lineStarts = computeLineStarts(code);
  const insertions: Array<{ readonly offset: number; readonly text: string }> = [];

  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(code, i, ch);
      continue;
    }
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2);
      i = nl === -1 ? code.length : nl + 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const close = code.indexOf('*/', i + 2);
      i = close === -1 ? code.length : close + 2;
      continue;
    }
    if (ch !== '<') {
      i += 1;
      continue;
    }

    const next = code[i + 1] ?? '';
    // Skip closing tags `</...`, fragments `<>`, comparisons `<=`, `<<`, or whitespace `< `
    if (!isIdentifierStart(next) || !isLikelyJsxContext(code, i)) {
      i += 1;
      continue;
    }

    const tagStart = i;
    let cursor = i + 1;
    while (cursor < code.length && isIdentifierPart(code[cursor] ?? '')) cursor += 1;
    const tagName = code.slice(i + 1, cursor);

    // Skip React.Fragment / Fragment since fragments do not accept DOM data-* attributes.
    const isFragment = tagName === 'Fragment' || tagName === 'React.Fragment';

    // After tagName, valid JSX opening tags must be followed by whitespace, `/`, or `>`.
    // Anything else (e.g. `<T,>` or `<T extends ...>`) is a TS generic, unless preceded by whitespace.
    const afterTag = code[cursor] ?? '';
    if (afterTag !== '>' && afterTag !== '/' && !/\s/u.test(afterTag)) {
      i = cursor;
      continue;
    }

    // Scan to the end of the opening tag while skipping attributes, strings, and `{...}` expressions.
    let scan = cursor;
    let isGenericFalsePositive = false;
    let closingIndex = -1;
    while (scan < code.length) {
      const c = code[scan];
      if (c === '"' || c === "'" || c === '`') {
        scan = skipString(code, scan, c);
        continue;
      }
      if (c === '{') {
        scan = skipBracedExpression(code, scan);
        continue;
      }
      if (c === '/' && code[scan + 1] === '>') {
        closingIndex = scan;
        break;
      }
      if (c === '>') {
        closingIndex = scan;
        break;
      }
      if (c === ';' || c === '<') {
        isGenericFalsePositive = true;
        break;
      }
      scan += 1;
    }

    if (isGenericFalsePositive || closingIndex === -1) {
      i = cursor;
      continue;
    }

    // Reject TS arrow generic pattern like `<T extends Foo>(x: T) => ...`
    const insideTag = code.slice(cursor, closingIndex);
    if (/\bextends\b/u.test(insideTag) && !insideTag.includes('=')) {
      i = closingIndex + 1;
      continue;
    }

    if (!isFragment && !insideTag.includes(attributeName)) {
      const { line, column } = lineAndColumnAt(lineStarts, tagStart);
      const safePath = relativePath.replaceAll('"', '');
      insertions.push({
        offset: cursor,
        text: ` ${attributeName}="${safePath}:${line}:${column}"`,
      });
    }

    i = cursor;
  }

  if (insertions.length === 0) {
    return { code, stampedCount: 0 };
  }

  let output = '';
  let lastOffset = 0;
  for (const insertion of insertions) {
    output += code.slice(lastOffset, insertion.offset) + insertion.text;
    lastOffset = insertion.offset;
  }
  output += code.slice(lastOffset);
  return { code: output, stampedCount: insertions.length };
}

/**
 * Dev-only Vite plugin for `@archimancy/studio`:
 * 1. Stamps `data-archimancy-source="rel/path.tsx:line:col"` onto JSX elements strictly in `serve` mode (ZERO bytes in `build` / production).
 * 2. Auto-injects `/__studio/overlay.js` into dev HTML responses.
 * 3. Configures loopback Vite proxy routes for `/__studio`, `/v1/studio`, and `/v1/events` to the `@archimancy/dev` daemon.
 */
export function archimancyStudioVitePlugin(
  options: ArchimancyStudioVitePluginOptions = {},
): StudioVitePlugin {
  // @environment runtime ARCHIMANCY_DEV_PORTAL_ORIGIN: set by `archimancy dev` for the Vite server it starts.
  const daemonOrigin = validateLoopbackDaemonOrigin(
    options.daemonOrigin ?? process.env.ARCHIMANCY_DEV_PORTAL_ORIGIN ?? DEFAULT_DAEMON_ORIGIN,
  );
  const attributeName = options.attributeName?.trim() || DEFAULT_ATTRIBUTE_NAME;
  const injectOverlay = options.injectOverlay !== false;
  const overlayScriptPath = options.overlayScriptPath?.trim() || DEFAULT_OVERLAY_SCRIPT_PATH;
  const extensions = options.extensions && options.extensions.length > 0
    ? options.extensions
    : DEFAULT_EXTENSIONS;

  let resolvedRoot = options.rootDir ?? process.cwd();
  let isServeCommand = true;

  const isActive = (): boolean => options.enabled !== false && isServeCommand;

  return {
    name: 'archimancy:studio-dev-source-map',
    apply: 'serve',
    enforce: 'pre',

    config(userConfig, env) {
      if (userConfig?.root) resolvedRoot = userConfig.root;
      if (env?.command !== undefined) isServeCommand = env.command === 'serve';
      if (!isActive()) return {};
      return {
        server: {
          proxy: {
            '/__studio': { target: daemonOrigin, changeOrigin: false },
            '/v1/studio': { target: daemonOrigin, changeOrigin: false },
            '/v1/events': { target: daemonOrigin, changeOrigin: false },
          },
        },
      };
    },

    configResolved(config) {
      if (config.root) resolvedRoot = config.root;
      if (config.command !== undefined) isServeCommand = config.command === 'serve';
    },

    transform(code, id) {
      if (!isActive() || !shouldTransformFile(id, extensions)) return null;
      const relativePath = normalizeRelativePosixPath(id, resolvedRoot);
      const stamped = stampJsxSourceLocations(code, relativePath, { attributeName });
      if (stamped.stampedCount === 0) return null;
      return { code: stamped.code, map: null };
    },

    transformIndexHtml(html) {
      if (!isActive() || !injectOverlay) return html;
      if (html.includes(overlayScriptPath)) return html;
      const tag = `<script type="module" src="${overlayScriptPath}" defer></script>`;
      if (/<\/body>/iu.test(html)) {
        return html.replace(/<\/body>/iu, `  ${tag}\n</body>`);
      }
      return `${html}\n${tag}\n`;
    },
  };
}
