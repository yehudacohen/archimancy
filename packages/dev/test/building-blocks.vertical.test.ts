import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repository = new URL('../../../', import.meta.url);
const generator = new URL('packages/dev/scripts/generate-building-blocks.mjs', repository);
const catalog = new URL('packages/dev/skills/archimancy-authoring-review/references/building-blocks.md', repository);
const docs = new URL('docs/building-blocks.json', repository);

it('checks the generated package catalog and puts capability selection first', () => {
  expect(execFileSync('node', [fileURLToPath(generator)], { encoding: 'utf8' })).toContain('published packages');
  const output = readFileSync(catalog, 'utf8');
  expect(output).toContain('## Which package should I use?');
  expect(output.indexOf('## Which package should I use?')).toBeLessThan(output.indexOf('## Package reference'));
  expect(output).toContain('[`@archimancy/notifications-smtp`](#notifications-smtp)');
  expect(output).toContain('A browser-safe published-catalog query is proposed.');
});

function probe(edit: string) {
  return execFileSync('node', ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    import { renderBuildingBlocks } from ${JSON.stringify(generator.href)};
    const docs = JSON.parse(readFileSync(new URL(${JSON.stringify(docs.href)}), 'utf8'));
    ${edit}
    try { console.log(renderBuildingBlocks(docs)); }
    catch (error) { console.log(error.message); }
  `], { encoding: 'utf8' });
}

const removeStripe = `
  delete docs.packages['@archimancy/billing-stripe'];
  for (const row of docs.capabilities) row.use = row.use.filter(name => name !== '@archimancy/billing-stripe');
`;

it('requires every published package to have guidance or an explicit exclusion', () => {
  expect(probe(removeStripe)).toContain('Published package must be covered or explicitly excluded: @archimancy/billing-stripe');
  expect(probe(`${removeStripe} docs.exclusions['@archimancy/billing-stripe'] = '';`))
    .toContain('Missing exclusion reason: @archimancy/billing-stripe');
  expect(probe(`${removeStripe} docs.exclusions['@archimancy/billing-stripe'] = 'Neutral exclusion example.';`))
    .toContain('- `@archimancy/billing-stripe`. Neutral exclusion example.');
});

it.each([
  ["docs.packages['@archimancy/billing'].entrypoints = ['./private']", 'Undeclared or missing main entrypoint'],
  ["docs.packages['@archimancy/billing'].tests = ['packages/billing/test/moved.ts']", 'Missing source file'],
  ["docs.capabilities[0].use.push('@archimancy/unknown')", 'Unknown or excluded package'],
  ["docs.packages['@archimancy/billing'].limitations = ['']", 'Invalid open friction'],
])('rejects catalog drift for %s', (edit, error) => {
  expect(probe(edit)).toContain(error);
});
