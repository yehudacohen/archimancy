import {
  DEFAULT_STARTER_TEMPLATE,
  formatStarterTemplateMenu,
  isStarterTemplateId,
  STARTER_TEMPLATE_CATALOG,
  type StarterTemplateId,
} from './templates.js';

export interface ParsedCreateArchimancyArguments {
  readonly target?: string;
  readonly template?: StarterTemplateId;
  readonly listTemplates: boolean;
  readonly help?: true;
  readonly start?: string;
  readonly context?: string;
  readonly example?: 'product' | 'research';
  readonly modules: readonly string[];
  readonly install?: boolean;
}

export function parseCreateArchimancyArguments(args: readonly string[]): ParsedCreateArchimancyArguments {
  let target: string | undefined;
  let template: StarterTemplateId | undefined;
  let listTemplates = false;
  let help = false;
  let start: string | undefined;
  let context: string | undefined;
  let example: 'product' | 'research' | undefined;
  let install: boolean | undefined;
  const modules: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === '--help' || value === '-h') {
      help = true;
      continue;
    }
    if (value === '--list-templates') {
      listTemplates = true;
      continue;
    }
    if (
      value === '--template'
      || value === '-t'
      || value === '--start'
      || value === '--context'
      || value === '--example'
      || value === '--module'
    ) {
      const option = args[index + 1];
      if (!option || option.startsWith('-')) {
        throw new Error(`${value} requires a value.`);
      }
      index += 1;
      if (value === '--template' || value === '-t') {
        if (!isStarterTemplateId(option)) {
          throw new Error(
            `Unknown Archimancy template ${JSON.stringify(option)}. Available templates: ${STARTER_TEMPLATE_CATALOG.map((t) => t.id).join(', ')}.`,
          );
        }
        template = option;
      }
      if (value === '--start') start = option;
      if (value === '--context') context = option;
      if (value === '--module') modules.push(option);
      if (value === '--example') {
        if (option !== 'product' && option !== 'research') {
          throw new Error(
            `Unknown Agentic Start example ${JSON.stringify(option)}. Available examples: product, research.`,
          );
        }
        example = option;
      }
      continue;
    }
    if (value?.startsWith('-')) {
      if (value === '--no-install') {
        install = false;
        continue;
      }
      throw new Error(`Unknown option ${value}.`);
    }
    if (target) {
      throw new Error(`Unexpected argument ${value}.`);
    }
    target = value;
  }

  return Object.freeze({
    ...(target ? { target } : {}),
    ...(template ? { template } : {}),
    listTemplates,
    ...(help ? { help } : {}),
    ...(start ? { start } : {}),
    ...(context ? { context } : {}),
    ...(example ? { example } : {}),
    modules: Object.freeze(modules),
    ...(install === false ? { install } : {}),
  });
}

/** The `--help` text: usage lines followed by the starter list. */
export function formatCreateArchimancyUsage(): string {
  return [
    'Usage: bun create archimancy <project-name> [--template <id>] [--list-templates]',
    '       bun create archimancy <project-name> --start agentic [--module <id>]... [--example product|research] [--context <kube-context>] [--no-install]',
    '',
    'Options:',
    '  -t, --template <id>   starter template to scaffold',
    '      --list-templates  print the starters and exit',
    '      --start agentic   create the full product starter (needs a Kubernetes context)',
    '      --module <id>     add a module to the Agentic Start (repeatable)',
    '      --example <name>  Agentic Start example: product or research',
    '      --context <name>  Kubernetes context for the Agentic Start',
    '      --no-install      do not install dependencies',
    '  -h, --help            print this help',
    '',
    formatStarterTemplateMenu().trimEnd(),
    '',
  ].join('\n');
}

/** Resolves a numeric menu choice or exact template id from an interactive prompt. */
export function resolveInteractiveTemplateChoice(answer: string): StarterTemplateId {
  const trimmed = answer.trim();
  if (!trimmed) return DEFAULT_STARTER_TEMPLATE;
  if (isStarterTemplateId(trimmed)) return trimmed;
  if (/^\d+$/u.test(trimmed)) {
    const idx = Number(trimmed) - 1;
    const chosen = STARTER_TEMPLATE_CATALOG[idx];
    if (chosen) return chosen.id;
  }
  throw new Error(
    `Invalid template selection ${JSON.stringify(answer)}. Enter 1-${STARTER_TEMPLATE_CATALOG.length} or a template id (${STARTER_TEMPLATE_CATALOG.map((t) => t.id).join(', ')}).`,
  );
}
