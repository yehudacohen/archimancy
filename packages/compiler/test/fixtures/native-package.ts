import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const nativeFixtureName = '@neutral/platform-loader';
export const nativeFixtureValue = 'installed-platform-payload';
const platformPackage = '@neutral/platform-payload';

/** A loader with the same package-relative lookup contract as a native addon.
 * Use an inert platform file so the regression does not depend on a C toolchain. */
export async function installNativeFixture(root: string) {
  const modules = join(root, 'node_modules');
  const loader = join(modules, nativeFixtureName);
  // Model an isolated installation. Nothing can load the payload from root.
  const payload = join(loader, 'node_modules', platformPackage);
  await mkdir(payload, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'neutral-application', version: '1.0.0', dependencies: { [nativeFixtureName]: '1.0.0' },
  }));
  await writeFile(join(loader, 'package.json'), JSON.stringify({
    name: nativeFixtureName, version: '1.0.0', main: 'index.cjs',
    optionalDependencies: { [platformPackage]: '1.0.0' },
  }));
  await writeFile(join(loader, 'index.cjs'), `
const { createRequire } = require('node:module');
module.exports.value = createRequire(__filename)(${JSON.stringify(platformPackage)}).value;
if (process.env.NEUTRAL_NATIVE_STARTUP_PROBE === '1') console.log(module.exports.value);
`);
  await writeFile(join(payload, 'package.json'), JSON.stringify({
    name: platformPackage, version: '1.0.0', main: 'index.cjs',
    os: [process.platform], cpu: [process.arch],
  }));
  await writeFile(join(payload, 'index.cjs'), `
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
exports.value = readFileSync(join(__dirname, process.platform + '-' + process.arch + '.fixture'), 'utf8');
`);
  await writeFile(join(payload, `${process.platform}-${process.arch}.fixture`), nativeFixtureValue);
  return { loader, payload };
}
