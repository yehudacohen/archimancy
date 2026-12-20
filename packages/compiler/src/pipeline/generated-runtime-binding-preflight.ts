import { randomBytes } from 'node:crypto';
import { transform } from '../bundling/compiler-esbuild-api.js';
import ts from 'typescript';

// Supplier-owned generated startup bindings. This is deliberately not a claim
// that every free identifier in arbitrary authored/dependency code is checked.
const bindings = ['waitForHatchetWorkerRegistration'] as const;
const missingBindingCode = 'LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING';

/** @internal Parse only: esbuild's define pass marks free references while
 * preserving actual imports, local declarations and lexical shadowing. */
export async function assertGeneratedRuntimeBindingsClosed(source: string, loader: 'js' | 'ts' = 'js', canonicalSource?: string): Promise<void> {
  const options = { loader, platform: 'node' as const, target: 'node22', sourcefile: loader === 'ts' ? 'entry.ts' : 'entry.mjs',
    minify: false, treeShaking: false, ignoreAnnotations: true, legalComments: 'none' as const, logLevel: 'silent' as const };
  const ordinary = canonicalSource ?? (await transform(source, options)).code;
  if (!bindings.some(name => ordinary.includes(name))) return;
  let prefix: string | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    const candidate = `__ARCHIMANCY_REQUIRED_BINDING_${randomBytes(16).toString('hex')}_`;
    if (!ordinary.includes(candidate)) { prefix = candidate; break; }
  }
  if (!prefix) throw new Error('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
  const markers = new Set(bindings.map((_name, index) => `${prefix}${index}`));
  const marked = await transform(source, { ...options, define: Object.fromEntries(bindings.map((name, index) => [name, `${prefix}${index}`])) });
  if (ordinary === marked.code) return;
  const tree = ts.createSourceFile('binding-check.mjs', marked.code, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && markers.has(node.text)) {
      throw new Error(`${missingBindingCode}: binding=workflow-worker-registration`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}
