import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { supervise, wallBudget, collectApps } from '../bench/h2h/supervisor.mjs';
import { commandFor, plan } from '../bench/h2h/bank.mjs';

test('wall cap includes the actual task timeout, setup, grade and cleanup', () => {
  for (const [index, agent] of [[0, 300000], [2, 360000], [3, 720000], [6, 480000]]) {
    const row = plan().filter(r => r.arm === 'axline')[index];
    assert.equal(wallBudget(commandFor(row, '/out'), row.task), 180000 + agent + 60000 + 120000);
  }
});

for (const cause of ['wall', 'away', 'disconnect', 'crash', 'normal']) test('watchdog collects runner and detached groups on ' + cause, async () => {
  const child = Object.assign(new EventEmitter(), { pid: 51, stdio: [null, null, null, new PassThrough()] });
  const controller = new AbortController(), signals = [], live = new Set([-51, -52]);
  let marker = true;
  const close = code => { live.delete(-51); child.stdio[3].end(); child.emit('close', code, code === null ? 'SIGKILL' : null); };
  const result = await supervise({ call: { command: 'fake', args: [] }, signal: controller.signal,
    wallMs: cause === 'wall' ? 5 : 1000, graceMs: 10, pollMs: 2, present: () => marker,
    launch: (command, args, options) => {
      assert.equal(options.detached, true);
      assert.equal(options.env.H2H_SUPERVISED, '1');
      setImmediate(() => {
        child.stdio[3].write('{"start":52}\n{"start":53}\n{"end":53}\n');
        if (cause === 'away') marker = false;
        if (cause === 'disconnect') controller.abort();
        if (cause === 'crash') close(null);
        if (cause === 'normal') {
          child.stdio[3].write('{"end":52}\n');
          live.delete(-52);
          close(0);
        }
      });
      return child;
    },
    kill(pid, sig) {
      if (!live.has(pid)) throw Object.assign(Error(), { code: 'ESRCH' });
      if (sig) signals.push([pid, sig]);
      if (sig === 'SIGKILL') { live.delete(pid); if (pid === -51) close(null); }
    }, collect: async () => ({ exited: true }) });
  assert.equal(result.groupClean, true);
  assert.equal(live.size, 0);
  if (cause === 'normal') assert.deepEqual(signals, []);
  else {
    if (cause !== 'crash') {
      assert.equal(result.cancelled, { wall: 'TRIAL_WALL_TIMEOUT', disconnect: 'CANCELLED', away: 'OWNER_AWAY_REQUIRED' }[cause]);
      assert.deepEqual(signals.slice(0, 2), [[-51, 'SIGINT'], [-51, 'SIGKILL']]);
    }
    assert.ok(signals.some(([pid, sig]) => pid === -52 && sig === 'SIGKILL'));
    assert.ok(!signals.some(([pid]) => pid === -53));
  }
});

test('recovery requires a cold launch, bundle and birth match, plus the Firefox profile', async () => {
  const item = { pid: 100, bundle: 'com.apple.Safari', launched: true, running: false, processStartedAtMs: 1234 };
  const calls = [];
  const deps = { inspect: app => ({ ...app, alive: !calls.length }), terminate: app => calls.push(app.pid), wait: async () => {} };
  await collectApps([{ ...item, running: true }], 'away', deps);
  assert.equal((await collectApps([item], 'away', { ...deps, inspect: () => ({ ...item, alive: true, processStartedAtMs: 4567 }) })).exited, false);
  assert.equal((await collectApps([{ ...item, firefox: { executable: 'Firefox', profileRoot: '/fresh' } }], 'away',
    { ...deps, list: () => [{ pid: 100, args: 'Firefox -profile /other', startedMs: 1234 }] })).exited, false);
  assert.deepEqual(calls, []);
  assert.equal((await collectApps([item], 'away', deps)).exited, true);
  assert.deepEqual(calls, [100]);
});

