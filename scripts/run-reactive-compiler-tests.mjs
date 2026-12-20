import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import ts from 'typescript';

// Each case builds a distinct generated application graph. Vitest 4 and Vite
// retain transformed ESM modules for the worker lifetime, so executing this
// historical monolith in one worker makes memory proportional to every graph
// compiled in the file. Preserve the valuable integrated fixture while
// bounding one process to a small deterministic group of cases.
const supportedFiles = [
  { file: 'packages/compiler/test/application-reactive.vertical.test.ts', chunkSize: 4, memoryMb: 8_192 },
  { file: 'packages/compiler/test/selected-assembly-native-model.vertical.test.ts', chunkSize: 1, memoryMb: 4_096 },
];
const requestedFiles = process.argv.slice(2);
if (requestedFiles.some(file => !supportedFiles.some(entry => entry.file === file))
  || new Set(requestedFiles).size !== requestedFiles.length) {
  throw new Error('Select each supported bounded compiler test file at most once.');
}
const files = requestedFiles.length === 0
  ? supportedFiles : supportedFiles.filter(entry => requestedFiles.includes(entry.file));
let failedGroups = 0;
for (const { file, chunkSize, memoryMb } of files) {
  const source = await readFile(resolve(file), 'utf8');
  const names = [];
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const isTest = expression => ts.isIdentifier(expression) && ['it', 'test'].includes(expression.text);
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const each = ts.isCallExpression(expression)
        && ts.isPropertyAccessExpression(expression.expression)
        && isTest(expression.expression.expression)
        && expression.expression.name.text === 'each';
      if (isTest(expression) || each) {
        const title = node.arguments[0];
        if (!title || !ts.isStringLiteral(title)) throw new Error(`${file} requires statically named tests.`);
        if (each) {
          const table = expression.arguments[0];
          if (!table || !ts.isArrayLiteralExpression(table) || table.elements.length === 0
            || !table.elements.every(ts.isStringLiteral)) {
            throw new Error(`${file} requires a nonempty literal string parameter table.`);
          }
          if ((title.text.match(/%s/gu) ?? []).length !== 1 || /%(?!s)/u.test(title.text)) {
            throw new Error(`${file} has an unsupported parameterized title: ${title.text}`);
          }
          for (const value of table.elements) {
            const expanded = title.text.replace('%s', () => value.text);
            names.push({ title: expanded, pattern: escapeRegex(expanded), count: 1 });
          }
        } else {
          names.push({ title: title.text, pattern: escapeRegex(title.text), count: 1 });
        }
      } else if (ts.isPropertyAccessExpression(expression) && isTest(expression.expression)
        && expression.name.text !== 'each') {
        throw new Error(`${file} contains unsupported test modifier ${expression.name.text}.`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  if (names.length === 0) throw new Error(`${file} contains no statically named tests.`);
  if (new Set(names.map(entry => entry.title)).size !== names.length) throw new Error(`${file} contains duplicate test names.`);

  const vitest = resolve('node_modules/vitest/vitest.mjs');
  for (let offset = 0; offset < names.length; offset += chunkSize) {
    const chunk = names.slice(offset, offset + chunkSize);
    const pattern = `(?:${chunk.map(entry => entry.pattern).join('|')})$`;
    process.stdout.write(
      `\nCompiler ${file} group ${Math.floor(offset / chunkSize) + 1}/${Math.ceil(names.length / chunkSize)} (${chunk.reduce((total, entry) => total + entry.count, 0)} cases)\n`,
    );
    const code = await run(process.execPath, [
      `--max-old-space-size=${memoryMb}`,
      vitest,
      'run',
      file,
      '--maxWorkers=1',
      '--testNamePattern',
      pattern,
    ], memoryMb);
    if (code !== 0) failedGroups += 1;
  }
}
if (failedGroups > 0) process.exitCode = 1;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function run(command, args, memoryMb) {
  return new Promise((resolveCode, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_OPTIONS: nodeOptionsWithMemoryLimit(process.env.NODE_OPTIONS, memoryMb),
        TYPEKRO_LOG_LEVEL: process.env.TYPEKRO_LOG_LEVEL ?? 'fatal',
      },
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) {
        reject(new Error(`Reactive compiler test group terminated by ${signal}.`));
        return;
      }
      resolveCode(code ?? 1);
    });
  });
}

function nodeOptionsWithMemoryLimit(existing, memoryMb) {
  const withoutExistingLimit = (existing ?? '')
    .replace(/(?:^|\s)--max-old-space-size(?:=|\s+)\d+(?=\s|$)/gu, ' ')
    .trim();
  return [withoutExistingLimit, `--max-old-space-size=${memoryMb}`]
    .filter(Boolean)
    .join(' ');
}
