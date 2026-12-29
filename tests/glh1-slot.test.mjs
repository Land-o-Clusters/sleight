import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { fileURLToPath } from 'node:url';
import { classify, slotFacts, sweepStop, lifecycle, quarantine, appFor, saveSlot } from '../bench/release-ab/v200/slot.mjs';
import { runBank } from '../bench/release-ab/v200/queue.mjs';
import { settleLiveLock, settleLeases, receiptLock } from '../bench/release-ab/v200/locks.mjs';
import { execute, resultReceipt } from '../bench/release-ab/v200/runner.mjs';
import { transform } from '../bench/release-ab/v200/instrument.mjs';
import { ENGINE_GROUPS, markdown, plan, score, summary } from '../bench/release-ab/v200/plan.mjs';

const temp = t => registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'glh1-slot-')));
const grade = { passed: false, completeTrace: true };
test('admission stops and interruptions precede a grade; cover rules precede a completed failure', () => {
  const cases = [
    [{ setupFailed: 'error', graded: { passed: true, completeTrace: true } }, 'harness-skip', 1],
    [{ interrupted: 'foreign-input', graded: grade }, 'harness-skip', 2],
    [{ coverAtStart: true, graded: grade }, 'harness-skip', 3],
    [{ systemAlertCover: true, graded: grade }, 'harness-skip', 3],
    [{ coverMidSlot: { alreadyRunning: true }, graded: grade }, 'indeterminate', 4],
    [{ coverMidSlot: { alreadyRunning: false }, graded: grade }, 'glide-fail', 5],
    [{ graded: { passed: true, completeTrace: true } }, 'pass', 5],
    [{ graded: grade, cleanupError: 'bad close' }, 'glide-fail', 5],
    [{ graded: { passed: true, completeTrace: false } }, 'indeterminate', 6],
    [{ refusalText: 'coordinate-pid' }, 'indeterminate', 6],
  ];
  for (const [facts, expected, rule] of cases) assert.deepEqual(classify(facts), { class: expected, rule });
});
test('phase timeouts distinguish setup, agent and cleanup, preserving an earlier grade', () => {
  assert.equal(classify({ timeoutPhase: 'setup' }).class, 'harness-skip');
  assert.equal(classify({ timeoutPhase: 'agent' }).class, 'glide-fail');
  assert.equal(classify({ timeoutPhase: 'cleanup' }).class, 'harness-skip');
  assert.equal(classify({ timeoutPhase: 'cleanup', graded: { passed: true, completeTrace: true } }).class, 'pass');
});
test('only away, hold, foreign input, identity changes and cancel stop a sweep', () => {
  for (const reason of ['OWNER_AWAY_REQUIRED', 'LIVE_HOLD', 'FOREIGN_INPUT', 'CHATGPT_ENGINE_CHANGED', 'BANK_IDENTITY_CHANGED', 'CANCELLED'])
    assert.ok(sweepStop(reason), reason);
  for (const reason of ['CLEANUP_ERROR', 'TRIAL_WALL_TIMEOUT', 'PERMISSION_PROMPT', 'APP_DIALOG', 'CHILD_EXIT_UNEXPECTED'])
    assert.equal(sweepStop(reason), false, reason);
});
test('grade is durable before cleanup starts, and every phase has start, end and result', t => {
  const dir = temp(t), session = lifecycle(dir);
  session.samples({ coverAtStart: true });
  session.start('setup'); session.end('setup', 'ok'); session.start('agent'); session.end('agent', 'ok');
  session.start('grade'); session.graded({ passed: true, seconds: 1 }); session.start('cleanup');
  const during = JSON.parse(readFileSync(join(dir, 'phases.json')));
  assert.equal(during.graded.passed, true);
  assert.equal(during.samples.coverAtStart, true);
  session.end('cleanup', 'bad close');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'phases.json'))).phases.map(p => p.name), ['setup', 'agent', 'grade', 'cleanup']);
  assert.ok(JSON.parse(readFileSync(join(dir, 'phases.json'))).phases.every(p => p.startedAt && p.endedAt && p.result));
});
test('quarantine only terminates cold launched exact lifetimes, then proves exit', async () => {
  const calls = [], launches = [
    { pid: 10, processStartedAtMs: 100, bundle: 'com.microsoft.Word', launched: true, running: false },
    { pid: 11, processStartedAtMs: 101, bundle: 'owner.app', launched: false, running: true },
  ];
  const result = await quarantine(launches, { inspect: async item => ({ ...item, alive: calls.length < 2 }),
    terminate: async (item, force) => { calls.push([item.pid, force]); return { wordForceQuitNoticeClosed: force }; },
    sleep: async () => {} });
  assert.deepEqual(calls, [[10, false], [10, true]]);
  assert.equal(result.exited, true);
  assert.equal(result.processes.length, 1);
  assert.equal(result.processes[0].wordForceQuitNoticeClosed, true);
  assert.equal(appFor({ task: 'word-brief', kind: 'native-haiku' }), 'com.microsoft.Word');
  assert.equal(appFor({ task: 'cc-list-native', kind: 'cc-haiku' }), 'com.apple.finder');
});
test('a changed start time never receives terminate and stays quarantined', async () => {
  const calls = [];
  const result = await quarantine([{ pid: 10, processStartedAtMs: 100, bundle: 'a', launched: true, running: false }], {
    inspect: async () => ({ alive: true, processStartedAtMs: 101, bundle: 'a' }), terminate: async () => calls.push('terminated'), sleep: async () => {},
  });
  assert.equal(result.exited, false);
  assert.deepEqual(calls, []);
});

test('the slot runner scopes the notification observer to engine children', async t => {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url)), away = join(out, 'away');
  writeFileSync(away, 'away');
  for (const row of plan({ smoke: true, paired: true }).filter(r => r.task === 'textedit-edit')) {
    const dir = join(out, row.side);
    await execute(row, root, dir, away, {
      fixtureHoldPath: join(out, 'hold'), admit: async (_away, options) => assert.equal(options.row, row),
      observe: () => ({ close() {} }), boundaries: () => [], receipt: () => ({ passed: true }),
      launch: () => {
        const { engineSlot, harnessHashes } = JSON.parse(readFileSync(join(dir, 'observe-config.json')));
        assert.deepEqual(engineSlot, row.side === 'E' ? { side: 'E', runtimeEnv: 'engine', away } : undefined);
        assert.equal(Object.hasOwn(harnessHashes, 'bench/real-permission.mjs'), row.side === 'E');
        const child = new EventEmitter();
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
      },
    });
  }
});

test('the browser wrapper pins the permission observer only for an engine slot', async t => {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url)), away = join(out, 'away');
  writeFileSync(away, 'away');
  const file = 'bench/real-permission.mjs';
  const hash = createHash('sha256').update(readFileSync(join(root, file))).digest('hex');
  const rows = plan({ smoke: true, paired: true }).filter(row => row.kind === 'safari-haiku' && row.task === 'form-travel');
  assert.deepEqual(rows.map(row => row.side).sort(), ['E', 'G']);
  for (const row of rows) {
    const dir = join(out, row.side), config = join(dir, 'observe-config.json'), wrapper = join(dir, 'rounds.sh');
    await execute(row, root, dir, away, {
      fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [], receipt: () => ({ passed: true }),
      launch: (_command, args) => {
        assert.ok(args.includes(wrapper));
        assert.ok(readFileSync(wrapper, 'utf8').includes(config));
        const { engineSlot, harnessHashes } = JSON.parse(readFileSync(config));
        assert.deepEqual(engineSlot, row.side === 'E' ? { side: 'E', runtimeEnv: 'engine', away } : undefined);
        assert.equal(harnessHashes[file], row.side === 'E' ? hash : undefined);
        const gate = 'bench/fowl/real-gate.mjs';
        assert.match(transform(gate, readFileSync(join(root, gate), 'utf8'), config),
          /await import\('\.\.\/real-permission\.mjs'\)/);
        const child = new EventEmitter();
        queueMicrotask(() => child.emit('close', 0, null));
        return child;
      },
    });
  }
});

