import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('settle walks before and after a truncated read', { skip: process.platform !== 'darwin' }, async t => {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-fast21b-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'sample.swift'), bin = join(root, 'sample');
  const driver = macDriverSource().replace(/\ndriverMain\(\)\s*$/, '\n');
  // Count actual walk entries and plant a slow return from one AX call.
  const at = 'var failedNodes = [DriverSettleNodeKey: Set<String>]()';
  assert.equal(driver.split(at).length, 2);
  const sample = readFileSync(new URL('./fixtures/fast21b-settle.swift', import.meta.url), 'utf8');
  const finish = '\n        finishGroups(beforeDepth: 0)';
  const take = 'guard let item = pending, item.request == request, item.view.map.id == next,';
  assert.equal(driver.split(take).length, 2);
  const observer = /if core.inventory.fixture != nil \{ throw DriverFault\("AX_UNAVAILABLE", "AX_UNAVAILABLE step=settle-fixture-observer".*$/m;
  assert.equal(driver.split(finish).length, 2);
  assert.match(driver, observer);
  // Enable the ordinary sampler's quiet path with a silent fixture observer.
  writeFileSync(file, driver.replace(at, at + '\n        recordWalk(stage != nil, stop)')
    .replace(take, 'if pending != nil { beforeTake(request) }\n        ' + take)
    .replace(observer, 'if core.inventory.fixture != nil { return {} }')
    .replace(finish, finish + '\n        finishList()') + sample);
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), file, '-o', bin],
    { encoding: 'utf8', timeout: 360000, killSignal: 'SIGKILL' });
  assert.equal(built.status, 0, built.stderr);
  const result = JSON.parse(execFileSync(bin, { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' }));
  t.diagnostic(JSON.stringify(result));
  for (const [key, route] of [['read', 'a full read'], ['action', 'an action with a full read']]) {
    await t.test(route + ' only reports quiet when it publishes the staged view', () => {
      const fresh = result[key], quiet = result[key + 'Quiet'];
      assert.equal(quiet.staged, true);
      assert.equal(quiet.settled, true);
      assert.equal(quiet.native.reason, 'quiet');
      assert.equal(fresh.staged, false);
      assert.equal(fresh.updated, true);
      assert.equal(fresh.settled, false);
      assert.equal(fresh.native.settled, false);
      assert.notEqual(fresh.native.reason, 'quiet');
      assert.equal(fresh.native.quietBasis, undefined);
      if (key === 'action') {
        assert.equal(fresh.delivery, 'sent-verified');
        assert.notEqual(fresh.reason, 'quiet');
        assert.equal(fresh.quietBasis, undefined);
      }
    });
  }
  await t.test('a change during the post-filter walk cannot leave the old list settled', () => {
    assert.ok(result.changedAt >= 0.109);
    assert.equal(result.lateRead, 4);
    assert.equal(result.fresh, !result.old);
    assert.ok(result.settled === false || result.fresh, 'the obsolete list was marked settled');
  });
  await t.test('both private walks get only the time left and neither replaces a final read on expiry', () => {
    assert.equal(result.samples.length, 2);
    assert.ok(result.samples.every(seconds => seconds > 0 && seconds < 0.16));
    assert.deepEqual(result.reads, [1, 2, 3]);
    assert.equal(result.capped, true);
    assert.equal(result.finalFresh, true);
    assert.equal(result.skipped, true);
    assert.ok(result.finalBudgets.every(seconds => seconds > 2));
    assert.equal(result.finalBudgets.length, 3);
  });
});
