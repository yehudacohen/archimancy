import { readFile } from 'node:fs/promises';
import { ArchimancyLocalResourceStore } from '@archimancy/server/local-resource-authority';
import { startArchimancyLocalOperatorRuntime } from '@archimancy/server/local-operator-runtime';

const [artifactPath, statePath] = process.argv.slice(2);
if (!artifactPath || !statePath) throw new Error('Usage: v08-local-operator-runner.mjs <artifact.json> <state.json>');

const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
const store = new ArchimancyLocalResourceStore(statePath);
await store.load();
const runtime = await startArchimancyLocalOperatorRuntime([artifact], store);

try {
  const address = {
    group: 'guestbook.archimancy.com',
    version: 'v1alpha1',
    namespace: 'guestbook',
    plural: 'guestbookentries',
    name: 'first',
  };
  await store.create(address, {
    apiVersion: 'guestbook.archimancy.com/v1alpha1',
    kind: 'GuestBookEntry',
    metadata: { name: 'first', namespace: 'guestbook' },
    spec: { guestbook: 'demo', author: 'codex', message: '  hello   from local target  ' },
  });
  const deadline = Date.now() + 10_000;
  for (;;) {
    const object = store.get(address);
    if (object.status?.phase === 'Published') {
      process.stdout.write(`${JSON.stringify(object.status)}\n`);
      break;
    }
    if (Date.now() >= deadline) throw new Error(`GuestBookEntry did not converge: ${JSON.stringify(object)}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
} finally {
  runtime.close();
}