test('the three recorded stops get classes while the real queue advances through all 59 slots', async t => {
  // Every input field is copied from the named attempt.json/result.json banks, without adding AX fields.
  const recordings = JSON.parse(readFileSync(new URL('./fixtures/glh1-recorded-stops.json', import.meta.url)));
  const root = fileURLToPath(new URL('../', import.meta.url)), out = temp(t), seen = [];
  const options = { smoke: true, untimed: true, out, candidateRoot: root, ownerAwayFile: join(out, 'away') };
  const code = await runBank(options, { print() {}, identity: () => ({ roots: { G: root }, builds: { G: 'recorded-replay' } }),
    readEngine: () => ({}), preflight: async () => {}, prepare: async () => ({}), execute: async (row, _root, dir) => {
      seen.push(row.id);
      const recorded = recordings.find(item => item.row?.task === row.task || !item.row && row.task === 'form-settings-helium' && row.kind === 'firefox-haiku');
      if (!recorded) { mkdirSync(dir); return { ...row, passed: true, seconds: 1 }; }
      const away = join(out, 'away'); writeFileSync(away, 'away');
      const result = await execute(row, root, dir, away, {
        fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [], wordRunning: async () => false,
        quarantineApps: async () => ({ exited: true, processes: [] }),
        receipt: () => { if (!recorded.row) throw Error(recorded.attempt.cancelled); return { ...row, ...recorded.row }; },
        launch: () => spawn(process.execPath, ['--input-type=module', '-e',
          `import {lifecycle} from ${JSON.stringify(new URL('../bench/release-ab/v200/slot.mjs', import.meta.url).href)};
           import {writeFileSync} from 'node:fs';
           const recording=${JSON.stringify(recorded)};
           writeFileSync(${JSON.stringify(join(dir, 'replay-source.json'))}, JSON.stringify(recording));
           if(recording.row){const s=lifecycle(${JSON.stringify(dir)});s.start('agent');s.start('grade');s.graded(recording.row);
             s.start('cleanup');s.launched(recording.row.fixtureDiagnostics);s.finish(recording.row);}
           else writeFileSync(${JSON.stringify(join(dir, 'phases.json'))},JSON.stringify({phases:[]}));
           process.exitCode=recording.attempt.code;`], { stdio: 'ignore' }),
      });
      assert.equal(JSON.parse(readFileSync(join(dir, 'attempt.json'))).code, recorded.attempt.code);
      return { ...result, recording: recorded.source };
    } });
  assert.equal(code, 1);
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.equal(report.rows.length, 59); assert.equal(report.notRun, 0); assert.equal(report.stopped, null);
  assert.equal(report.rows.find(row => row.task === 'finder-create-folder').class, 'glide-fail');
  assert.equal(report.rows.find(row => row.task === 'word-brief').class, 'glide-fail');
  assert.equal(report.rows.find(row => row.kind === 'firefox-haiku' && row.task === 'form-settings-helium').class, 'indeterminate');
  assert.equal(seen.length, 60); // The unknown-phase legacy timeout is redone once, after the rest.
});

test('the installed preload saves the actual native lifecycle grade before a failed cleanup', t => {
  const root = fileURLToPath(new URL('../', import.meta.url)), dir = temp(t), config = join(dir, 'config.json');
  const file = 'bench/real-run.mjs';
  writeFileSync(config, JSON.stringify({ root, slotDir: dir,
    harnessHashes: { [file]: createHash('sha256').update(readFileSync(join(root, file))).digest('hex') } }));
  const program = `import { executeRealTask } from ${JSON.stringify(new URL('../bench/real-run.mjs', import.meta.url).href)};
    import { readFileSync } from 'node:fs';
    const result = await executeRealTask({prompt:()=> 'offline',setup:async()=>{},check:async()=>true,
      cleanup:async()=>{const saved=JSON.parse(readFileSync(${JSON.stringify(join(dir, 'phases.json'))}));
        if(saved.graded?.passed!==true) throw Error('grade lost'); throw Error('offline cleanup error');}},
      {dir:${JSON.stringify(join(dir, 'fixture'))},ownerAway:false},
      {lockHeld:true,retainFixture:true,drive:async()=>({code:0,groupClean:true,out:{result:'offline'}})});
    console.log(JSON.stringify(result));`;
  const child = spawnSync(process.execPath, ['--import', fileURLToPath(new URL('../bench/release-ab/v200/instrument.mjs', import.meta.url)), '--input-type=module', '-e', program], {
    env: { ...process.env, SLEIGHT_RELEASE_CONFIG: config }, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(child.status, 0, child.stderr);
  const saved = JSON.parse(readFileSync(join(dir, 'phases.json')));
  assert.equal(saved.graded.passed, true); assert.equal(saved.result.passed, false);
  assert.equal(saved.result.cleanupError, 'offline cleanup error');
  assert.ok(saved.phases.every(p => p.startedAt && p.endedAt && p.result));
});

test('dead locks and leases are released with records; live owners wait to TTL', async t => {
  const dir = temp(t), lock = join(dir, 'live.lock'), events = []; mkdirSync(lock);
  receiptLock(lock, () => {});
  await settleLiveLock(lock, event => events.push(event), { living: () => false });
  assert.equal(events[0].type, 'dead-live-lock');
  const leases = join(dir, 'leases'); mkdirSync(leases);
  writeFileSync(join(leases, 'a'.repeat(64) + '.json'), JSON.stringify({ holder: 'offline', token: 'fixture', expires: 100,
    window: { appId: 'offline' }, scope: 'window', ownerProcess: { pid: 10, processStart: 'recorded' } }));
  await settleLeases(leases, event => events.push(event), { living: () => false, now: () => 1 });
  assert.equal(events[1].type, 'dead-input-lease');
  writeFileSync(join(leases, 'b'.repeat(64) + '.json'), JSON.stringify({ holder: 'offline', token: 'fixture', expires: 100,
    window: { appId: 'offline' }, scope: 'window', ownerProcess: { pid: 11, processStart: 'recorded' } }));
  let now = 1, waits = 0;
  await settleLeases(leases, () => assert.fail('live owner released'), { living: () => true, now: () => now,
    wait: async ms => { waits++; now += ms; } });
  assert.equal(now, 100); assert.equal(waits, 1);
});

test('app quarantine skips only that app and preserves every other slot', async t => {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url)), seen = [];
  assert.equal(await runBank({ smoke: true, untimed: true, out, candidateRoot: root, ownerAwayFile: join(out, 'away') }, {
    print() {}, identity: () => ({ roots: { G: root }, builds: { G: 'fixture' } }), readEngine: () => ({}), preflight: async () => {}, prepare: async () => ({}),
    execute: async (row, _root, dir) => {
      mkdirSync(dir); seen.push(row);
      return { ...row, passed: true, seconds: 1, ...(row.task === 'word-memo' ? { quarantine: { exited: false, processes: [] } } : {}) };
    },
  }), 1);
  assert.equal(seen.some(row => row.task === 'word-brief'), false);
  assert.ok(seen.some(row => row.kind === 'firefox-haiku'));
  assert.equal(JSON.parse(readFileSync(join(out, 'summary.json'))).rows.length, 59);
  const state = JSON.parse(readFileSync(join(out, 'bank.json')));
  assert.equal(state.slotAttempts['native-haiku-word-brief-G-r1'].length, 2);
});

