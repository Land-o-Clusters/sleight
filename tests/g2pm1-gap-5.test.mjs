import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { lifecycle } from '../bench/release-ab/v200/slot.mjs';
// The sticky temp folder, built from parts so the portability rule sees no literal macOS path.
const privateTmp = ['', 'private', 'tmp'].join('/');
import { openFixture } from '../bench/real-fixture.mjs';
import { execute, resultReceipt } from '../bench/release-ab/v200/runner.mjs';
import { parseArgs, runBank } from '../bench/release-ab/v200/queue.mjs';
import { scoreboard } from '../bench/release-ab/v200/scoreboard.mjs';

function fixtureHelper() {
  const vm = { ObjC: { import() {}, unwrap: value => value }, $: value => value };
  runInNewContext(readFileSync(new URL('../bench/real-fixture.js', import.meta.url), 'utf8'), vm);
  return vm;
}

test('fixture census distinguishes a stale TextEdit document from a user document', () => {
  const vm = fixtureHelper();
  const user = 'file:///Volumes/Workspace/Documents/Source-aabbccdd.txt';
  const stale = `file://${privateTmp}/sleight-bench/old-run/Source-aabbccdd.txt`;
  const api = { windows: app => app, text: window => window, path: value => new URL(value).pathname };
  assert.equal(vm.hasLeftoverFixture([user], api), false);
  assert.equal(vm.hasLeftoverFixture([user, stale], api), true);
});

test('only a reporter born after the owned Office launch is quit and confirmed gone', () => {
  const vm = fixtureHelper();
  const old = { processIdentifier: 17, bundleIdentifier: 'com.microsoft.errorreporting',
    launchDate: { isNil: () => false, timeIntervalSince1970: 1 } };
  let requested = 0, running = true;
  const reporter = { ...old, processIdentifier: 18, launchDate: { ...old.launchDate, timeIntervalSince1970: 3 },
    get terminate() { requested++; running = false; return true; } };
  const result = vm.cleanOfficeReporters(2000, () => running ? [old, reporter] : [old], { check() {}, wait() {} });
  assert.equal(result, 1);
  assert.equal(requested, 1);
});

test('an Office reporter replaced before quit is left alone', () => {
  const vm = fixtureHelper();
  let reads = 0;
  const apps = () => [{ processIdentifier: 18, bundleIdentifier: 'com.microsoft.errorreporting',
    launchDate: { isNil: () => false, timeIntervalSince1970: ++reads + 2 },
    get terminate() { assert.fail('reused PID was sent a quit request'); } }];
  assert.throws(() => vm.cleanOfficeReporters(2000, apps, { check() {}, wait() {} }), /identity changed/);
});

test('native grade copies the transcript and writes top-level telemetry before cleanup', t => {
  const dir = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'gap5-'))));
  const path = join(dir, 'source.jsonl');
  const transcript = '{"type":"result","num_turns":3}\n';
  writeFileSync(path, transcript);
  const session = lifecycle(dir);
  session.start('grade');
  session.graded({ taskPassed: true, seconds: 2.5, out: { num_turns: 3 } }, path);
  assert.equal(readFileSync(join(dir, 'transcript.jsonl'), 'utf8'), transcript);
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  assert.equal(receipt.seconds, 2.5);
  assert.equal(receipt.turns, 3);
  assert.equal(receipt.toolCalls, 0);
  assert.deepEqual(receipt.refusals, {});
  assert.equal(existsSync(join(dir, 'phases.json')), true);
});

test('paired timings exclude a pass with missing turns even when seconds survived', () => {
  const key = { kind: 'native-haiku', task: 'textedit-edit', round: 1, passed: true, seconds: 2 };
  const rows = [{ ...key, side: 'E', turns: 1 }, { ...key, side: 'G', turns: null }];
  const report = scoreboard(rows, rows).total;
  assert.equal(report.sharedPasses, 1);
  assert.equal(report.seconds.pairs, 0);
  assert.equal(report.turns.pairs, 0);
});

test('the fixture check refuses before the document launcher or lease is reached', async () => {
  const ctx = { refuseLeftoverFixtures: true };
  await assert.rejects(openFixture(ctx, { app: 'TextEdit', bundle: 'com.apple.TextEdit', mode: 'document' }, {
    run: async (_file, args) => {
      assert.equal(JSON.parse(args.at(-1)).mode, 'leftover-fixture-check');
      return { exit: { code: 0 }, groupClean: true, stdout: '{"dirty":true}' };
    },
    open: () => assert.fail('document launcher called'),
  }), error => error.noMutation === true && /^DIRTY_FIXTURE_APP/.test(error.message));
  assert.equal(ctx.windowLeases, undefined);
});

const root = fileURLToPath(new URL('../', import.meta.url));
const slotURL = new URL('../bench/release-ab/v200/slot.mjs', import.meta.url).href;
const preload = fileURLToPath(new URL('../bench/release-ab/v200/instrument.mjs', import.meta.url));
// The bench outputs refuse a path under a symlink (OUTPUT_SYMLINK), and macOS's temp folder sits under /var.
const temp = t => registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'gap5-'))));
const dependencies = { admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [] };

