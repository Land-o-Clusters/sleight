import test from 'node:test';
import assert from 'node:assert/strict';
import { native, topologySeam, observeSeams, row } from './fixtures/windows-review-seams.mjs';

test('unrelated child churn does not accumulate or revoke a bound path', () => {
  const epoch = topologySeam();
  epoch.Track(101, 41, epoch.members([102]));
  const before = epoch.Sample(101);
  for (let i = 0; i < 5000; i++)
    epoch.Record(0x8000, 1000 + i, 0, 0, 41, () => true, () => assert.fail('creation'));
  assert.equal(epoch.Sample(101), before);
  assert.equal(epoch.roots.get(101).Members.size, 1);
});

function foreignContract(source) {
  for (const kind of [0x8001, 0x800f]) {
    const epoch = topologySeam(source);
    epoch.Track(101, 41, epoch.members(kind === 0x8000 ? [] : [102]));
    epoch.Track(201, 42, epoch.members([]));
    const { observe, bindings } = observeSeams(source);
    const read = handle => observe(handle, () => true, h => row({ Handle: h }),
      h => ['root', String(epoch.Sample(h))], () => {}, bindings);
    const selected = read(101), other = read(201);
    const before = epoch.Sample(101), otherBefore = epoch.Sample(201);
    const revoked = [];
    epoch.Record(kind, 102, 0, 0, 99, (root, child) => root === 101 && child === 102 && kind !== 0x8001 && kind !== 0x800f,
      root => { revoked.push(root); bindings.Revoke(root); });
    assert.notEqual(epoch.Sample(101), before, 'foreign-process event ' + kind);
    assert.equal(epoch.Sample(201), otherBefore);
    assert.deepEqual(revoked, [101]);
    assert.equal(bindings.windows.has(101), false);
    assert.equal(bindings.windows.get(201).BindingId, other.BindingId);
    assert.notEqual(read(101).BindingId, selected.BindingId);
  }
}
test('foreign-process child lifecycle changes retire only their admitted root', () => foreignContract(native('DriverInventory.cs')));
test('foreign-child behavior catches a same-process-only broken variant', () => {
  const source = native('DriverInventory.cs');
  const before = 'if (!retained) continue;';
  assert.ok(source.includes(before));
  assert.throws(() => foreignContract(source.replace(before,
    'if (!(pid == known.Pid && (retained || descendant(root, hwnd)) || pid == 0 && kind == 0x8001 && retained)) continue;')), assert.AssertionError);
});