test('verdict mutants are caught by behavioral assertions', async () => {
  const source = readFileSync(new URL('../bench/release-ab/v200/slot.mjs', import.meta.url), 'utf8');
  const cases = [
    ['facts.setupFailed ||', 'false ||', { setupFailed: 'fixture' }, 'harness-skip'],
    ['if (facts.interrupted)', 'if (false)', { interrupted: 'hold', graded: grade }, 'harness-skip'],
    ['facts.coverAtStart || facts.systemAlertCover', 'false', { coverAtStart: true, graded: grade }, 'harness-skip'],
    ['facts.coverMidSlot?.alreadyRunning === true', 'false', { coverMidSlot: { alreadyRunning: true }, graded: grade }, 'indeterminate'],
    ["failed ? 'glide-fail' : 'pass'", "failed ? 'pass' : 'glide-fail'", { graded: grade }, 'glide-fail'],
    ["return { class: 'indeterminate', rule: 6 }", "return { class: 'pass', rule: 6 }", {}, 'indeterminate'],
  ];
  for (const [before, after, facts, expected] of cases) {
    assert.ok(source.includes(before));
    const mutant = await mutantModule(slotURL, before, after);
    assert.notEqual(mutant.classify(facts).class, expected, before);
  }
});

const slotURL = new URL('../bench/release-ab/v200/slot.mjs', import.meta.url);
const queueURL = new URL('../bench/release-ab/v200/queue.mjs', import.meta.url);
const runnerURL = new URL('../bench/release-ab/v200/runner.mjs', import.meta.url);
const instrumentURL = new URL('../bench/release-ab/v200/instrument.mjs', import.meta.url);
const planURL = new URL('../bench/release-ab/v200/plan.mjs', import.meta.url);
async function mutantModule(url, before, after) {
  const source = readFileSync(url, 'utf8');
  assert.equal(source.split(before).length, 2, before);
  return importMutant(url, source.replace(before, after));
}
function importMutant(url, source) {
  const changed = source
    .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) => 'from ' + JSON.stringify(new URL(path, url).href))
    .replaceAll('import.meta.url', JSON.stringify(url.href));
  return import('data:text/javascript;base64,' + Buffer.from(changed).toString('base64'));
}

test('a complete failure cannot take rule 5 ahead of either cover rule', async t => {
  const covers = [
    [{ coverAtStart: true, graded: grade }, { class: 'harness-skip', rule: 3 }],
    [{ systemAlertCover: true, graded: grade }, { class: 'harness-skip', rule: 3 }],
    [{ coverMidSlot: { alreadyRunning: true }, graded: grade }, { class: 'indeterminate', rule: 4 }],
  ];
  const source = readFileSync(slotURL, 'utf8');
  const rules = source.slice(source.indexOf('  if (coverEligible'), source.indexOf("  if (!stopped && facts.timeoutPhase === 'agent')"));
  const gradeRule = rules.slice(rules.indexOf('  if (!stopped && facts.graded'));
  const broken = await mutantModule(slotURL, rules, gradeRule + rules.slice(0, -gradeRule.length));
  for (const [facts, verdict] of covers) {
    const oracle = classify => assert.deepEqual(classify(facts), verdict);
    oracle(classify);
    assert.deepEqual(broken.classify(facts), { class: 'glide-fail', rule: 5 });
    assert.throws(() => oracle(broken.classify), assert.AssertionError);
  }
  t.diagnostic('mutant=grade-before-cover originalOraclesFailed=3/3');
});

// Selected fields from the original slot.json and native result.json records, and browser/results.json start covers, in gint21b-e5.
const e5 = JSON.parse(readFileSync(new URL('./fixtures/glh1-gint21b-e5.json', import.meta.url)));
for (const recording of e5) {
  test(`gint21b-e5 replay: ${recording.slot}`, async t => {
    const { facts, kind, task, phases, auth, raw, receiptError } = recording;
    if (facts.graded) {
      assert.deepEqual(classify(facts), { class: 'harness-skip', rule: 3 });
      return;
    }

    const dir = temp(t), benchResults = join(dir, 'bench', 'results');
    const file = join(benchResults, 'recorded.json');
    mkdirSync(benchResults, { recursive: true });
    writeFileSync(file, JSON.stringify({ auth, results: [raw] }));
    writeFileSync(join(dir, 'command.log'), `results: ${file}\n`);
    const row = { kind, task, runtime: 'own', side: 'G' };
    const receive = (receipt, untimed) => receipt(row, dir, { native: true }, { code: 1 }, dir, undefined, { slotMode: true, untimed });
    const replay = (receipt, untimed) => {
      let gradeReceipt, receiptProblem;
      try { gradeReceipt = receive(receipt, untimed); } catch (error) { receiptProblem = error.message; }
      return { receiptProblem, facts: slotFacts({}, { phases, result: raw }, gradeReceipt, true) };
    };
    const timed = replay(resultReceipt, false);
    assert.equal(timed.receiptProblem, receiptError);
    const untimed = replay(resultReceipt, true);
    assert.equal(untimed.receiptProblem, 'TASK_RESULT_UNVERIFIED');
    assert.equal(untimed.facts.setupFailed, facts.setupFailed);
    assert.equal(untimed.facts.graded, undefined);
    const oracle = classify => assert.deepEqual(classify(untimed.facts), { class: 'harness-skip', rule: 1 });
    oracle(classify);
    const broken = await mutantModule(slotURL, 'facts.setupFailed ||', 'false ||');
    assert.throws(() => oracle(broken.classify), assert.AssertionError);
    t.diagnostic('mutant=drop-setup-failure originalOracle=FAIL');
  });
}

test('the nine E5 skip receipts report six covers and three setup timeouts', async t => {
  const { coverFacts } = await import(instrumentURL);
  const dir = temp(t), scheduled = plan({ smoke: true });
  const rows = e5.map(recording => {
    const row = scheduled.find(row => row.id === recording.slot);
    const facts = recording.startCover ? { ...recording.facts, ...coverFacts({ covering: recording.startCover }) } : recording.facts;
    return saveSlot(dir, row, facts, { reason: facts.setupFailed ?? facts.graded.reason });
  });
  const oracle = render => {
    const report = render(summary(rows, rows));
    assert.equal(report.match(/skipped \(harness\): covered by Installer \(25%\)/g)?.length, 6);
    assert.equal(report.match(/skipped \(harness\): Fixture setup readiness timed out/g)?.length, 3);
    assert.doesNotMatch(report, /TIMING_UNVERIFIED|task check failed/);
  };
  oracle(markdown);
  const broken = await mutantModule(planURL, 'cover ?? row.reason', 'cover ?? row.facts?.graded?.reason ?? row.reason');
  assert.throws(() => oracle(broken.markdown), assert.AssertionError);
  t.diagnostic('mutant=summary-uses-task-failure-for-covers originalOracle=FAIL');
});