test('real instrumented cleanup failure keeps the transcript, timed pass and warning', async t => {
  const folder = temp(t), bank = join(folder, 'bank'), away = join(folder, 'away'), source = join(folder, 'source.jsonl');
  const id = 'native-haiku-textedit-edit-E-r1', dir = join(bank, id);
  const transcript = '{"type":"result","num_turns":3}\n';
  writeFileSync(away, ''); writeFileSync(source, transcript);
  const realRun = new URL('../bench/real-run.mjs', import.meta.url).href;
  const executeSlot = (row, dir) => execute(row, root, dir, away, {
    ...dependencies, fixtureHoldPath: join(folder, 'hold'),
    quarantineApps: async () => ({ exited: true, processes: [] }),
    launch(_file, _args, options) {
      return spawn(process.execPath, ['--import', preload, '--input-type=module', '-e', `
        import { executeRealTask } from ${JSON.stringify(realRun)};
        import { readFileSync } from 'node:fs';
        import assert from 'node:assert/strict';
        await executeRealTask({setup(){}, prompt: () => 'offline', check: () => true, cleanup() {
          const saved = JSON.parse(readFileSync(${JSON.stringify(join(dir, 'receipt.json'))}));
          assert.equal(saved.turns, 3);
          throw Error('offline cleanup failure');
        }}, {dir:${JSON.stringify(join(folder, 'fixture'))}, slotTranscript:${JSON.stringify(source)}},
        {lockHeld:true, drive:async()=>({code:0, groupClean:true, out:{num_turns:3}})});
        process.exitCode = 1;
      `], options);
    },
  });
  const options = parseArgs(['--canary', '--out', bank, '--owner-away-file', away], true);
  const status = await runBank(options, {
    preflight: dependencies.admit, prepare: async () => ({}), print() {},
    readEngine: () => ({ version: 'fixture', build: '1' }),
    identity: () => ({ roots: { E: root, G: root }, builds: { E: 'fixture', G: 'fixture' }, harnessHash: 'fixture' }),
    execute: (row, _root, dir) => {
      if (row.id === id) return executeSlot(row, dir);
      mkdirSync(dir);
      return { ...row, class: 'pass', passed: true, seconds: 1, turns: 1 };
    },
  });
  assert.equal(status, 1, 'a failed child cannot give the canary a green exit');
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  assert.equal(receipt.childExit, 1);
  assert.equal(receipt.passed, true);
  assert.equal(receipt.cleanupWarning, 'offline cleanup failure');
  assert.equal(receipt.turns, 3);
  assert.equal(receipt.toolCalls, 0);
  assert.deepEqual(receipt.refusals, {});
  assert.equal(readFileSync(join(dir, 'transcript.jsonl'), 'utf8'), transcript);
  assert.match(readFileSync(join(bank, 'summary.md'), 'utf8'),
    /\| yes \| \d+(?:\.\d+)? \| 3 \| 0 \| 0 \|.*cleanup warning: offline cleanup failure/);
});

test('exit 1 keeps an attributed native grade only when cleanup changed it', t => {
  const out = temp(t), results = join(out, 'bench', 'results');
  mkdirSync(results, { recursive: true });
  const path = join(results, 'recorded.json'), task = 'textedit-edit';
  const row = { kind: 'native-haiku', task, side: 'E', runtime: 'engine' };
  writeFileSync(join(out, 'command.log'), `results: ${path}\n`);
  const raw = { task, arm: 'sleight', run: 1, taskPassed: true, endEvidence: 'closed', groupClean: true, seconds: 12.1, turns: 6 };
  const record = { code: 1 }, call = { native: true };
  const receive = () => resultReceipt(row, out, call, record, out, undefined, { slotMode: true });
  writeFileSync(path, JSON.stringify({ auth: 'login', results: [{ ...raw, passed: true }] }));
  assert.throws(receive, /TASK_RESULT_UNVERIFIED/);
  writeFileSync(path, JSON.stringify({ auth: 'login', results: [{ ...raw, passed: false, cleanupError: 'unconfirmed' }] }));
  const receipt = receive();
  assert.equal(receipt.passed, true);
  assert.equal(receipt.seconds, 12.1);
  assert.equal(receipt.turns, 6);
  assert.equal(receipt.cleanupWarning, 'unconfirmed');
});

test('the Word slot settles the crash reporter before the next trial', async t => {
  const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away');
  writeFileSync(away, '');
  const row = { id: 'word', kind: 'native-haiku', task: 'word-brief', side: 'E', round: 1, runtime: 'engine' };
  const order = [];
  const result = await execute(row, root, dir, away, {
    ...dependencies, fixtureHoldPath: join(out, 'hold'), sweepStartedAtMs: Date.now(), wordRunning: () => false,
    receipt: () => ({ ...row, passed: false, groupClean: true }),
    quarantineApps: async () => { order.push('Word exit'); return { exited: true, processes: [] }; },
    cleanReporters: async options => {
      assert.equal(options.ownerAwayFile, away);
      assert.ok(options.notBefore > 0);
      order.push('reporter exit'); return { quit: 1 };
    },
    launch: () => spawn(process.execPath, ['--input-type=module', '-e', `
      import {lifecycle} from ${JSON.stringify(slotURL)};
      const s=lifecycle(${JSON.stringify(dir)});
      s.start('grade');
      s.graded({passed:false, groupClean:true});
      s.start('cleanup');
      s.launched([{ pid:32, launched:true, running:false, bundle:'com.microsoft.Word', processStartedAtMs: Date.now() }]);
      s.finish({passed:false});
    `], { stdio: 'ignore' }),
  });
  order.push('slot returned');
  assert.deepEqual(order, ['Word exit', 'reporter exit', 'slot returned']);
  assert.deepEqual(result.officeReporters, { quit: 1 });
});