import { watchedTrial } from '../bench/h2h/supervisor.mjs';
import { openSync, closeSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

test('the real watchdog IPC and ownership pipe survive a shell and clean environment, with an inert Node child', async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-watch-')));
  const away = join(dir, 'marker'), log = join(dir, 'log');
  writeFileSync(away, '');
  const fd = openSync(log, 'wx');
  try {
    const call = { native: true, command: '/bin/sh', args: ['-c',
      'env -i H2H_SUPERVISED="$H2H_SUPERVISED" "$1" -e "$2" & wait $!', 'fixture', process.execPath,
      'if(process.env.H2H_SUPERVISED!=="1")process.exit(2);require("node:fs").writeSync(3,"{}\\n");console.log("ok")'] };
    const record = await watchedTrial(call, 'fixture', away, new AbortController().signal, dir, { PATH: '/usr/bin:/bin' }, fd);
    assert.equal(record.code, 0, readFileSync(log, 'utf8'));
    assert.equal(record.groupClean, true);
    assert.equal(readFileSync(log, 'utf8').trim(), 'ok');
  } finally { closeSync(fd); }
});

import { runningUsage } from '../bench/h2h/usage.mjs';
test('a runner killed before result leaves the watchdog its last complete usage update', async () => {
  const pipe = new PassThrough();
  const child = Object.assign(new EventEmitter(), { pid: 33, stdio: [null, null, null, pipe] });
  const checkpoint = runningUsage(usd => pipe.write(JSON.stringify({ cost: { usd, source: 'stream' } }) + '\n'));
  const record = await supervise({ call: { command: 'fake', args: [] }, signal: new AbortController().signal,
    wallMs: 500, present: () => true, collect: async () => ({ exited: true }),
    kill() { throw Object.assign(Error(), { code: 'ESRCH' }); },
    launch() {
      setImmediate(() => {
        const line = JSON.stringify({ type: 'assistant', message: { id: 'm', usage: { input_tokens: 1000, output_tokens: 100 } } });
        checkpoint(line.slice(0, 6));
        checkpoint(line.slice(6) + '\n' + line + '\n{"type":');
        pipe.end();
        child.emit('close', null, 'SIGKILL');
      });
      return child;
    } });
  assert.deepEqual(record.usage, { usd: 0.00015, source: 'stream' });
});

test('the watchdog charges only the final checkpoint to a private fixture ledger', async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-bill-')));
  const away = join(dir, 'marker'), log = join(dir, 'log');
  writeFileSync(away, '');
  const fd = openSync(log, 'wx');
  try {
    const call = { native: true, command: process.execPath, args: ['-e', `
      for (const cost of [{ usd: 0.01, source: 'stream' }, { usd: 0.03, source: 'modelUsage', final: true }])
        require('node:fs').writeSync(3, JSON.stringify({ cost }) + '\\n');
    `] };
    const record = await watchedTrial(call, 'fixture', away, new AbortController().signal, dir,
      { HOME: dir, PATH: '/usr/bin:/bin' }, fd, dir);
    assert.equal(record.code, 0, readFileSync(log, 'utf8'));
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'usage.json'))), { usd: 0.03, source: 'modelUsage' });
    assert.equal(JSON.parse(readFileSync(join(dir, 'Library/Logs/sleight/bench-api-spend.json'))).usd, 0.03);
  } finally { closeSync(fd); }
});

test('a code-one harness crash still checks LaunchServices apps outside the process group', async () => {
  const pipe = new PassThrough(), child = Object.assign(new EventEmitter(), { pid: 33, stdio: [null, null, null, pipe] });
  const app = { pid: 81, launched: true, running: false, bundle: 'com.apple.Safari', processStartedAtMs: 2345 };
  const record = await supervise({ call: { command: 'fake', args: [] }, signal: new AbortController().signal,
    wallMs: 500, present: () => true, collect: async apps => { assert.deepEqual(apps, [app]); return { exited: false }; },
    kill(pid, signal) {
      if (pid === 81) { assert.equal(signal, 0); return; }
      throw Object.assign(Error(), { code: 'ESRCH' });
    },
    launch() {
      setImmediate(() => { pipe.write(JSON.stringify({ app }) + '\n'); pipe.end(); child.emit('close', 1, null); });
      return child;
    } });
  assert.equal(record.cleanup.exited, false);
  assert.equal(record.groupClean, false);
});
