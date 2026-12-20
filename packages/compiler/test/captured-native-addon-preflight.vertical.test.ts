import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { capturedLocalApplicationHostValidationEntries } from '../src/application-host/local.js';
import type { CapturedLocalApplicationWebArtifact } from '../src/application-host/local-web-artifact.js';
import { captureNativeImportAnchors } from '../src/application-host/native-external-imports.js';
import { assertLocalRuntimeEntrypointInParser } from '../src/pipeline/local-runtime-preflight-core.js';

it('validates binary .node native-addon closure entries by bytes-only integrity without running JS syntax parsing', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-neutral-native-addon-')));
  try {
    const loaderName = '@neutral/native-driver';
    const addonName = '@neutral/native-driver-binary';
    const loaderDir = join(root, 'node_modules', loaderName);
    const addonDir = join(loaderDir, 'node_modules', addonName);
    await mkdir(addonDir, { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({
      name: 'neutral-native-addon-app',
      version: '1.0.0',
      dependencies: { [loaderName]: '1.0.0' },
    }));
    await writeFile(join(loaderDir, 'package.json'), JSON.stringify({
      name: loaderName,
      version: '1.0.0',
      main: 'index.cjs',
      optionalDependencies: { [addonName]: '1.0.0' },
    }));
    await writeFile(join(loaderDir, 'index.cjs'), `module.exports = { driver: ${JSON.stringify(addonName)} };\n`);
    await writeFile(join(addonDir, 'package.json'), JSON.stringify({
      name: addonName,
      version: '1.0.0',
      main: 'index.node',
      os: [process.platform],
      cpu: [process.arch],
    }));
    // Binary payload (non-JS Mach-O magic + null bytes) that must never be parsed as JS.
    const addonBytes = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00]);
    const addonFile = join(addonDir, 'index.node');
    await writeFile(addonFile, addonBytes);

    const serverSource = Buffer.from(`import driver from ${JSON.stringify(loaderName)};\nexport default driver;\n`);
    const anchors = await captureNativeImportAnchors([{ content: serverSource }], join(root, 'application.ts'));
    const addonAnchor = anchors.find((anchor) => anchor.specifier === addonName);
    const loaderAnchor = anchors.find((anchor) => anchor.specifier === loaderName);
    expect(loaderAnchor?.moduleFormat).toBe('commonjs');
    expect(addonAnchor).toMatchObject({
      specifier: addonName,
      closureMember: true,
      moduleFormat: 'native-addon',
      bytes: addonBytes.byteLength,
      digest: createHash('sha256').update(addonBytes).digest('hex'),
    });

    const outDir = join(root, 'emitted');
    await mkdir(join(outDir, 'context', 'server'), { recursive: true });
    const captured: CapturedLocalApplicationWebArtifact = {
      application: join(root, 'application.ts'),
      identity: `sha256:${'0'.repeat(64)}`,
      entrypoint: 'server/index.mjs',
      files: [{
        path: 'server/index.mjs',
        bytes: serverSource.byteLength,
        digest: createHash('sha256').update(serverSource).digest('hex'),
        content: serverSource,
      }],
      runtimeModules: ['server/index.mjs'],
      nativeImportAnchors: anchors,
    };

    const entries = capturedLocalApplicationHostValidationEntries(captured, 'provider.application-host', outDir);
    const nativeEntries = entries.filter((entry) => entry.workload.includes(':native:'));
    const addonValidation = nativeEntries.find((entry) => entry.workload.endsWith(`:native:${addonName}`));
    const loaderValidation = nativeEntries.find((entry) => entry.workload.endsWith(`:native:${loaderName}`));
    expect(addonValidation).toMatchObject({
      validation: 'bytes-only',
      expectedBytes: addonBytes.byteLength,
    });
    expect(loaderValidation).toMatchObject({
      validation: 'syntax-and-bytes',
      moduleFormat: 'commonjs',
    });

    // Both native validation entries pass in-process preflight (no LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID).
    for (const entry of nativeEntries) {
      await assertLocalRuntimeEntrypointInParser(entry);
    }

    // Tampering with the binary addon still fails closed on digest/byte mismatch.
    if (!addonValidation) throw new Error('Expected native-addon validation entry.');
    await writeFile(addonFile, Buffer.concat([addonBytes, Buffer.from([0xff])]));
    await expect(assertLocalRuntimeEntrypointInParser(addonValidation)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
