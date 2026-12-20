/**
 * The banner and footer every generated Node runtime bundle carries.
 *
 * The banner gives the ESM bundle a `require` and installs a startup-failure
 * reporter before any bundled module runs. A worker that throws while it starts
 * (a top-level await in a provider client, for example) would otherwise make
 * Node print a code frame of the generated line; a bundle's lines can be
 * hundreds of kilobytes, so the frame buries the message. The reporter writes
 * one bounded JSON line first (error name, message, cause chain, and the first
 * source-mapped frames as function:file:line) and exits non-zero. The footer
 * detaches it once the entry module has evaluated. After that it only reports
 * an uncaught error when no other handler claims it.
 *
 * Kept on one line: the bundle's line numbers and the location analysis of
 * Local runtime modules both depend on the banner being exactly one line.
 */
export const generatedRuntimeStartupFailureLimits = Object.freeze({
  frames: 15,
  causeFrames: 5,
  causeDepth: 4,
  message: 2000,
  causeMessage: 500,
  frame: 200,
});

const limits = generatedRuntimeStartupFailureLimits;

const startupFailureReporter = [
  'const __archimancyStartup = (() => {',
  `const cut = (value, max) => { const text = String(value); return text.length > max ? text.slice(0, max) + '...[+' + (text.length - max) + ' chars]' : text; };`,
  `const frame = (line) => { const m = /^\\s*at (?:(.+?) \\()?(.+?):(\\d+):\\d+\\)?$/.exec(line); return cut(m ? (m[1] || '<anonymous>') + ':' + m[2] + ':' + m[3] : line.trim(), ${limits.frame}); };`,
  `const read = (get) => { try { return get(); } catch { return undefined; } };`,
  `const describe = (error, depth) => { const object = error !== null && typeof error === 'object'; const stack = object ? read(() => error.stack) : undefined; const out = { name: cut(object ? read(() => error.name) ?? 'Error' : typeof error, 100), message: cut(object ? read(() => error.message) ?? '' : error, depth === 0 ? ${limits.message} : ${limits.causeMessage}) };`,
  `if (typeof stack === 'string') out.frames = stack.split('\\n').filter((line) => /^\\s*at /.test(line)).slice(0, depth === 0 ? ${limits.frames} : ${limits.causeFrames}).map(frame);`,
  `const cause = object ? read(() => error.cause) : undefined; if (cause !== undefined) out.cause = depth < ${limits.causeDepth} ? describe(cause, depth + 1) : { truncated: true }; return out; };`,
  `const report = (error) => { if (process.listeners('uncaughtException').some((listener) => listener !== report && !listener.archimancyStartup)) return; let line; try { line = JSON.stringify({ level: 'fatal', time: Date.now(), component: 'archimancy-startup', msg: 'startup failed', error: describe(error, 0) }); } catch { line = '{"level":"fatal","component":"archimancy-startup","msg":"startup failed"}'; } process.stderr.write(line + '\\n'); process.exit(1); };`,
  'report.archimancyStartup = true; process.on(\'uncaughtException\', report);',
  `return { complete: () => { process.off('uncaughtException', report); } };`,
  '})();',
].join(' ');

export const generatedRuntimeBanner =
  `import { createRequire as __archimancyCreateRequire } from 'node:module'; const require = __archimancyCreateRequire(import.meta.url); ${startupFailureReporter}`;

export const generatedRuntimeFooter = '__archimancyStartup.complete();';

/** esbuild options shared by every generated Node runtime bundle. */
export const generatedRuntimeBundleFrame = Object.freeze({
  banner: Object.freeze({ js: generatedRuntimeBanner }),
  footer: Object.freeze({ js: generatedRuntimeFooter }),
});
