import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { testProcessOptions, testRunnerArgs } from '../scripts/test-tiers.mjs';
import { deadlineSeconds } from './helpers/file-deadline.mjs';
import { paritySession } from './helpers/parity-session.mjs';

const cap = 2;
const parity = new URL('./helpers/parity-session.mjs', import.meta.url).href;
const common = `
import test from 'node:test';
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { paritySession } from '${parity}';
function record(pid) { appendFileSync(process.env.PIDS, pid + '\\n'); }
record(process.pid);
`;

const blocked = `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);`;
const leaked = `
test('passing file abandons a child with no inherited pipes', () => {
  const child = spawn('/bin/sleep', ['10'], { stdio: 'ignore' });
  record(child.pid);
  child.unref();
});`;
const pipe = `
test('failed file leaves a writer on the runner pipe', () => {
  const child = spawn('/bin/sleep', ['10'], { stdio: 'inherit' });
  record(child.pid);
  child.unref();
  throw Error('failed with inherited pipe');
});`;
const descendant = `
test('grandchild keeps the file open', async () => {
  const child = spawn(process.execPath, ['-e', \`
    const { spawn } = require('node:child_process');
    const grandchild = spawn('/bin/sleep', ['10'], { stdio: 'ignore' });
    require('node:fs').appendFileSync(process.env.PIDS, grandchild.pid + '\\\\n');
  \`], { stdio: 'ignore' });
  record(child.pid);
  await new Promise(resolve => child.once('exit', resolve));
});`;

function brokenSession(fault) {
  return `
test('RT19B injected ${fault}', async t => {
  const clientIn = new PassThrough(), clientOut = new PassThrough();
  const child = spawn('/bin/sleep', ['10'], { stdio: 'ignore' });
  record(child.pid);
  const runtime = { serverIn: clientIn, serverOut: clientOut,
    close: () => ${fault === 'stuck close' ? 'new Promise(() => {})' : 'Promise.resolve()'} };
  const session = paritySession({ label: 'fixture', clientIn, clientOut, runtime, children: () => [child],
    deliver: message => message.result, closeMs: 200, replyMs: 400 });
  t.after(session.close);
  ${fault === 'stuck close' ? '' : `
    const reply = session.call('js');
    ${fault === 'stream loss' ? 'clientOut.destroy();' : ''}
    await reply;
  `}
});`;
}