test('cover metadata supplies the durable verdict and summary reason', async t => {
  const { coverFacts } = await import(instrumentURL);
  const { summarizeCover, windowCover } = await import('../bench/fowl/window-cover.mjs');
  const dir = temp(t), row = plan({ smoke: true }).find(row => row.kind === 'firefox-haiku');
  // The two pre-agent windows in gint21b-e5 firefox-haiku-size-guide-G-r1/browser/results.json.
  const start = { covering: [{ owner: 'Installer', layer: 0, fraction: 0.001 }, { owner: 'Installer', layer: 0, fraction: 0.254 }] };
  // A stubbed helper response checks transport of the new bundle metadata, plus rejection of unrelated fields.
  const alert = { owner: 'SecurityAgent', bundle: 'com.example.alert-fixture', layer: 8, fraction: 0.32, title: 'private title' };
  const reading = await windowCover(42, {
    binary: async () => 'stubbed-window-cover',
    run: async () => JSON.stringify({ ok: true, covering: [alert] }),
  });
  const samples = summarizeCover([reading]);
  const oracle = makeFacts => {
    const startSlot = saveSlot(dir, row, { ...makeFacts(start, samples), graded: grade }, { reason: 'task check failed' });
    assert.equal(startSlot.verdict.reason, 'covered by Installer (25%)');
    assert.deepEqual(startSlot.verdict.cover, { owner: 'Installer', fraction: 0.254 });
    assert.match(markdown(summary([startSlot], [row])), /skipped \(harness\): covered by Installer \(25%\)/);

    const alertSlot = saveSlot(dir, row, { ...makeFacts(null, samples), graded: grade });
    assert.equal(alertSlot.verdict.reason, 'covered by SecurityAgent (32%) [com.example.alert-fixture]');
    assert.deepEqual(alertSlot.verdict.cover, { owner: alert.owner, bundle: alert.bundle, fraction: alert.fraction });
    assert.doesNotMatch(readFileSync(join(dir, 'slot.json'), 'utf8'), /private title/);

    const midSlot = saveSlot(dir, row, { coverMidSlot: { ...samples.seen[0], alreadyRunning: true }, graded: grade });
    assert.equal(midSlot.verdict.rule, 4);
    assert.deepEqual(midSlot.verdict.cover, alertSlot.verdict.cover);
  };
  oracle(coverFacts);
  const broken = await mutantModule(new URL('cover.mjs', slotURL), 'if (!window) continue;', "if (!window || key === 'startCover') continue;");
  assert.throws(() => oracle(broken.coverFacts), assert.AssertionError);
  t.diagnostic('mutant=drop-start-cover-metadata originalOracle=FAIL');
});

test('a completed pass and failure receive the same verdict under a qualifying cover', async t => {
  const dir = temp(t), row = plan({ smoke: true }).find(row => row.kind === 'firefox-haiku');
  const cover = { owner: 'Installer', fraction: 0.254 };
  const cases = [
    [{ coverAtStart: true, startCover: cover }, 'harness-skip', 3],
    [{ systemAlertCover: true, alertCover: cover }, 'harness-skip', 3],
    [{ coverMidSlot: { ...cover, alreadyRunning: true } }, 'indeterminate', 4],
  ];
  function verdicts(classify, facts, expectedClass, rule) {
    const failed = classify({ ...facts, graded: grade });
    const passed = classify({ ...facts, graded: { ...grade, passed: true } });
    assert.equal(failed.class, expectedClass);
    assert.equal(failed.rule, rule);
    assert.deepEqual(passed, failed);
  }
  for (const [facts, expectedClass, rule] of cases) verdicts(classify, facts, expectedClass, rule);
  const gradeWithCover = saveSlot(dir, row, { ...cases[0][0], graded: { ...grade, passed: true } });
  const gradeWithoutCover = saveSlot(dir, row, { graded: { ...grade, passed: true } });
  const totals = summary([gradeWithCover, gradeWithoutCover], [row, row]);
  assert.equal(totals.coveredPasses, 1);
  assert.match(markdown(totals), /Recorded covers on 1 graded pass/);
  for (const [index, clause] of [[0, '(facts.coverAtStart || facts.systemAlertCover)'],
    [2, 'facts.coverMidSlot?.alreadyRunning === true']]) {
    const before = `if (coverEligible && ${clause})`;
    const broken = await mutantModule(slotURL, before, `if (failed && ${clause})`);
    assert.throws(() => verdicts(broken.classify, ...cases[index]), assert.AssertionError);
    t.diagnostic(`mutant=cover-only-on-failure-rule-${cases[index][2]} originalOracle=FAIL`);
  }
});

test('cover evidence preserves the existing rule for an ungraded attempt', async t => {
  const covers = [{ coverAtStart: true }, { systemAlertCover: true }, { coverMidSlot: { alreadyRunning: true } }];
  const verify = classify => {
    for (const facts of covers) assert.deepEqual(classify(facts), { class: 'indeterminate', rule: 6 });
    assert.deepEqual(classify({ ...covers[0], timeoutPhase: 'agent' }), { class: 'harness-skip', rule: 3 });
  };
  verify(classify);
  const broken = await mutantModule(slotURL, 'const coverEligible = hasGrade || failed;', 'const coverEligible = true;');
  assert.throws(() => verify(broken.classify), assert.AssertionError);
  t.diagnostic('mutant=cover-verdict-without-a-grade originalOracle=FAIL');
});

test('Word cleanup deadline cannot hide a completed failure or an agent timeout', async t => {
  const cleanupSkip = 'Word dialog inspection deadline';
  const phase = { graded: { passed: false, reason: 'document check failed', groupClean: true },
    result: { fixtureCleanupSkip: cleanupSkip } };
  const cases = [slotFacts({}, phase, undefined, true), { cleanupSkip, timeoutPhase: 'agent' }];
  const oracle = classify => {
    for (const facts of cases) assert.deepEqual(classify(facts), { class: 'glide-fail', rule: 5 });
  };
  oracle(classify);
  const anchor = '  const stopped = facts.approvalStop';
  const broken = await mutantModule(slotURL, anchor, "  if (facts.cleanupSkip) return { class: 'harness-skip', rule: 1 };\n" + anchor);
  for (const facts of cases) assert.deepEqual(broken.classify(facts), { class: 'harness-skip', rule: 1 });
  assert.throws(() => oracle(broken.classify), assert.AssertionError);
  t.diagnostic('mutant=cleanup-before-grade originalOracle=FAIL');
});

test('a stop during cleanup stays beside a saved failure; a stop recorded before the grade still applies', async t => {
  const result = { appDialog: { category: 'save' }, groupClean: false };
  const failure = { passed: false, groupClean: true };
  const oracle = makeFacts => {
    assert.equal(classify(makeFacts({}, { result, graded: failure }, undefined, true)).class, 'glide-fail');
    assert.equal(classify(makeFacts({}, { result, graded: { ...failure, appDialog: result.appDialog } }, undefined, true)).class, 'indeterminate');
  };
  oracle(slotFacts);
  const broken = await mutantModule(slotURL, 'phase.graded?.passed === false ? phase.graded : raw', 'raw');
  assert.throws(() => oracle(broken.slotFacts), assert.AssertionError);
  t.diagnostic('mutant=use-cleanup-state-as-grade-state originalOracle=FAIL');
});

