import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseTypecheckShardConfig,
  selectTypecheckShardUnits,
} from './typecheck-workspace.mjs';

test('parseTypecheckShardConfig preserves unsharded default and fails closed on invalid bounds', () => {
  assert.equal(parseTypecheckShardConfig({}), undefined);
  assert.deepEqual(
    parseTypecheckShardConfig({
      ARCHIMANCY_TYPECHECK_SHARD: '2',
      ARCHIMANCY_TYPECHECK_SHARDS: '3',
    }),
    { shard: 2, shards: 3 },
  );

  assert.throws(
    () => parseTypecheckShardConfig({ ARCHIMANCY_TYPECHECK_SHARD: '1' }),
    /must both be set/u,
  );
  assert.throws(
    () => parseTypecheckShardConfig({ ARCHIMANCY_TYPECHECK_SHARDS: '3' }),
    /must both be set/u,
  );
  assert.throws(
    () => parseTypecheckShardConfig({ ARCHIMANCY_TYPECHECK_SHARD: '0', ARCHIMANCY_TYPECHECK_SHARDS: '3' }),
    /between 1 and 3/u,
  );
  assert.throws(
    () => parseTypecheckShardConfig({ ARCHIMANCY_TYPECHECK_SHARD: '4', ARCHIMANCY_TYPECHECK_SHARDS: '3' }),
    /between 1 and 3/u,
  );
  assert.throws(
    () => parseTypecheckShardConfig({ ARCHIMANCY_TYPECHECK_SHARD: '1', ARCHIMANCY_TYPECHECK_SHARDS: '33' }),
    /between 1 and 32/u,
  );
  assert.throws(
    () => parseTypecheckShardConfig({ ARCHIMANCY_TYPECHECK_SHARD: '1.5', ARCHIMANCY_TYPECHECK_SHARDS: '3' }),
    /between 1 and 3/u,
  );
});

test('selectTypecheckShardUnits partitions sorted units exhaustively with zero duplicates or omissions', () => {
  const units = Array.from({ length: 87 }, (_, index) => ({ name: `unit-${String(index).padStart(2, '0')}` }));
  assert.deepEqual(selectTypecheckShardUnits(units, undefined), units);

  for (const shards of [1, 2, 3, 4]) {
    const seen = new Set();
    const union = [];
    for (let shard = 1; shard <= shards; shard += 1) {
      const slice = selectTypecheckShardUnits(units, { shard, shards });
      assert.ok(slice.length > 0, `expected non-empty shard ${shard}/${shards}`);
      for (const unit of slice) {
        assert.equal(seen.has(unit.name), false, `duplicate unit ${unit.name} in shard ${shard}/${shards}`);
        seen.add(unit.name);
        union.push(unit.name);
      }
    }
    assert.equal(union.length, units.length);
    assert.deepEqual(union.sort(), units.map((unit) => unit.name));
  }
});