async function checkFailure(t, source, expected, count, { passingFile = false } = {}) {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-file-deadline-')));
  const hanging = join(root, 'a-hanging.test.mjs'), next = join(root, 'b-next.test.mjs');
  writeFileSync(hanging, common + source);
  writeFileSync(next, "import test from 'node:test'; test('following file ran', () => {});");
  const env = { ...process.env, TEST_FILE_DEADLINE_S: String(cap), PIDS: join(root, 'pids'),
    NODE_OPTIONS: testProcessOptions() };
  delete env.NODE_TEST_CONTEXT;
  const started = performance.now();
  const args = testRunnerArgs([hanging, next], 1, ['--test-reporter=tap']);
  const result = spawnSync(process.execPath, args, {
    encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', env,
  });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.match(output, expected);
  assert.match(output, /^ok \d+ - following file ran$/m);
  if (passingFile) {
    assert.match(output, /^# pass 2$/m);
    assert.match(output, /^# fail 0$/m);
    assert.doesNotMatch(output, /file deadline:/);
  } else {
    assert.match(output, /^# pass 1$/m);
    assert.match(output, /^# fail 1$/m);
  }
  const pids = readFileSync(env.PIDS, 'utf8').trim().split('\n').map(Number);
  assert.equal(pids.length, count);
  assert.equal(new Set(pids).size, count);
  for (const pid of pids) {
    assert.ok(pid > 0);
    // Group exit and reaping of an orphan by init can be observed in either order.
    for (;;) {
      try { process.kill(pid, 0); }
      catch (error) { assert.equal(error.code, 'ESRCH'); break; }
      assert.ok(performance.now() - started < cap * 1000 + 5000, `owned pid ${pid} survived`);
      await delay(20);
    }
  }
  const ms = performance.now() - started;
  t.diagnostic(`${ms.toFixed(0)} ms including following file, ${count} owned processes`);
  assert.ok(ms < cap * 1000 + 5000, `deadline or cleanup exceeded budget: ${ms} ms`);
}

const expired = /file deadline: .*a-hanging\.test\.mjs ran past 2 s/;
test('a leaked child fails the runner even when both files pass', { skip: process.platform === 'win32' },
  t => checkFailure(t, leaked, /file cleanup: .*a-hanging\.test\.mjs left a running descendant/, 2, { passingFile: true }));

for (const [name, source, expected, count] of [
  ['blocked loop before test registration', blocked, expired, 1],
  ['child and grandchild', descendant, expired, 3],
  ['inherited pipe after leader exit', pipe, /failed with inherited pipe/, 2],
  ['lost reply', brokenSession('lost reply'), /fixture reply 1 \(js\) timed out/, 2],
  ['stream loss', brokenSession('stream loss'), /fixture reply 1 \(js\): stream close/, 2],
  ['stuck close', brokenSession('stuck close'), /fixture runtime close timed out/, 2],
]) test(name + ' fails within the cap plus 5 s, leaves no children and frees its slot',
  { skip: process.platform === 'win32' }, t => checkFailure(t, source, expected, count));

test('measured defaults cover long native fixtures and invalid timers fail closed', () => {
  assert.equal(deadlineSeconds('tests/runtime-parity-rt19b.test.mjs'), 300);
  for (const rig of ['cast4-native', 'humans', 'engineers']) {
    const file = 'tests/character-rig-' + rig + '.test.mjs';
    assert.equal(deadlineSeconds(file), 220);
    assert.equal(deadlineSeconds(file, '12'), 12);
  }
  assert.equal(deadlineSeconds('tests/character-rig.test.mjs'), 300);
  assert.equal(deadlineSeconds('tests/ggconvA-route-replay.test.mjs'), 900);
  assert.equal(deadlineSeconds('tests/hand-stage.test.mjs'), 1200);
  assert.equal(deadlineSeconds('tests/hand-area-protection.test.mjs'), 1800);
  for (const bad of ['0', '-1', 'NaN', 'Infinity', '2147484']) assert.throws(() => deadlineSeconds('file', bad), /invalid/);
});

test('every ggconvA job file keeps the split entry\'s 900 s limit, by relative or absolute path', () => {
  const directory = new URL('../scripts/ggconvA-jobs/', import.meta.url);
  const jobs = readdirSync(directory).filter(name => name.endsWith('.test.mjs'));
  assert.deepEqual(jobs.sort(), ['gsel9-closed-select']
    .map(name => name + '.test.mjs'));
  for (const name of jobs) {
    assert.equal(deadlineSeconds('scripts/ggconvA-jobs/' + name), 900, name);
    assert.equal(deadlineSeconds(new URL(name, directory).pathname), 900, name);
  }
});

test('relay stream loss rejects every pending ID and a stuck bridge still closes the runtime once', async () => {
  const clientIn = new PassThrough(), clientOut = new PassThrough();
  let closed = 0;
  const runtime = { serverIn: new PassThrough(), serverOut: new PassThrough(), close() { closed++; } };
  const session = paritySession({ label: 'relay', clientIn, clientOut, runtime, children: () => [],
    bridge: { close: () => new Promise(() => {}) }, closeMs: 100 });
  const pending = [1, 2].map(id => assert.rejects(session.call('js'), new RegExp('reply ' + id + ' .*stream error')));
  runtime.serverOut.destroy(Error('stream error'));
  await Promise.all(pending);
  await assert.rejects(session.call('js'), /reply 3 .*stream error/);
  const closing = session.close();
  assert.equal(session.close(), closing);
  await assert.rejects(closing, /bridge close timed out/);
  assert.equal(closed, 1);
});
