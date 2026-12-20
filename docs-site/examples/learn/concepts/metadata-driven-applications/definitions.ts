// Ticket categories and the teams they route to, kept as admitted data instead of code.
import {
  admitDefinitionSet,
  type DefinitionKind,
  defineDefinitionKinds,
  proposeDefinition,
} from '@archimancy/definitions';

interface TeamDocument { readonly label: string }
interface CategoryDocument {
  readonly label: string;
  readonly keywords: readonly string[];
  readonly team: { readonly definitionId: string; readonly versionId: string };
}

const team: DefinitionKind<TeamDocument> = {
  kind: 'team',
  validate: (document) => {
    const value = document as Partial<TeamDocument>;
    return typeof value.label === 'string' && value.label ? [] : [{ path: '/label', code: 'label-required' }];
  },
};

const category: DefinitionKind<CategoryDocument> = {
  kind: 'category',
  validate: (document) => {
    const value = document as Partial<CategoryDocument>;
    const problems = [];
    if (typeof value.label !== 'string' || !value.label) problems.push({ path: '/label', code: 'label-required' });
    if (!Array.isArray(value.keywords)) problems.push({ path: '/keywords', code: 'keywords-required' });
    if (!value.team) problems.push({ path: '/team', code: 'team-required' });
    return problems;
  },
  // A category names one exact version of a team.
  references: (document) => [{ ...document.team, kind: 'team', path: '/team' }],
};

export const registry = defineDefinitionKinds({ version: 'support-inbox.v1', kinds: [team, category] });

// Proposals in any order: admission puts referenced definitions first.
const { set, rejected } = admitDefinitionSet(registry, [
  proposeDefinition({
    definitionId: 'category.refunds', versionId: 'v1', kind: 'category',
    document: { label: 'Refunds', keywords: ['refund', 'charge'], team: { definitionId: 'team.billing', versionId: 'v1' } },
  }),
  proposeDefinition({ definitionId: 'team.billing', versionId: 'v1', kind: 'team', document: { label: 'Billing' } }),
  proposeDefinition({
    definitionId: 'category.outage', versionId: 'v1', kind: 'category',
    document: { label: 'Outage', keywords: ['down', 'error'], team: { definitionId: 'team.platform', versionId: 'v1' } },
  }),
]);

console.log('rejected:', rejected);

// Product code interprets whatever categories are admitted. It names no category or team.
export function routeTicket(body: string): string | undefined {
  const text = body.toLowerCase();
  for (const admitted of set.list('category')) {
    const document = set.document<CategoryDocument>(admitted, 'category');
    if (document?.keywords.some(keyword => text.includes(keyword))) {
      return set.document<TeamDocument>(document.team, 'team')?.label;
    }
  }
  return undefined;
}

console.log('routes to:', routeTicket('I was charged twice, please refund me'));
