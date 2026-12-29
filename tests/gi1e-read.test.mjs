import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('gi1e reads a fresh root once per closing proof', { skip: process.platform !== 'darwin', timeout: 480000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gi1e-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'read.swift'), binary = join(root, 'read');
  let source = macDriverSource();
  function replace(from, to) {
    assert.equal(source.split(from).length, 2, from);
    source = source.replace(from, () => to);
  }
  replace('\ndriverMain()', '\n' + await readFile(new URL('./fixtures/gi1e-read.swift', import.meta.url), 'utf8'));
  replace('if let fake = fake {\n            // Only --fixture',
    'if let original = fake {\n            let fake = try trace.attributes(original, names: names, request: request)\n            // Only --fixture');
  replace('return driverFixtureWindowOwner(fake, sample: sample)',
    'return driverFixtureWindowOwner(trace.owner(fake), sample: sample)');
  // Fake AX uses frame dictionaries instead of AXValues. Count and fault the
  // closing sample only, leaving the initial frame and digest geometry live.
  const frame = 'guard let x = frame["x"] as? Double, let y = frame["y"] as? Double,';
  replace(frame, `if fake?["key"] as? String == "root", trace.closingFrame {
                trace.closingFrame = false
                if cached == nil { trace.rootSamples.append("AXPosition,AXSize") }
                if trace.scenario == "frame-drift" { return .zero }
                if trace.scenario == "frame-failed" { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement2) }
            }
            ${frame}`);
  await writeFile(path, source);
  const compiled = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path',
    join(root, 'modules'), path, '-o', binary], { encoding: 'utf8', timeout: 420000, killSignal: 'SIGKILL' });
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = spawnSync(binary, [], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(run.status, 0, run.stderr);
  const rows = run.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 17);
  for (const { name, seed, cold, candidate, settle, settleProtected, settleCalls } of rows) await t.test(name, () => {
    t.diagnostic(JSON.stringify({ name, seed: seed.calls, cold: cold.calls, offered: candidate.calls, settleCalls,
      samples: candidate.rootSamples, reused: candidate.reused, identities: candidate.identities }));
    assert.equal(candidate.canonical, cold.canonical, name);
    for (const arm of [seed, cold, candidate]) {
      assert.equal(arm.protected, 0, name);
      assert.equal(arm.effects, 0, name);
    }
    assert.equal(settleProtected, 0, name);
    assert.equal(candidate.identities, cold.identities, name);
    assert.equal(candidate.reused, name === 'stable', name);
    const read = JSON.parse(candidate.canonical);
    if (name === 'stable') {
      assert.match(read.text, /Current sibling[\s\S]*Next sibling[\s\S]*Protected payload/);
      assert.ok(settle.complete && seed.proof && candidate.proof);
    }
    if (name === 'secure') {
      assert.match(read.text, /<redacted>/);
      assert.doesNotMatch(read.text, /Protected payload/);
      assert.equal(candidate.proof, false);
    }
    if (name === 'sheet') assert.equal(settle.sheet, true);
    if (name === 'replacement') assert.equal(read.rows.at(-1).key, 'replacement');
    if (name === 'heading') assert.match(JSON.stringify(read.document), /heading H3/);
    if (name === 'foreign' || name === 'stall') {
      assert.equal(read.incompleteSubtrees[0].reason, name === 'foreign' ? 'foreign-pid' : 'unreadable-node');
      assert.ok(settle.faulted);
    }
    if (name === 'failed' || name === 'incomplete') {
      assert.ok(settle.faulted && !settle.complete);
      assert.equal(read.attributeFaults, name === 'failed' ? 1 : 0);
    }
    if (name === 'stop' || name === 'cancel') {
      for (const reply of [read, settle]) {
        assert.equal(reply.fault, name === 'stop' ? 'USER_STOPPED' : 'PERSON_TOOK_OVER');
        assert.ok(reply.site > 0);
      }
    }
  });
  await t.test('the seed and the accepted reuse each pay for one closing root batch', () => {
    const { seed, candidate } = rows.find(row => row.name === 'stable');
    for (const arm of [seed, candidate]) assert.deepEqual(arm.rootSamples, ['AXRole,AXPosition,AXSize']);
  });
});
