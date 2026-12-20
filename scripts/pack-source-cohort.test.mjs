import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertPublishablePackageOrder, publishablePackageArchiveFilename, publishOrderDirectories, publishablePackageNames } from './publishable-packages.mjs';

const packageManifest = JSON.parse(await readFile('package.json', 'utf8'));
assert.equal(packageManifest.packageManager, 'bun@1.3.13');
assert.equal(publishOrderDirectories.length, publishablePackageNames.length);
assert.equal(new Set(publishablePackageNames).size, publishablePackageNames.length);
assert.deepEqual(new Set(publishOrderDirectories), new Set(publishablePackageNames.map(name => `packages/${name}`)));
const order = publishOrderDirectories.map(directory => directory.slice('packages/'.length));
assert.doesNotThrow(() => assertPublishablePackageOrder(publishablePackageNames, order));
assert.doesNotThrow(() => assertPublishablePackageOrder(['compiler', 'archimancy'], ['archimancy', 'compiler']));
assert.doesNotThrow(() => assertPublishablePackageOrder(
  [...publishablePackageNames, 'sample-extension'], [...order, 'sample-extension'],
));
for (let index = 0; index < order.length; index += 1) {
  const duplicate = [...order];
  duplicate[index] = order[(index + 1) % order.length];
  assert.throws(() => assertPublishablePackageOrder(publishablePackageNames, duplicate), /every publishable package exactly once/u);
}
const invalidOrders = [
  [publishablePackageNames, order.slice(1)],
  [publishablePackageNames, [...order, order[0]]],
  [publishablePackageNames, [...order.slice(1), 'not-a-package']],
  [['archimancy', 'archimancy'], ['archimancy', 'archimancy']],
  [[], []],
  [['archimancy'], Array(1)],
  [Array(1), [undefined]],
  [null, ['archimancy']],
  [['archimancy'], null],
];
for (const [names, selected] of invalidOrders) {
  assert.throws(() => assertPublishablePackageOrder(names, selected), /every publishable package exactly once/u);
}
// The previous length/membership predicate accepted this duplicate+omission.
const oldFalsePositive = [...order];
oldFalsePositive[0] = oldFalsePositive[1];
assert.equal(oldFalsePositive.length === publishablePackageNames.length
  && oldFalsePositive.every(name => publishablePackageNames.includes(name)), true);
assert.throws(() => assertPublishablePackageOrder(publishablePackageNames, oldFalsePositive), /every publishable package exactly once/u);
const filenameCases = [
  ['@archimancy/archimancy', '0.1.0', 'archimancy-archimancy-0.1.0.tgz'],
  ['create-archimancy', '0.1.0', 'create-archimancy-0.1.0.tgz'],
  ['@neutral/scoped-name', '1.2.3-next.1+build.2', 'neutral-scoped-name-1.2.3-next.1+build.2.tgz'],
];
for (const [name, version, expected] of filenameCases) {
  assert.equal(publishablePackageArchiveFilename(name, version), expected);
}
for (const directory of publishablePackageNames) {
  const manifestName = directory === 'create-archimancy' ? directory : '@archimancy/' + directory;
  const expected = (directory === 'create-archimancy' ? directory : 'archimancy-' + directory) + '-0.1.0.tgz';
  assert.equal(publishablePackageArchiveFilename(manifestName, '0.1.0'), expected);
}
console.log(JSON.stringify({ kind: 'maintained-publishable-catalog-and-archive-format-contract', packages: order.length,
  duplicateOmissionMutations: order.length, malformedOrderCases: invalidOrders.length, filenameCases: publishablePackageNames.length + filenameCases.length,
  packOrToolOrPayloadEffect: false }));
