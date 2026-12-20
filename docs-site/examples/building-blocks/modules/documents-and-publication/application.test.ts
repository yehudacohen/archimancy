import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('installs the document models and the two article views', () => {
  const nodes = applicationGraphFor(application.composition)?.nodes ?? [];
  expect(nodes.filter(node => node.kind === 'model').map(node => node.name)).toEqual(
    expect.arrayContaining(['Document', 'DocumentRevision', 'DocumentComment']),
  );
  expect(nodes.filter(node => node.kind === 'query').map(node => node.name)).toEqual(
    expect.arrayContaining([expect.stringContaining('listArticles'), expect.stringContaining('loadArticle')]),
  );
});