test('untimed slot execution accepts a graded browser row without wall time', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const row = plan({ smoke: true }).find(row => row.kind === 'firefox-haiku');
  async function replay(run, untimed) {
    const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away');
    writeFileSync(away, '');
    return run(row, root, dir, away, {
      untimed, fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
      quarantineApps: async () => ({ exited: true, processes: [] }),
      launch() {
        const phase = lifecycle(dir);
        phase.start('agent'); phase.start('grade'); phase.start('cleanup');
        const folder = join(dir, 'browser');
        mkdirSync(folder);
        writeFileSync(join(folder, 'results.json'), JSON.stringify([{ task: { name: row.task },
          outcome: { ok: false, problems: ['nothing submitted'] }, successfulBrowserCalls: 1, run: { groupClean: true } }]));
        return spawn(process.execPath, ['-e', 'process.exitCode = 1'], { stdio: 'ignore' });
      },
    });
  }
  const oracle = result => {
    assert.equal(result.receiptError, undefined);
    assert.equal(result.seconds, null);
    assert.equal(result.timingResult, false);
    assert.equal(result.class, 'glide-fail');
  };
  oracle(await replay(execute, true));
  assert.equal((await replay(execute, false)).receiptError, 'TIMING_UNVERIFIED');
  const broken = await mutantModule(runnerURL, 'if (!untimed) throw Error(\'TIMING_UNVERIFIED\');', "throw Error('TIMING_UNVERIFIED');");
  const result = await replay(broken.execute, true);
  assert.equal(result.receiptError, 'TIMING_UNVERIFIED');
  assert.throws(() => oracle(result), assert.AssertionError);
  t.diagnostic('mutant=require-timing-in-untimed-smoke originalOracle=FAIL');
});

test('browser stop receipts keep an approval, app dialog, or observer stop indeterminate', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const row = plan({ smoke: true }).find(row => row.kind === 'firefox-haiku');
  async function replay(execute, { run, failure, hasRow = true }) {
    const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away');
    writeFileSync(away, '');
    return execute(row, root, dir, away, {
      untimed: true, fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
      quarantineApps: async () => ({ exited: true, processes: [] }),
      launch() {
        const phase = lifecycle(dir);
        phase.start('agent');
        const folder = join(dir, 'browser');
        mkdirSync(folder);
        if (hasRow) {
          phase.start('grade');
          writeFileSync(join(folder, 'results.json'), JSON.stringify([{ task: { name: row.task },
            outcome: { ok: false, problems: ['nothing submitted'] }, successfulBrowserCalls: 1,
            run: { groupClean: true, ...run }, wallMs: 1000 }]));
          phase.start('cleanup');
        }
        if (failure) writeFileSync(join(folder, 'failure.json'), JSON.stringify({ error: failure, completed: Number(hasRow) }));
        return spawn(process.execPath, ['-e', 'process.exitCode = 1'], { stdio: 'ignore' });
      },
    });
  }
  const cases = [
    [{ run: { permissionRefusal: true } }, 'approvalStop'],
    [{ failure: 'APP_DIALOG' }, 'appDialog'],
    [{ failure: 'OBSERVER_STOP', hasRow: false }, 'observerError'],
    [{ run: { exitDisagreements: [{ pid: 123 }] } }, 'exitDisagreements'],
  ];
  function verify(value, field) {
    assert.ok(value.facts[field], `browser stop field ${field}`);
    assert.deepEqual(value.verdict, { class: 'indeterminate', rule: 6 });
  }
  for (const [sample, field] of cases) verify(await replay(execute, sample), field);
  const broken = await mutantModule(runnerURL, '...browserStops, resultFile,', 'resultFile,');
  const missing = await replay(broken.execute, cases[0][0]);
  assert.equal(missing.class, 'glide-fail');
  assert.throws(() => verify(missing, cases[0][1]), /browser stop field/);
  t.diagnostic('mutant=drop-browser-stop-fields originalOracle=FAIL');
});

test('execute reports the recorded setup failure before a timing receipt error', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const row = plan({ smoke: true }).find(row => row.task === 'finder-create-folder');
  const setupFailure = 'Fixture setup readiness timed out';
  async function replay(execute, enteredCleanup) {
    const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away');
    writeFileSync(away, '');
    return execute(row, root, dir, away, {
      fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
      receipt() { throw Error('TIMING_UNVERIFIED'); },
      quarantineApps: async () => ({ exited: true, processes: [] }),
      launch() {
        const phase = lifecycle(dir);
        phase.end('setup', setupFailure);
        if (enteredCleanup) phase.start('cleanup');
        return spawn(process.execPath, ['-e', 'process.exitCode = 1'], { stdio: 'ignore' });
      },
    });
  }
  function verify(slot) {
    assert.deepEqual(slot.verdict, { class: 'harness-skip', rule: 1 });
    assert.equal(slot.receiptError, 'TIMING_UNVERIFIED');
    assert.equal(slot.reason, setupFailure);
  }
  for (const enteredCleanup of [false, true]) verify(await replay(execute, enteredCleanup));
  const broken = await mutantModule(runnerURL,
    'facts.setupFailed ?? gradeReason ?? receiptError', 'receiptError ?? gradeReason ?? facts.setupFailed');
  const mistitled = await replay(broken.execute, true);
  assert.equal(mistitled.reason, 'TIMING_UNVERIFIED');
  assert.throws(() => verify(mistitled), assert.AssertionError);
  t.diagnostic('mutant=receipt-error-before-setup-reason originalOracle=FAIL');
});

test('timed scoring rejects a saved pass without verified seconds', async t => {
  const rows = plan().filter(row => ENGINE_GROUPS.includes(row.kind) && row.round === 1).map(row => ({
    ...row, passed: true, seconds: 1, ...(row.side === 'G' ? { glideServed: true } : { noGlideLeak: true }),
  }));
  assert.equal(score(rows, { checkpoint: true }).pass, true);
  const { seconds, ...withoutTiming } = rows[0];
  assert.equal(seconds, 1);
  rows[0] = withoutTiming;
  const oracle = score => {
    const verdict = score(rows, { checkpoint: true });
    assert.deepEqual(verdict.errors, [`${withoutTiming.id}: invalid result or serving runtime`]);
    assert.equal(verdict.pass, false);
  };
  oracle(score);
  const broken = await mutantModule(planURL, '!Number.isFinite(value.seconds) || value.seconds < 0', 'false');
  assert.equal(broken.score(rows, { checkpoint: true }).pass, true);
  assert.throws(() => oracle(broken.score), assert.AssertionError);
  t.diagnostic('mutant=score-unverified-duration originalOracle=FAIL');
});

test('an untimed native receipt keeps its task grade when seconds are absent', t => {
  const root = temp(t), folder = join(root, 'bench', 'results');
  const file = join(folder, 'recorded.json'), task = 'finder-create-folder';
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, JSON.stringify({ auth: 'login', results: [{ task, arm: 'sleight', run: 1,
    passed: true, taskPassed: true, groupClean: true }] }));
  writeFileSync(join(root, 'command.log'), `results: ${file}\n`);
  const row = { kind: 'native-haiku', task, side: 'E', runtime: 'engine' };
  const receive = untimed => resultReceipt(row, root, { native: true }, { code: 0 }, root, undefined, { slotMode: true, untimed });
  assert.throws(() => receive(false), /TIMING_UNVERIFIED/);
  assert.equal(receive(true).passed, true);
  assert.equal(receive(true).seconds, null);
});

