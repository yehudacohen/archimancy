import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  copyGeneratedNativeRuntimeInstallation,
  generatedNativeRuntimeInstallStage,
} from '../src/application-containers/build-identity.js';
import { capturedApplicationNativeImage } from '../src/application-host/native-image-context.js';

const runtimeRivetEntrypoint = fileURLToPath(
  new URL('../../runtime-rivet/src/index.ts', import.meta.url),
);

describe('captured application host native image for rivetkit', () => {
  it('rewrites externalized rivetkit subpaths and emits a native stage installing rivetkit-napi and rivetkit-wasm', async () => {
    const serverChunk = [
      "import { actor, setup, UserError } from 'rivetkit';",
      "import { db } from 'rivetkit/db';",
      "import { createClient } from 'rivetkit/client';",
      "import { Loop, workflow } from 'rivetkit/workflow';",
      'export { actor, setup, UserError, db, createClient, Loop, workflow };',
      '',
    ].join('\n');
    const files = [
      {
        path: 'server/index.mjs',
        content: Buffer.from("import './_libs/rivet.mjs';\nexport default {};\n"),
      },
      {
        path: 'server/_libs/rivet.mjs',
        content: Buffer.from(serverChunk),
      },
    ];

    const native = await capturedApplicationNativeImage(
      'server/index.mjs',
      files,
      runtimeRivetEntrypoint,
    );
    expect(native).toBeDefined();
    if (!native) return;

    const rewritten = native.rewritten.get('server/_libs/rivet.mjs');
    expect(rewritten).toBeDefined();
    expect(rewritten).not.toContain("'rivetkit'");
    expect(rewritten).not.toContain("'rivetkit/db'");
    expect(rewritten).not.toContain("'rivetkit/client'");
    expect(rewritten).not.toContain("'rivetkit/workflow'");
    const aliasMatch = /"@archimancy-native\/pkg-[0-9a-f]{32}"/u.exec(rewritten ?? '');
    expect(aliasMatch).not.toBeNull();
    if (!aliasMatch) return;
    const alias = aliasMatch[0].slice(1, -1);
    expect(rewritten).toContain(`"${alias}/db"`);
    expect(rewritten).toContain(`"${alias}/client"`);
    expect(rewritten).toContain(`"${alias}/workflow"`);

    expect(native.installation.manifest).toContain(`"${alias}":"npm:rivetkit@`);
    expect(native.installation.lockfile).toContain('@rivetkit/rivetkit-napi');
    expect(native.installation.lockfile).toContain('@rivetkit/rivetkit-wasm');

    const baseImage = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';
    const stage = generatedNativeRuntimeInstallStage(baseImage, native.installation).join('\n');
    expect(stage).toContain('@rivetkit/rivetkit-napi');
    expect(stage).toContain('@rivetkit/rivetkit-wasm');
    expect(copyGeneratedNativeRuntimeInstallation('/app', 'node:node')).toContain('/app/node_modules/');
  });
});
