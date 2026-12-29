import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { probeOptions, probePlan, probeSource } from '../bench/gnt2-table-probe.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GNT2 probe requires owner-away marker and an exact existing fixture binding', () => {
  const args = ['--owner-away-file', join(tmpdir(), 'owner-away'), '--window-id', '7', '--process-start', '1.2'];
  const options = probeOptions([...args, '--dry-run']);
  assert.equal(options.dryRun, true);
  assert.equal(probePlan(options).screenCapture, false);
  assert.equal(probePlan(options).documentText, false);
  for (const invalid of [[], args.slice(0, 2), [...args, '--capture'], [...args, '--window-id', '8']])
    assert.throws(() => probeOptions(invalid));
});

test('GNT2 probe compiles and dumps its contract without reading or opening windows',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gnt2-probe-test-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = await probeSource(), path = join(root, 'main.swift'), binary = join(root, 'probe');
    const probe = source.slice(source.lastIndexOf('// App-specific diagnostic only.'));
    assert.doesNotMatch(probe, /kAXValueAttribute|kAXSelectedTextAttribute|registerCapture\(|\.activate\(|AXRaise/);
    assert.match(probe, /kAXRoleAttribute/); assert.match(probe, /kAXTitleAttribute/);
    await writeFile(path, source);
    const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);
    t.diagnostic('probeBinaryBytes=' + (await stat(binary)).size);
    const dump = spawnSync(binary, ['--dump'], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(dump.status, 0, dump.stderr);
    assert.deepEqual(JSON.parse(dump.stdout), { screenCapture: false, treeFields: ['role', 'label'] });
  });