test('quarantine lifetime mutant attempts input to the reused PID and is detected', async () => {
  const source = readFileSync(new URL('../bench/release-ab/v200/slot.mjs', import.meta.url), 'utf8');
  const mutant = await importMutant(slotURL, source.replaceAll('current.alive && same(current)', 'current.alive'));
  const calls = [];
  await mutant.quarantine([{ pid: 10, processStartedAtMs: 100, bundle: 'a', launched: true, running: false }], {
    inspect: async () => ({ alive: true, processStartedAtMs: 101, bundle: 'a' }),
    terminate: async () => calls.push('terminated'), sleep: async () => {},
  });
  assert.equal(calls.length, 2);
});

async function replayPostGrade(t, { run = execute, bank = runBank, quarantineApps, boundaries = () => [], resume = false } = {}) {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url)), away = join(out, 'away');
  const target = plan({ smoke: true })[0];
  writeFileSync(away, '');
  const options = { smoke: true, untimed: true, out, candidateRoot: root, ownerAwayFile: away };
  let targetRuns = 0;
  const dependencies = {
    print() {}, identity: () => ({ roots: { G: root }, builds: { G: 'replay' } }), readEngine: () => ({}),
    preflight: async () => {}, prepare: async () => ({}),
    execute: async (row, _root, dir) => {
      if (row.id !== target.id) { mkdirSync(dir); return { ...row, passed: true, seconds: 1 }; }
      targetRuns++;
      return run(row, root, dir, away, {
        fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries,
        receipt: () => ({ ...row, passed: false, groupClean: true, reason: 'fixture check failed', seconds: 1 }),
        launch() {
          const phase = lifecycle(dir);
          phase.start('agent'); phase.start('grade'); phase.graded({ passed: false, groupClean: true });
          phase.start('cleanup'); phase.end('cleanup');
          return spawn(process.execPath, ['-e', 'process.exitCode = 1'], { stdio: 'ignore' });
        },
        quarantineApps: () => quarantineApps(away),
      });
    },
  };
  const code = await bank(options, dependencies);
  const slot = JSON.parse(readFileSync(join(out, target.id, 'slot.json')));
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  const stop = report.stopped ? JSON.parse(readFileSync(join(out, 'stop.json'))) : undefined;
  if (!resume) return { code, slot, report, stop };
  writeFileSync(away, '');
  const resumed = await bank({ ...options, resume: true, cleared: target.id }, dependencies);
  return { code, slot, report, stop, resumed, targetRuns,
    after: JSON.parse(readFileSync(join(out, 'summary.json'))) };
}

test('a fixture error during quarantine cannot replace a complete failure with a setup skip', async t => {
  const reason = 'FIXTURE_QUARANTINE_UNAVAILABLE';
  const runReplay = run => replayPostGrade(t, { run, quarantineApps() { throw Error(reason); } });
  const oracle = ({ code, slot, report }) => {
    assert.equal(code, 1);
    assert.equal(report.stopped, null);
    assert.deepEqual(slot.verdict, { class: 'glide-fail', rule: 5 });
    assert.equal(slot.facts.graded.completeTrace, true);
    assert.equal(slot.reason, 'fixture check failed');
    assert.equal(slot.cleanupError, reason);
    assert.equal(slot.quarantine.exited, false);
  };
  oracle(await runReplay(execute));
  const broken = await mutantModule(runnerURL, 'if (sweepStop(error.message)) throw error;\n        cleanupProof', 'throw error;\n        cleanupProof');
  const mutated = await runReplay(broken.execute);
  assert.equal(mutated.slot.class, 'harness-skip');
  assert.throws(() => oracle(mutated), assert.AssertionError);
  t.diagnostic('mutant=throw-post-grade-quarantine-error originalOracle=FAIL');
});

test('owner return after a graded failure pauses the queue without repeating the slot on resume', async t => {
  const runReplay = bank => replayPostGrade(t, { bank, resume: true, quarantineApps(away) {
    unlinkSync(away);
    return { exited: true, processes: [] };
  } });
  const oracle = ({ code, slot, report, stop, resumed, targetRuns, after }) => {
    assert.equal(code, 2);
    assert.equal(report.stopped, 'OWNER_AWAY_REQUIRED');
    assert.equal(stop.step, slot.id);
    assert.equal(targetRuns, 1, 'resume launched the graded slot again');
    assert.deepEqual(slot.verdict, { class: 'glide-fail', rule: 5 });
    assert.equal(slot.facts.interruptedAfterGrade, 'OWNER_AWAY_REQUIRED');
    assert.equal(slot.facts.graded?.passed, false);
    assert.equal(slot.facts.graded.completeTrace, true);
    assert.equal(resumed, 1);
    assert.equal(after.failed, 1);
    assert.equal(after.ran, 59);
  };
  oracle(await runReplay(runBank));
  const broken = await mutantModule(queueURL, "if (!existsSync(join(dir, 'slot.json'))) saveSlot(dir, row, { interrupted: error.message },", "saveSlot(dir, row, { interrupted: error.message },");
  const mutated = await runReplay(broken.runBank);
  assert.throws(() => oracle(mutated), assert.AssertionError);
  t.diagnostic('mutant=overwrite-interrupted-slot-evidence originalOracle=FAIL');
});

test('a child cancellation preserves a failure graded before cleanup began', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const row = plan({ smoke: true }).find(row => row.task === 'finder-create-folder');
  async function replay(run, alreadyGraded) {
    const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away');
    const controller = new AbortController();
    writeFileSync(away, '');
    await assert.rejects(run(row, root, dir, away, {
      signal: controller.signal, fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
      receipt: () => ({ ...row, passed: false, reason: 'fixture check failed', groupClean: true, seconds: 1 }),
      launch() {
        const phase = lifecycle(dir), child = new EventEmitter();
        const gradeFailure = () => {
          phase.start('grade'); phase.graded({ passed: false, groupClean: true }); phase.start('cleanup');
        };
        phase.start('agent');
        if (alreadyGraded) gradeFailure();
        child.kill = signal => {
          if (!alreadyGraded) gradeFailure();
          queueMicrotask(() => child.emit('close', null, signal));
        };
        setImmediate(() => controller.abort());
        return child;
      },
    }), /CANCELLED/);
    return JSON.parse(readFileSync(join(dir, 'slot.json')));
  }
  const saved = await replay(execute, true);
  assert.deepEqual(saved.verdict, { class: 'glide-fail', rule: 5 });
  assert.equal(saved.facts.interruptedAfterGrade, 'CANCELLED');
  assert.equal(saved.quarantine.exited, false);
  const interrupted = value => assert.deepEqual(value.verdict, { class: 'harness-skip', rule: 2 });
  interrupted(await replay(execute, false));
  const broken = await mutantModule(runnerURL, 'sweepStop(reason) && readPhases(dir).graded?.passed === false', 'sweepStop(reason)');
  const lateGrade = await replay(broken.execute, false);
  assert.throws(() => interrupted(lateGrade), assert.AssertionError);
  t.diagnostic('mutant=credit-a-grade-written-after-cancel originalOracle=FAIL');
});

