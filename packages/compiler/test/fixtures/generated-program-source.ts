// The code a generated workload can run: its entry plus every shared chunk in its execution-file closure, with
// esbuild's line-limit continuations inside long string literals joined.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function generatedProgramSource(artifact: {
  readonly sourcePath: string;
  readonly container?: { readonly contextPath: string; readonly executionFiles?: { readonly files: readonly { readonly path: string; readonly kind: string }[] } };
}): Promise<string> {
  const files = artifact.container?.executionFiles?.files.filter(file => file.kind === 'module') ?? [];
  const context = artifact.container?.contextPath;
  const modules = context ? await Promise.all(files.map(file => readFile(join(context, file.path), 'utf8'))) : [];
  return [await readFile(artifact.sourcePath, 'utf8'), ...modules].join('\n').replace(/\\\r?\n/gu, '');
}
