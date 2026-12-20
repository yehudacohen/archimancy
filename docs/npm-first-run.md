# Clean npm First Run

This path starts outside the archimancy repository and uses only the published package.

```sh
mkdir hello-archimancy
cd hello-archimancy
npm init -y
npm pkg set type=module
npm install @archimancy/archimancy
npm install --save-dev @archimancy/cli
mkdir src
```

Create `src/operator.ts`:

```ts
import { sdk } from '@archimancy/archimancy/operator';
import { type } from '@archimancy/archimancy/dsl';

const Work = sdk.crd({
  apiVersion: 'hello.archimancy.com/v1alpha1',
  kind: 'Work',
  plural: 'works',
  spec: type({ message: 'string' }),
  status: type({ "phase?": "'Pending' | 'Ready' | 'Failed'" }),
});

const ready = Work.on.reconcile(async (work) => {
  work.status.phase = 'Ready';
});

export default sdk.operator({ name: 'hello-archimancy', resources: { Work }, handlers: [ready] });
```

Compile it with the package executable:

```sh
npx archimancy build src/operator.ts --out-dir dist/archimancy
find dist/archimancy -maxdepth 3 -type f | sort
```

The output includes the operator manifest, normalized runtime contract, JavaScript bundle and source map, WASM component, Kubernetes resources, and a generated Dockerfile whose default base is the released multi-architecture operator host. Inspect those artifacts before building or applying them. The compiler does not contact a cluster during this step.

For local framework development, use `bun run archimancy ...` in the repository. For a consumer project, install `@archimancy/cli` as a development dependency and use `npx archimancy` or `node_modules/.bin/archimancy`; `@archimancy/archimancy` is the authoring/runtime facade and intentionally owns no executable.