test('missing task boundaries and an unclean agent group leave an uncovered failure indeterminate', async t => {
  const { slot } = await replayPostGrade(t, { boundaries: (_folder, tasks) => tasks,
    quarantineApps: () => ({ exited: true, processes: [] }) });
  assert.equal(slot.facts.graded.completeTrace, false);
  assert.deepEqual(slot.verdict, { class: 'indeterminate', rule: 6 });
  const unclean = slotFacts({}, { graded: { passed: false, groupClean: false } }, { passed: false }, true);
  assert.equal(unclean.graded.completeTrace, false);
  assert.deepEqual(classify(unclean), { class: 'indeterminate', rule: 6 });
});

test('a real child cleanup timeout keeps its durable passing grade', async t => {
  const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away'); writeFileSync(away, '');
  const result = await execute(plan({ smoke: true })[0], fileURLToPath(new URL('../', import.meta.url)), dir, away, {
    fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
    receipt: () => { throw Error('cleanup prevented the final result'); }, pollMs: 5, graceMs: 50,
    caps: { setup: 2000, agent: 2000, grade: 2000, cleanup: 100 },
    quarantineApps: async () => ({ exited: true, processes: [] }),
    launch: () => spawn(process.execPath, ['--input-type=module', '-e',
      `import {lifecycle} from ${JSON.stringify(new URL('../bench/release-ab/v200/slot.mjs', import.meta.url).href)};
       const s=lifecycle(${JSON.stringify(dir)});s.start('agent');s.start('grade');s.graded({passed:true,groupClean:true,seconds:1});s.start('cleanup');setInterval(()=>{},1000);`], { stdio: 'ignore' }),
  });
  assert.equal(result.class, 'pass'); assert.equal(result.phases.graded.passed, true);
  assert.equal(result.receiptError, 'cleanup prevented the final result');
  assert.equal(result.reason, 'cleanup timeout');
});

for (const phase of ['setup', 'agent', 'cleanup']) test(`real child ${phase} cap is classified and collected`, async t => {
  const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away'); writeFileSync(away, '');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const result = await execute(plan({ smoke: true })[0], root, dir, away, {
    fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
    receipt: () => { throw Error('offline no result'); }, pollMs: 5, graceMs: 50,
    caps: { setup: phase === 'setup' ? 100 : 2000, agent: 100, cleanup: 100, grade: 2000 },
    quarantineApps: async () => ({ exited: true, processes: [] }),
    launch: () => spawn(process.execPath, ['--input-type=module', '-e',
      `import {lifecycle} from ${JSON.stringify(new URL('../bench/release-ab/v200/slot.mjs', import.meta.url).href)};
       const s=lifecycle(${JSON.stringify(dir)});s.start(${JSON.stringify(phase)});setInterval(()=>{},1000);`], { stdio: 'ignore' }),
  });
  assert.equal(result.class, phase === 'agent' ? 'glide-fail' : 'harness-skip');
  assert.equal(JSON.parse(readFileSync(join(dir, 'attempt.json'))).timeoutPhase, phase);
  assert.ok(result.phases.phases.every(item => item.endedAt && item.result));
});

test('twice-skipped timed tasks exclude both sides under the existing cap', async t => {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url));
  const result = await runBank({ smoke: false, out, candidateRoot: root, ownerAwayFile: join(out, 'away') }, {
    print() {}, identity: () => ({ roots: { E: root, G: root, A: root }, builds: { E: 'e', G: 'g', A: 'a' } }),
    readEngine: () => ({}), preflight: async () => {}, prepare: async () => ({}), execute: async (row, _root, dir) => {
      mkdirSync(dir);
      if (row.task === 'word-memo' && row.round === 1) return saveSlot(dir, row, { setupFailed: 'recorded fixture unavailable' }, { reason: 'recorded fixture unavailable' });
      return { ...row, passed: true, seconds: 1, turns: 1, ...(row.side === 'G' ? { glideServed: true } : { noGlideLeak: true }) };
    },
  });
  assert.equal(result, 1);
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.equal(report.excluded, 6);
  assert.equal(report.selection.missing, 6);
  assert.deepEqual(report.exclusions[0].sides, ['E', 'G']);
  assert.equal(report.stopped, null);
});

test('cancel resumes the stopped slot without clearance and keeps completed receipts', async t => {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url)), seen = [];
  const options = { smoke: true, untimed: true, out, candidateRoot: root, ownerAwayFile: join(out, 'away') };
  let cancel = true;
  const dependencies = { print() {}, identity: () => ({ roots: { G: root }, builds: { G: 'offline' } }),
    readEngine: () => ({ build: 'offline' }), preflight: async () => {}, prepare: async () => ({}), execute: async (row, _root, dir) => {
      seen.push(row.id); mkdirSync(dir);
      if (seen.length === 2 && cancel) { cancel = false; throw Error('CANCELLED'); }
      return { ...row, passed: true, seconds: 1 };
    } };
  assert.equal(await runBank(options, dependencies), 2);
  const first = readFileSync(join(out, seen[0], 'receipt.json'), 'utf8');
  assert.equal(await runBank({ ...options, resume: true }, dependencies), 0);
  assert.equal(seen.length, 60); assert.equal(seen[1], seen[2]);
  assert.equal(readFileSync(join(out, seen[0], 'receipt.json'), 'utf8'), first);
});

test('an untimed smoke pins engine identity and stops when it changes between slots', async t => {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url)); let changed = false, calls = 0;
  const code = await runBank({ smoke: true, untimed: true, out, candidateRoot: root, ownerAwayFile: join(out, 'away') }, {
    print() {}, identity: () => ({ roots: { G: root }, builds: { G: 'offline' } }),
    readEngine: () => ({ build: changed ? 'new' : 'old' }), preflight: async () => {}, prepare: async () => ({}),
    execute: async (row, _root, dir) => { calls++; mkdirSync(dir); changed = true; return { ...row, passed: true, seconds: 1 }; },
  });
  assert.equal(code, 2); assert.equal(calls, 1);
  assert.equal(JSON.parse(readFileSync(join(out, 'bank.json'))).stop.cause, 'CHATGPT_ENGINE_CHANGED');
});
for (const phase of ['poll', 'quarantine']) test(`a private hold during ${phase} stops the slot`, async t => {
  const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away'), hold = join(out, 'hold');
  writeFileSync(away, '');
  const signals = [];
  let terminated = false;
  await assert.rejects(execute(plan({ smoke: true })[0], fileURLToPath(new URL('../', import.meta.url)), dir, away, {
    fixtureHoldPath: hold, admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
    receipt: row => ({ ...row, passed: false, seconds: 1 }), pollMs: 5, wallMs: 2000,
    launch() {
      const child = new EventEmitter();
      child.kill = signal => { signals.push(signal); queueMicrotask(() => child.emit('close', null, signal)); };
      if (phase === 'poll') writeFileSync(hold, '');
      else queueMicrotask(() => child.emit('close', 0, null));
      return child;
    },
    terminateApp: () => { terminated = true; }, quarantineApps: async (_items, { terminate }) => {
      writeFileSync(hold, '');
      await terminate({}, false);
      return { exited: true };
    },
  }), /LIVE_HOLD/);
  assert.deepEqual(signals, phase === 'poll' ? ['SIGINT'] : []);
  assert.equal(terminated, false);
  if (phase === 'poll') assert.equal(JSON.parse(readFileSync(join(dir, 'attempt.json'))).cancelled, 'LIVE_HOLD');
});

