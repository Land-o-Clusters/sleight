import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { routeReplayJobs } from '../scripts/test-tiers.mjs';
import { harnesses } from './helpers/ggconvA-route-replays.mjs';
import { applyGateRoute, routeMutants } from './helpers/ggconvA-gate-route.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { compileReplay } from './helpers/replay-build.mjs';

test('the tier splits only selected route replays and schedules every harness once', () => {
  const entry = 'tests/ggconvA-route-replay.test.mjs';
  const plain = Object.keys(harnesses).map(name => `tests/${name}.test.mjs`);
  const files = [entry, ...plain];
  const jobs = routeReplayJobs([entry], 'darwin', {});
  assert.deepEqual(jobs.map(job => basename(job, '.test.mjs')).sort(), Object.keys(harnesses).sort());
  for (const job of jobs) assert.ok(readFileSync(new URL('../' + job, import.meta.url), 'utf8')
    .includes(`registerRouteReplays('${basename(job, '.test.mjs')}')`));
  assert.deepEqual(routeReplayJobs(files, 'darwin', {}), [...jobs, ...plain]);
  assert.deepEqual(routeReplayJobs(plain, 'darwin', {}), plain);
  assert.deepEqual(routeReplayJobs(files, 'darwin', { GGCONVA_ROUTE_ONLY: 'gsel9-closed-select' }), files);
  assert.deepEqual(routeReplayJobs(files, 'linux', {}), files);
});

test('every gate route mutant still edits the reviewed source and rejects a stale anchor', () => {
  const source = macDriverReplaySource();
  const baseline = applyGateRoute(source, '');
  for (const [name, [anchor]] of Object.entries(routeMutants)) {
    assert.notEqual(applyGateRoute(source, name), baseline, name);
    assert.throws(() => applyGateRoute(source.replace(anchor, ''), name), /route mutant anchor/);
    assert.throws(() => applyGateRoute(source + anchor, name), /route mutant anchor/);
  }
});

function fixture(t) {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-replay-build-')));
  const builds = [];
  function attempt({ text = 'control', nice = true, tool = 'swift+sdk', env = {}, fail = false,
    name = 'main.swift', module = 'proof' } = {}) {
    const dir = mkdtempSync(join(root, 'worker-'));
    const path = join(dir, name), output = join(dir, module);
    writeFileSync(path, text);
    const event = compileReplay(path, output, { nice }, {
      env: { NODE_TEST_SWIFT_CACHE_ROOT: root, ...env }, identify: () => tool,
      compile(command, args, options) {
        const input = args.at(-3), binary = args.at(-1);
        builds.push({ input, binary, env: options.env });
        if (fail) return { status: 1, stderr: 'compiler failed' };
        writeFileSync(binary, 'executable ' + readFileSync(input), { mode: 0o700 });
        return { status: 0 };
      },
    });
    return { event, output };
  }
  return { builds, attempt };
}

const posix = { skip: process.platform === 'win32' };
test('the gate and plain workers share only exact builds, with distinct executable copies', posix, t => {
  const { builds, attempt } = fixture(t);
  const gate = attempt({ env: { GGCONVA_GATE_ROUTE: '1', GGCONVA_GATE_LOG: 'private', NODE_TEST_WORKER_ID: '9' } });
  const plain = attempt({ env: { NODE_TEST_WORKER_ID: '3' } });
  assert.deepEqual([gate.event, plain.event, builds.length], ['compiled', 'shared', 1]);
  assert.equal(builds[0].env.GGCONVA_GATE_ROUTE, undefined);
  assert.deepEqual(readFileSync(gate.output), readFileSync(plain.output));
  assert.equal(new Set([gate.output, plain.output, builds[0].binary].map(path => statSync(path).ino)).size, 3);
  for (const delta of [{ text: 'broken' }, { nice: false }, { name: 'other.swift' }, { module: 'broken' },
    { tool: 'another sdk' }, { env: { SDKROOT: 'other' } }]) assert.equal(attempt(delta).event, 'compiled');
  const active = { env: { GGCONVA_ROUTE_MUTANT: 'k1-skip-gate' } };
  attempt(active); attempt(active);
  assert.equal(builds.length, 9);
});

test('failed compilation and changed staged bytes or binaries cannot supply a hit', posix, t => {
  const { builds, attempt } = fixture(t);
  assert.throws(() => attempt({ fail: true }), /compiler failed/);
  assert.throws(() => attempt(), /compilation failed/);
  attempt({ text: 'other' });
  writeFileSync(builds.at(-1).binary, 'changed');
  assert.throws(() => attempt({ text: 'other' }), /binary changed/);
  attempt({ text: 'staged' });
  const staged = builds.at(-1).input;
  chmodSync(staged, 0o600);
  writeFileSync(staged, 'changed');
  assert.throws(() => attempt({ text: 'staged' }), /source changed/);
  assert.equal(builds.length, 3);
});
