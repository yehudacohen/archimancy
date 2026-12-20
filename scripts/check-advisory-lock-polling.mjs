import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/**
 * Static architectural guard: refuses polling `pg_try_advisory_xact_lock` inside a
 * retry loop (`for` / `while` / `do`) unless the same enclosing transaction/block
 * pairs it with a FIFO blocking `pg_advisory_xact_lock` (the documented two-step
 * writer-election + FIFO lock pattern). Polling `pg_try_advisory_xact_lock` directly
 * on a reader-contended lock never enters PostgreSQL's FIFO wait queue and starves
 * under continuous ShareLock readers.
 */
export function auditAdvisoryLockPollingSource(filePath, sourceText) {
  if (!sourceText.includes('pg_try_advisory_xact_lock')) return [];
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith('.ts') || filePath.endsWith('.mts') ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  );
  const violations = [];

  const isLoop = (node) =>
    ts.isForStatement(node)
    || ts.isForOfStatement(node)
    || ts.isForInStatement(node)
    || ts.isWhileStatement(node)
    || ts.isDoStatement(node);

  const visit = (node, loopStack) => {
    const nextLoops = isLoop(node) ? [...loopStack, node] : loopStack;
    if (
      nextLoops.length > 0
      && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node))
    ) {
      const text = node.getText(sourceFile);
      if (text.includes('pg_try_advisory_xact_lock')) {
        const enclosingLoop = nextLoops[nextLoops.length - 1];
        const loopText = enclosingLoop.getText(sourceFile);
        const hasBlockingFifoLock = /\bpg_advisory_xact_lock\s*\(/u.test(loopText);
        if (!hasBlockingFifoLock) {
          const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          violations.push(
            `${filePath}:${position.line + 1}:${position.character + 1} polls pg_try_advisory_xact_lock inside a loop without a queued blocking pg_advisory_xact_lock(...) (add SET LOCAL lock_timeout + pg_advisory_xact_lock instead).`,
          );
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, nextLoops));
  };

  visit(sourceFile, []);
  return violations;
}

function collectPackageSources(root) {
  const files = [];
  for (const pkg of readdirSync(root)) {
    const srcDir = join(root, pkg, 'src');
    try {
      if (!statSync(srcDir).isDirectory()) continue;
    } catch {
      continue;
    }
    collectDir(srcDir, files);
  }
  return files;
}

function collectDir(dir, files) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) collectDir(full, files);
    else if (full.endsWith('.ts') || full.endsWith('.mts') || full.endsWith('.js') || full.endsWith('.mjs')) {
      files.push(full);
    }
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const violations = [];
  for (const file of collectPackageSources('packages')) {
    violations.push(...auditAdvisoryLockPollingSource(file, readFileSync(file, 'utf8')));
  }
  if (violations.length > 0) {
    console.error('Advisory lock polling audit failed:');
    for (const violation of violations) console.error(`- ${violation}`);
    process.exit(1);
  }
}