test('parent quarantine cannot terminate Word over a retained cleanup refusal', async t => {
  const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away'); writeFileSync(away, '');
  let attempts = 0, terminated = 0;
  await execute(plan({ smoke: true })[0], fileURLToPath(new URL('../', import.meta.url)), dir, away, {
    fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
    receipt: row => ({ ...row, passed: false, seconds: 1 }),
    launch: () => spawn(process.execPath, ['-e', ''], { stdio: 'ignore' }),
    terminateApp: () => { terminated++; }, quarantineApps: async (_items, { terminate }) => {
      attempts++;
      await terminate({ bundle: 'com.microsoft.Word' }, true);
      return { exited: true };
    },
  });
  assert.equal(attempts, 1);
  assert.equal(terminated, 0);
});

test('quarantine refuses termination as soon as the away statement is gone', async t => {
  const out = temp(t), dir = join(out, 'slot'), away = join(out, 'away'); writeFileSync(away, '');
  let terminated = 0;
  await assert.rejects(execute(plan({ smoke: true })[0], fileURLToPath(new URL('../', import.meta.url)), dir, away, {
    fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
    receipt: row => ({ ...row, passed: false, seconds: 1 }),
    launch: () => spawn(process.execPath, ['-e', ''], { stdio: 'ignore' }),
    terminateApp: () => { terminated++; }, quarantineApps: async (_items, { terminate }) => {
      unlinkSync(away); await terminate({}, false); return { exited: true };
    },
  }), /OWNER_AWAY_REQUIRED/);
  assert.equal(terminated, 0);
});

test('browser setup preserves its 180-second work cap plus the intentional cover sleeps', async t => {
  const queueURL = new URL('../bench/release-ab/v200/queue.mjs', import.meta.url);
const runnerURL = new URL('../bench/release-ab/v200/runner.mjs', import.meta.url);
const instrumentURL = new URL('../bench/release-ab/v200/instrument.mjs', import.meta.url);
const planURL = new URL('../bench/release-ab/v200/plan.mjs', import.meta.url);
  const source = readFileSync(runnerURL, 'utf8');
  const anchor = 'phaseBudget(caps, phase, !call.native)';
  async function replay(run, label, coverWait) {
    const out = temp(t), dir = join(out, label), away = join(out, 'away');
    writeFileSync(away, '');
    const row = plan({ smoke: true }).find(row => row.kind === 'firefox-haiku');
    return run(row, fileURLToPath(new URL('../', import.meta.url)), dir, away, {
      fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
      receipt: () => { throw Error('offline fixture uses the durable grade'); }, pollMs: 5, graceMs: 50,
      caps: { setup: 1000, agent: 2000, grade: 2000, cleanup: 2000 },
      quarantineApps: async () => ({ exited: true, processes: [] }),
      launch: () => spawn(process.execPath, ['--input-type=module', '-e',
        `import { lifecycle } from ${JSON.stringify(new URL('../bench/release-ab/v200/slot.mjs', import.meta.url).href)};
         import { setTimeout as sleep } from 'node:timers/promises';
         const s = lifecycle(${JSON.stringify(dir)});
         if (${coverWait}) s.coverWait(60000);
         await sleep(1100);
         s.start('agent'); s.start('grade'); s.graded({ passed: true, groupClean: true }); s.finish({ groupClean: true });`], { stdio: 'ignore' }),
    });
  }
  const oracle = result => {
    assert.equal(result.class, 'pass');
    assert.equal(result.phases.phases[0].browserCoverWaitMs, 60000);
  };
  oracle(await replay(execute, 'covered', true));
  assert.equal((await replay(execute, 'work-only', false)).reason, 'setup timeout');
  assert.equal(source.split(anchor).length, 2);
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(source.replace(anchor, 'caps[phase.name]')
    .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) => 'from ' + JSON.stringify(new URL(path, runnerURL).href))
    .replaceAll('import.meta.url', JSON.stringify(runnerURL.href))).toString('base64'));
  const broken = await replay(mutant.execute, 'setup-clock-mutant', true);
  assert.equal(broken.reason, 'setup timeout');
  assert.throws(() => oracle(broken), assert.AssertionError);
  t.diagnostic('mutant=charge-cover-wait-to-setup originalOracle=FAIL');
});
test('a kept live lock between bank checks permits plain resume after cleanup', async t => {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url)), lock = join(temp(t), 'lock');
  const options = { smoke: true, untimed: true, out, candidateRoot: root, ownerAwayFile: join(out, 'away') };
  const { clearLiveLock } = await import('../bench/live-lock.mjs');
  const seen = [];
  let first = true;
  const deps = {
    print() {}, identity: () => ({ roots: { G: root }, builds: { G: 'offline' } }),
    readEngine: () => ({ build: 'offline' }), prepare: async () => ({}),
    preflight: async () => {
      await settleLiveLock(lock, () => {});
      if (!first) return;
      first = false;
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { acquireLiveLock } from ${JSON.stringify(new URL('../bench/live-lock.mjs', import.meta.url).href)};
        const release = await acquireLiveLock(process.argv[1]);
        await release.keep('fixture cleanup unconfirmed');
      `, lock], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
      assert.equal(child.status, 0, child.stderr);
    },
    execute: async (row, _root, dir) => { seen.push(row.id); mkdirSync(dir); return { ...row, passed: true, seconds: 1 }; },
  };
  assert.equal(await runBank(options, deps), 2);
  const bank = JSON.parse(readFileSync(join(out, 'bank.json')));
  assert.match(bank.stop.cause, /^LIVE_LOCK_KEPT: .*fixture cleanup unconfirmed.*clear/);
  assert.deepEqual(bank.slotAttempts, {});
  clearLiveLock(lock, { id: JSON.parse(readFileSync(join(lock, 'owner.json'))).id });
  assert.equal(await runBank({ ...options, resume: true }, deps), 0);
  assert.equal(seen[0], bank.stop.step);
});

test('a kept live lock stops admission before the bank spends a slot attempt', async t => {
  const out = temp(t), root = fileURLToPath(new URL('../', import.meta.url));
  const lock = join(temp(t), 'lock');
  const { acquireLiveLock } = await import('../bench/live-lock.mjs');
  const release = await acquireLiveLock(lock);
  await release.keep('fixture cleanup unconfirmed');
  let admissions = 0;
  const code = await runBank({ smoke: true, untimed: true, out, candidateRoot: root, ownerAwayFile: join(out, 'away') }, {
    print() {}, identity: () => ({ roots: { G: root }, builds: { G: 'offline' } }),
    readEngine: () => ({ build: 'offline' }), prepare: async () => ({}),
    preflight: async (_, { row }) => {
      if (!row) return;
      if (++admissions > 1) throw Error('CANCELLED');
      await settleLiveLock(lock, () => {});
    },
    execute: async () => assert.fail('lock blocks execution'),
  });
  assert.equal(code, 2);
  assert.equal(admissions, 1);
  const bank = JSON.parse(readFileSync(join(out, 'bank.json')));
  assert.match(bank.stop.cause, /^LIVE_LOCK_KEPT: .*fixture cleanup unconfirmed.*clear/);
  assert.deepEqual(bank.slotAttempts, {});
  assert.ok(sweepStop(bank.stop.cause));
});
