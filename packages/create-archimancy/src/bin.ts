#!/usr/bin/env node

import { createInterface } from 'node:readline/promises';
import { createApplicationAgenticStart } from '@archimancy/start-agentic';
import {
  formatCreateArchimancyUsage,
  parseCreateArchimancyArguments,
  resolveInteractiveTemplateChoice,
} from './cli-args.js';
import {
  DEFAULT_STARTER_TEMPLATE,
  formatStarterTemplateMenu,
  STARTER_TEMPLATE_CATALOG,
  type StarterTemplateId,
  scaffoldStarterTemplate,
} from './templates.js';

const values = parseCreateArchimancyArguments(process.argv.slice(2));

if (values.help) {
  process.stdout.write(formatCreateArchimancyUsage());
  process.exit(0);
}

if (values.listTemplates) {
  process.stdout.write(formatStarterTemplateMenu());
  process.exit(0);
}

const target = values.target;
if (!target) {
  throw new Error(formatCreateArchimancyUsage().trimEnd());
}

// `--start agentic` (or `--example` / `--context`) creates the full product starter, which runs on Kubernetes.
const useAgenticStart = Boolean(values.start || values.example || values.context);
if (useAgenticStart && values.template) {
  throw new Error('--template and --start create different starters; pass one of them.');
}
if (!useAgenticStart && values.modules.length > 0) {
  throw new Error('--module adds modules to the Agentic Start; use it with --start agentic.');
}

if (useAgenticStart) {
  const start = values.start ?? 'agentic';
  if (start !== 'agentic') {
    throw new Error(
      `Unknown Archimancy Start ${JSON.stringify(start)}. Available Starts: agentic.`,
    );
  }
  const result = await createApplicationAgenticStart({
    targetDirectory: target,
    ...(values.install === false ? { install: false } : {}),
    ...(values.context ? { context: values.context } : {}),
    ...(values.example ? { example: values.example } : {}),
    ...(values.modules.length > 0 ? { modules: values.modules } : {}),
    progress({ message }) {
      process.stdout.write(`→ ${message}\n`);
    },
  });
  process.stdout.write(
    [
      '',
      `Created ${result.projectName} from @tanstack/cli@${result.upstream.version} with the Archimancy Agentic Start ${
        result.example
          ? `${result.example} example`
          : `shell${result.modules.length > 0 ? ` and modules ${result.modules.join(', ')}` : ''}`
      }.`,
      result.example
        ? ''
        : 'Modules are listed in .archimancy-start.json; edit that list and run archimancy start update --apply to add or remove one.',
      `  cd ${target}`,
      '  bun run check',
      values.context
        ? '  bun run dev:cluster'
        : '  archimancy deploy --context <kube-context> && bun run dev',
      '',
      values.context
        ? `Kubernetes context ${values.context} is persisted in package.json.`
        : 'No Kubernetes context was adopted. Pass --context when creating or add archimancy.context to package.json before deploying.',
      '',
    ].join('\n'),
  );
} else {
  let template: StarterTemplateId;
  if (values.template) {
    template = values.template;
  } else if (process.stdin.isTTY && process.stdout.isTTY) {
    process.stdout.write(formatStarterTemplateMenu());
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(
        `\nChoose a starter (1-${STARTER_TEMPLATE_CATALOG.length} or id, default: ${DEFAULT_STARTER_TEMPLATE}): `,
      );
      template = resolveInteractiveTemplateChoice(answer);
    } finally {
      rl.close();
    }
  } else {
    template = DEFAULT_STARTER_TEMPLATE;
  }

  const result = await scaffoldStarterTemplate({
    targetDirectory: target,
    template,
    progress({ message }) {
      process.stdout.write(`→ ${message}\n`);
    },
  });
  process.stdout.write(
    [
      '',
      `Created ${result.projectName} from the ${result.template} starter (${result.files.length} files).`,
      `  cd ${target}`,
      '  bun install',
      '  bun run dev',
      '',
    ].join('\n'),
  );
}
