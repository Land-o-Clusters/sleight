import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GANC1 case 5: native double reads reject reuse, reparenting and exit, including second-read mutants', {
  skip: process.platform !== 'darwin', timeout: 300000,
}, t => {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-ganc1-native-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const production = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverProcessFacts.swift', import.meta.url), 'utf8');
  const fixture = readFileSync(new URL('./fixtures/ganc1-process-facts.swift', import.meta.url), 'utf8');
  const variants = [
    ['base', production],
    ['drop-second-read', production.replace('let after = info(current)', 'let after = Optional(before)')],
    ['drop-ppid-check', production.replace(', before.ppid == after.ppid else', ' else')],
  ];
  for (const [name, body] of variants) {
    if (name !== 'base') assert.notEqual(body, production);
    const source = join(root, `${name}.swift`), binary = join(root, name);
    writeFileSync(source, body + '\n' + fixture);
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(built.status, 0, built.stderr);
    const run = mode => {
      const result = spawnSync(binary, [mode], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
      assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout);
    };
    assert.equal(run('stable').rows, 2);
    assert.equal(run('gone').resolved, false); assert.equal(run('pathless').resolved, false);
    for (const mode of ['start', 'ppid']) {
      const result = run(mode);
      assert.equal(result.resolved, name === 'drop-second-read' || name === 'drop-ppid-check' && mode === 'ppid', `${name}: ${mode}`);
    }
    if (name === 'base') assert.equal(run('stable').reads, 4);
    t.diagnostic(`GANC1 native ${name}: compiler exit=0; reuse and reparent assertions ${name === 'base' ? 'pass' : 'detect mutant'}`);
  }
});
