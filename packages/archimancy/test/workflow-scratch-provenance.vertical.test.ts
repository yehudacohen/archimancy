import { expect, it } from 'vitest';
import { workflowHandlerSerialization } from '../src/application-workflow-serialization.js';

// Neutral compiler-metadata seam: the real serializer/body/dependency analyzer
// runs, but this test supplies the source-location annotation (not authority).
function serialized(file: string) {
  const callback = async (value: { id: string }) => ({ id: value.id });
  Object.defineProperty(callback, Symbol.for('archimancy.applicationCallbackSource'), { value: {
    file, line: 1, column: 1, source: 'async value => ({ id: value.id })',
  } });
  return workflowHandlerSerialization('workflow', 'neutral.inspect.v1', callback, false);
}

it('keeps identical workflow provenance independent of compiler scratch discovery location', () => {
  const first = serialized('/neutral/.archimancy-tmp/isolated-discovery-one/discovery-one/entrypoint.mjs?first');
  const second = serialized('/neutral/.archimancy-tmp/discovery-two/entrypoint.mjs?second');
  const footprint = serialized('/neutral/src/.archimancy-tmp-discovery-Ab12Cd/entrypoint.mjs?third');
  expect(first).toEqual(second);
  expect(first).toEqual(footprint);
  expect(first.location).toBeUndefined();
  expect(footprint.location).toBeUndefined();
  expect(first.source).toContain('value.id');
});

it('preserves authored workflow locations and unrelated temporary paths', () => {
  for (const file of ['/neutral/packages/module/src/workflow.ts', '/neutral/tmp/entrypoint.mjs',
    '/neutral/.archimancy-tmp/discovery-one/helper.mjs',
    '/neutral/src/.archimancy-tmp-discovery-Ab12Cd/helper.mjs',
    '/neutral/src/.archimancy-tmp-discovery-Ab12C/entrypoint.mjs']) {
    expect(serialized(file).location).toEqual({ file, line: 1, column: 1 });
  }
});
