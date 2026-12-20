import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STARTER_TEMPLATE,
  formatStarterTemplateMenu,
  formatCreateArchimancyUsage,
  parseCreateArchimancyArguments,
  renderStarterTemplate,
  resolveInteractiveTemplateChoice,
  STARTER_TEMPLATE_CATALOG,
} from '../src/index.js';

describe('create-archimancy starters', () => {
  it('offers only starters with a default among them', () => {
    expect(STARTER_TEMPLATE_CATALOG.map(starter => starter.id)).toContain(DEFAULT_STARTER_TEMPLATE);
    expect(new Set(STARTER_TEMPLATE_CATALOG.map(starter => starter.id)).size).toBe(STARTER_TEMPLATE_CATALOG.length);
  });

  it.each(STARTER_TEMPLATE_CATALOG.map(starter => starter.id))('renders %s as a Local-runnable project', (template) => {
    const files = renderStarterTemplate({ projectName: 'Neutral App!', template });
    const manifest = JSON.parse(files['package.json'] ?? '{}');
    expect(manifest.name).toBe('neutral-app');
    expect(manifest.scripts).toMatchObject({
      dev: 'archimancy dev --profile local',
      check: 'archimancy dev --profile local --admit-only',
    });
    expect(manifest.archimancy).toMatchObject({ entrypoint: 'src/application.ts', compositionName: 'composition' });
    expect(files[manifest.archimancy.entrypoint]).toContain('export const composition = application.composition;');
    // The models' tables are created by a committed migration, generated from src/schema.ts.
    expect(files['drizzle/meta/_journal.json']).toBeDefined();
    const framework = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
      .filter(([name]) => name.startsWith('@archimancy/'));
    expect(framework.length).toBeGreaterThan(0);
    for (const [, version] of framework) expect(version).toBe('^0.1.0');
  });

  it.each(STARTER_TEMPLATE_CATALOG.map(starter => starter.id))('keeps provider choices in the %s environments, out of the program', (template) => {
    const files = renderStarterTemplate({ projectName: 'neutral-app', template });
    const program = files[JSON.parse(files['package.json'] ?? '{}').archimancy.entrypoint] ?? '';
    // The program asks for capabilities by name; the environments' profiles inject the implementations.
    expect(program).not.toMatch(/\.provide\(/u);
    expect(program).not.toMatch(/\bDatabase\.\w+/u);
    expect(program).toContain("application.inject(TransactionalDatabase.named('main'))");
    expect(files['src/environments.ts']).toContain("databases: ['main']");
  });

  it('parses a template, the menu flag and the Agentic Start flags', () => {
    expect(parseCreateArchimancyArguments(['my-app', '--template', DEFAULT_STARTER_TEMPLATE])).toEqual({
      target: 'my-app',
      template: DEFAULT_STARTER_TEMPLATE,
      listTemplates: false,
      modules: [],
    });
    for (const flag of ['--help', '-h']) {
      expect(parseCreateArchimancyArguments([flag])).toEqual({ listTemplates: false, help: true, modules: [] });
    }
    const usage = formatCreateArchimancyUsage();
    expect(usage).toContain('Usage: bun create archimancy');
    expect(usage).toContain('--help');
    for (const template of STARTER_TEMPLATE_CATALOG) expect(usage).toContain(template.id);
    expect(parseCreateArchimancyArguments(['--list-templates'])).toEqual({ listTemplates: true, modules: [] });
    expect(parseCreateArchimancyArguments(['product-app', '--start', 'agentic', '--example', 'product', '--no-install'])).toEqual({
      target: 'product-app',
      start: 'agentic',
      example: 'product',
      install: false,
      listTemplates: false,
      modules: [],
    });
    expect(() => parseCreateArchimancyArguments(['my-app', '--template', 'missing'])).toThrow(/Unknown Archimancy template/u);
  });

  it('defaults an empty interactive answer and accepts a menu number or id', () => {
    expect(resolveInteractiveTemplateChoice('')).toBe(DEFAULT_STARTER_TEMPLATE);
    expect(resolveInteractiveTemplateChoice('1')).toBe(STARTER_TEMPLATE_CATALOG[0]?.id);
    expect(resolveInteractiveTemplateChoice(DEFAULT_STARTER_TEMPLATE)).toBe(DEFAULT_STARTER_TEMPLATE);
    expect(() => resolveInteractiveTemplateChoice('99')).toThrow(/Invalid template selection/u);
  });

  it('lists every starter and points to the Agentic Start', () => {
    const menu = formatStarterTemplateMenu();
    for (const starter of STARTER_TEMPLATE_CATALOG) expect(menu).toContain(starter.id);
    expect(menu).toContain('--start agentic');
  });
});
