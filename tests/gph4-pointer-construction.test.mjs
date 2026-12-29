import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';

let binary;
before(t => {
  if (process.platform !== 'darwin') return;
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gph4-')));
  const anchor = '    private static func buildPointerPairs(';
  const body = replaceOnce(macDriverReplaySource(), anchor, `    static func constructionClick(location: DriverGatePointerLocation, window: UInt32, pid: pid_t) throws -> [CGEvent] {
        let pair = try buildPointerPairs(.left, count: 1, command: false, location: location, window: window, pid: pid).pairs[0]
        return [pair.down, pair.up]
    }

    static func constructionWheel(location: DriverGatePointerLocation, window: UInt32, pid: pid_t) throws -> CGEvent {
        try PointerBridge().event(type: .scrollWheel, button: .left, count: 0, command: false, delta: ScrollDelta(x: 0, y: -500),
            location: location, window: window, pid: pid)
    }

${anchor}`);
  const entry = readFileSync(new URL('./fixtures/gph4-pointer-construction.swift', import.meta.url), 'utf8');
  const source = join(root, 'Construction.swift');
  writeFileSync(source, replaceOnce(body, '\ndriverMain()\n', '\n' + entry));
  binary = join(root, 'construction');
  const build = spawnSync('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
    '-D', 'SLEIGHT_DRIVER_FIXTURES', '-parse-as-library', '-module-cache-path', join(root, 'modules'),
    source, '-o', binary],
  { encoding: 'utf8', timeout: 180000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  assert.equal(build.status, 0, build.stderr || String(build.error));
});

test('GPH4 raw and production constructors report window fields without posting', { skip: process.platform !== 'darwin' }, t => {
  const run = spawnSync(binary, [], { input: '{"mode":"construct-only"}\n',
    encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.equal(run.status, 0, run.stderr || String(run.error));
  const result = JSON.parse(run.stdout);
  assert.equal(result.posts, 0);
  assert.equal(result.rows.length, 12);
  for (const name of ['click', 'move', 'entered']) {
    const samples = result.rows.filter(row => row.name === name);
    const at = stage => samples.find(row => row.stage === stage);
    assert.equal(at('constructor').nsWindow, 42);
    assert.deepEqual([at('constructor').window91, at('constructor').window92], [0, 0]);
    for (const stage of ['explicit', 'back-to-type']) {
      assert.deepEqual([at(stage).window91, at(stage).window92], name === 'entered' ? [0, 0] : [42, 42]);
    }
    assert.deepEqual([at('as-click').window91, at('as-click').window92], [42, 42]);
  }
  assert.deepEqual(result.gatedClick, [
    { type: 1, targetPID: 321, window91: 42, window92: 42 },
    { type: 2, targetPID: 321, window91: 42, window92: 42 },
  ]);
  // The app finds a wheel's window by this number. Without it a Chrome page gets no wheel at all.
  assert.deepEqual(result.gatedWheel, { type: 22, targetPID: 321, nsWindow: 42, vertical: -500 });
  t.diagnostic(JSON.stringify(result));
});

test('GPH4 construct-only executable rejects every other mode without output', { skip: process.platform !== 'darwin' }, () => {
  for (const input of ['{}', '{"mode":"live"}', '{"mode":"construct-only","post":true}']) {
    const run = spawnSync(binary, [], { input: input + '\n', encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
    assert.equal(run.status, 64);
    assert.equal(run.stdout, '');
  }
});
