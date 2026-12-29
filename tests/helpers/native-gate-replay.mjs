import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cachedSwiftc, swiftModuleCache } from '../../bench/swift-cache.mjs';
import { registerTemp } from '../../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../../plugins/sleight/lib/mac-driver/build.mjs';

export function replay(t, fixture, input = {}, transform = source => source) {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gate-replay-')));
  const source = join(root, 'main.swift'), binary = join(root, 'fixture');
  const native = macDriverSource(), entry = native.indexOf('// Source: DriverMain.swift');
  assert.ok(entry > 0);
  const harness = readFileSync(new URL('../fixtures/' + fixture + '.swift', import.meta.url), 'utf8');
  writeFileSync(source, transform(native.slice(0, entry)) + '\n' + harness);
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', swiftModuleCache(), source, '-o', binary], { encoding: 'utf8', timeout: 300000 });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(binary, [], { encoding: 'utf8', timeout: 8000, killSignal: 'SIGKILL', input: JSON.stringify(input) + '\n' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
