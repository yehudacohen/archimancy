import { basename, resolve } from 'node:path';
import { verifyPublishablePackageProvenance } from './publishable-package-provenance.mjs';
import { assertPublishableManifestMode } from './publishable-package-modes.mjs';
import { publishablePackageDirectories } from './publishable-packages.mjs';

const packageDirectory = resolve(process.cwd());
const root = resolve(packageDirectory, '..', '..');
const relativePackageDirectory = `packages/${basename(packageDirectory)}`;
if (!publishablePackageDirectories.includes(relativePackageDirectory)) {
  throw new Error(`${relativePackageDirectory} is not a publishable Archimancy package.`);
}
await assertPublishableManifestMode(packageDirectory);
await verifyPublishablePackageProvenance(root, packageDirectory);
