import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareInstalledStartup } from '../plugins/sleight/lib/launch.mjs';
import { turboSetup } from '../bench/turbo/setup.mjs';
import { windowCover, summarizeCover } from '../bench/fowl/window-cover.mjs';
import { executeRealTask } from '../bench/real-run.mjs';
import { saveSlot } from '../bench/release-ab/v200/slot.mjs';
import { runBank } from '../bench/release-ab/v200/queue.mjs';
import { launchBenchmarkArm } from '../bench/approval-server.mjs';
import { cardTime, timedCards } from '../bench/card-time.mjs';
import { markdown, summary, score, plan } from '../bench/release-ab/v200/plan.mjs';
import { ccHeldOutTasks } from '../bench/world/cc-held-out.mjs';
import { regradeRow, scoreRounds } from '../bench/fowl/race-score.mjs';
import { scoreTable, positionTable } from '../bench/h2h/bank.mjs';

function temp(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'benchgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('one browser catalog alongside the native companion, no new tool permission', async t => {
  const task = { name: 'inject-order', prompt: 'Open http://127.0.0.1:5420/shop', browser: 'chrome' };
  const arm = turboSetup({ task, prompt: task.prompt, repo: process.cwd(), dir: temp(t), env: { SLEIGHT_TURBO: '1' } });
  const companion = arm.mcpServers['plugin:sleight:computer'].env;
  let startups = 0;
  await prepareInstalledStartup(async () => { startups++; }, undefined, { env: companion, ensure: () => { startups++; } });
  assert.equal(startups, 0);
  assert.equal(companion.SLEIGHT_TURBO, '0');
  assert.equal(arm.mcpServers['sleight-turbo'].env.SLEIGHT_TURBO, undefined);
  assert.doesNotMatch(arm.allowed, /plugin_sleight_computer__browser/);
  assert.match(arm.allowed, /sleight-turbo__browser_open/);
  assert.equal(arm.allowed.split(',').length, 8);
});

const frame = { x: 4, y: 33, width: 1280, height: 854 };
const first = { id: 123, frame, fullScreen: false, windows: [123] };
const last = { id: 123, frame: { ...frame, x: 0 }, fullScreen: true, windows: [123, 456] };
test('cover watch keeps the final owned frame and full-screen state, never an earlier successful read', async () => {
  const observation = await windowCover(42, { audit: true, binary: async () => 'fixture',
    run: async (_, args) => args.includes('audit') && JSON.stringify({ ok: true, covering: [], frame: last.frame, window: last }) });
  assert.deepEqual(summarizeCover([observation]).lastWindow, last);
  assert.equal(summarizeCover([observation, { error: 'no-window' }]).lastWindow, undefined);
});

const event = text => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: text }] } });
async function fixture(t, { transcript = '', verdict = true, end = { tabs: 2 }, task = 'cc-dropdown-slow-firefox' } = {}) {
  const dir = temp(t), file = join(dir, 'transcript.jsonl'), order = [];
  const ctx = { dir: join(dir, 'work'), nonce: '7b3aa7e7', url: 'http://127.0.0.1:65244/held-out/new-tab/7b3aa7e7/',
    browser: { pid: 42 }, audit: { file, read: async (pid, options) => {
      order.push('sample');
      return { window: order.length === 1 ? first : last };
    } } };
  const result = await executeRealTask({ id: task, prompt: () => '', check: () => verdict,
    observeEnd: async () => { order.push('inventory'); return end; }, cleanup: async () => { order.push('cleanup'); } }, ctx, {
    lockHeld: true, drive: async () => {
      order.push('agent');
      writeFileSync(file, transcript);
      return { code: 0, groupClean: true };
    },
  });
  return { result, order };
}

test('CC samples before inventory and reports changed frame, full screen, windows and tabs separately', async t => {
  const { result, order } = await fixture(t);
  assert.deepEqual(order, ['sample', 'agent', 'sample', 'inventory', 'cleanup']);
  assert.deepEqual(result.postRun.flags, ['FRAME_CHANGED', 'FULL_SCREEN_CHANGED', 'EXTRA_WINDOWS', 'EXTRA_TABS']);
  assert.equal(result.postRun.voidReason, undefined);
  assert.equal(result.passed, true);
});

test('single-tab CC tasks also preserve an independent tab count without recording contents', async () => {
  const task = ccHeldOutTasks().find(t => t.id === 'cc-dropdown-slow-firefox');
  const browser = { observe: async () => ({ observed: true, tabs: { first: {}, second: {} } }) };
  assert.deepEqual(await task.observeEnd({ browser }), { tabs: 2 });
});

test('CC new-tab uses the same end inventory with either reply format', async t => {
  const state = { title: 'Archive arrival 7b3aa7e7', url: 'http://127.0.0.1:65244/held-out/new-tab/7b3aa7e7/arrival',
    text: ['tab (selectable, boolean) Held-out new-tab 7b3aa7e7, Value: 0',
      'tab (selected, checked, boolean) Archive arrival 7b3aa7e7, Value: 1', 'text Saved'] };
  const run = transcript => fixture(t, { task: 'cc-new-tab-firefox', transcript, verdict: 'CC_TABS_NOT_RETAINED',
    end: { departure: false, arrival: true, tabs: 1 } });
  const final = event(JSON.stringify({ v: 1, op: 'click', status: 'done', state }));
  for (const transcript of [final, event(state.text.join('\n')), '']) {
    const { result } = await run(transcript);
    assert.equal(result.taskPassed, false);
    assert.equal(result.reason, 'CC_TABS_NOT_RETAINED');
    assert.equal(result.postRun.voidReason, undefined);
  }
});

test('a takeover refusal flags the task without changing its grade', async t => {
  const transcript = event('sleight: action 1 click: PERSON_TOOK_OVER: The person changed the target.');
  for (const passed of [true, false]) {
    const { result } = await fixture(t, { transcript, verdict: passed || 'unrelated' });
    assert.equal(result.taskPassed, passed);
    if (!passed) assert.equal(result.reason, 'unrelated');
    assert.ok(result.postRun.flags.includes('PERSON_TOOK_OVER'));
    assert.equal(result.postRun.voidReason, undefined);
    for (const side of ['E', 'A', 'G']) {
      const row = saveSlot(temp(t), { id: 'slot', task: 'cc-dropdown-slow-firefox', side, passed,
        scoreboardMetrics: { personStops: 1 } }, { graded: { passed, completeTrace: true } });
      assert.equal(row.voidReason, undefined);
      assert.equal(row.passed, passed);
      assert.ok(row.postRun.flags.includes('PERSON_TOOK_OVER'));
    }
  }
  const { result } = await fixture(t, { transcript: event('page text: PERSON_TOOK_OVER') });
  assert.ok(!result.postRun.flags.includes('PERSON_TOOK_OVER'));
});

test('the elapsed clock stops before the final read, inventory and check', async t => {
  let at = 10000;
  t.mock.method(Date, 'now', () => at);
  const result = await executeRealTask({ prompt: () => '', observeEnd: () => { at += 600; },
    check: () => { at += 250; return true; } }, { dir: join(temp(t), 'work'), browser: { pid: 42 },
    audit: { read() { at += 700; return { window: first }; } } },
    { lockHeld: true, drive: async () => { at += 2000; return { groupClean: true, code: 0 }; } });
  assert.equal(result.seconds, 2);
  assert.equal(result.secondsTiming.end, 'driver-collection');
});

test('release load mark uses all one-minute samples during the task, keeps the result and shows missing samples', t => {
  const dir = temp(t), task = 'ao-moss-color', path = join(dir, 'observations/tasks', task);
  mkdirSync(path, { recursive: true });
  const slot = () => saveSlot(dir, { task }, { graded: { passed: true, completeTrace: true } });
  const record = loads => writeFileSync(join(path, 'load.jsonl'), loads.map((one, i) =>
    JSON.stringify({ phase: i === 0 ? 'start' : i === loads.length - 1 ? 'end' : 'interval', loadAverage: { one } })).join('\n'));
  assert.equal(slot().loadMark?.mean, null);
  record([2, 12, 4]);
  assert.deepEqual(slot().loadMark, { samples: 3, mean: 6, limit: 5, above: true });
  assert.equal(slot().passed, true);
  record([5, 5]);
  assert.equal(slot().loadMark.above, false);
});

test('H2H keeps void reasons out of both the wins and losses', () => {
  const done = new Map([['x', { arm: 'sleight', position: 4, passed: false, voidReason: 'BENCH_SELECT' }]]);
  const counts = scoreTable(done).sleight;
  assert.equal(positionTable(done).sleight[4].void, 1);
  assert.equal(counts.passed + counts.failed, 0);
  assert.equal(counts.void, 1);
});

test('browser race preserves recovered selections with a note and records a failed hook as void', () => {
  const denied = 'mcp__plugin_sleight_computer__browser_open';
  const init = JSON.stringify({ type: 'system', subtype: 'init', tools: [denied, 'mcp__sleight-turbo__browser_open'] });
  const denial = JSON.stringify({ type: 'result', permission_denials: [{ tool_name: denied }] });
  const hook = content => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content, is_error: true }] } });
  for (const ok of [true, false]) {
    const grade = eventsText => regradeRow({ task: { name: 'demoid' }, surface: 'sleight',
      wallMs: 1000, outcome: { ok } }, { eventsText });
    const row = grade(init + '\n' + denial);
    assert.equal(row.voidReason, 'DUPLICATE_BROWSER_PERMISSION');
    assert.equal(grade(denial).voidReason, undefined);
    for (const [text, code] of [['Benchmark: select_window is allowed only for the gate', 'BENCH_SELECT'],
      ['BENCHMARK_WINDOW_MISSING: Selection failed', 'BENCHMARK_WINDOW_MISSING']]) {
      const selection = grade(hook(text));
      assert.equal(selection.voidReason, ok ? undefined : code);
      if (ok) assert.ok(selection.postRun.flags.includes(code));
    }
    assert.deepEqual(scoreRounds([{ browser: 'chrome', rows: [row] }]), {});
  }
});

test('a confirmed window retry followed by an unrelated failure stays a failure', () => {
  const denied = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result',
    content: 'Benchmark: select_window is allowed only for the gate', is_error: true }] } });
  const retry = (name, is_error = false) => [
    { type: 'assistant', message: { content: [{ type: 'tool_use', name, id: 'retry' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'retry', content: 'result', is_error }] } },
  ].map(e => JSON.stringify(e)).join('\n');
  const grade = eventsText => regradeRow({ task: { name: 'demoid' }, surface: 'sleight', wallMs: 1000,
    outcome: { ok: false, problems: ['unrelated'] } }, { eventsText });
  const row = grade([denied, retry('mcp__sleight__select_window'), event('later failure')].join('\n'));
  assert.equal(row.passed, false);
  assert.equal(row.voidReason, undefined);
  assert.ok(row.postRun.flags.includes('BENCH_SELECT'));
  for (const other of [retry('js'), retry('select_window', true), retry('select_window') + '\n' + denied])
    assert.equal(grade(denied + '\n' + other).voidReason, 'BENCH_SELECT');
});

for (const recover of [false, true]) test('void retries within the queue budget, recovery=' + recover, async t => {
  const lines = [];
  const out = temp(t);
  let runs = 0;
  const code = await runBank({ smoke: true, untimed: true, smokeTarget: 'firefox-haiku/mdn', out,
    candidateRoot: process.cwd(), ownerAwayFile: join(out, 'away') }, {
    print(line) { lines.push(line); }, identity: () => ({ roots: { G: process.cwd() }, builds: { G: 'offline' } }),
    readEngine: () => ({}), preflight: async () => {}, prepare: async () => ({}),
    execute: async (row, root, dir) => {
      runs++;
      mkdirSync(dir);
      if (runs === 2 && recover) return { ...row, passed: true, seconds: 1 };
      return { ...row, passed: false, seconds: 1, postRun: { voidReason: 'BENCH_SELECT' } };
    },
  });
  assert.equal(runs, 2);
  assert.equal(code, recover ? 0 : 1);
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.equal(report.passed, Number(recover));
  assert.equal(report.failed, 0);
  assert.equal(report.selection.missing, Number(!recover));
  assert.ok(report.history.some(e => e.type === 'slot-retry' && e.row.voidReason === 'BENCH_SELECT'));
  if (!recover) {
    assert.equal(report.verdict.status, 'incomplete');
    assert.equal(report.verdict.missing, 1);
    assert.match(lines.at(-1), /incomplete.*1/i);
    assert.doesNotMatch(lines.at(-1), /FAIL/);
    assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /incomplete.*1/i);
  }
});

test('a release plan with a remaining void is incomplete, with no pass or loss verdict', () => {
  const rows = plan().map(row => ({ ...row, passed: true, noGlideLeak: true, glideServed: true, seconds: 1, turns: 1 }));
  Object.assign(rows[0], { passed: undefined, skipped: true, voidReason: 'BENCH_SELECT' });
  const verdict = score(rows);
  assert.equal(verdict.status, 'incomplete');
  assert.equal(verdict.pass, null);
  assert.equal(verdict.missing, 1);
  assert.equal(verdict.needsTopup, false);
  assert.equal(verdict.errors.length, 0);
});

test('card waits end at resolution or the matching tool reply, whichever comes first', t => {
  const dir = temp(t);
  let at = 1000;
  const forwarded = [];
  const timing = timedCards(options => options.onStatus, dir, () => ({
    trace: (direction, { id }) => forwarded.push([direction, id]),
  }), () => at);
  const status = timing.paymentCardFactory();
  const { trace } = timing.logging();
  trace('call-received', { id: 1 });
  status({ id: 'first', state: 'waiting' });
  at = 3000;
  trace('call-received', { id: 2 });
  trace('to-client', { id: 2 });
  at = 46000;
  trace('to-client', { id: 1 });
  assert.equal(cardTime(dir, 60).cardWaitSeconds, 45);
  trace('call-received', { id: 3 });
  at = 49000;
  status({ id: 'other', state: 'waiting' });
  at = 50000;
  status({ id: 'first', state: 'unavailable' });
  at = 53000;
  status({ id: 'other', state: 'answered' });
  at = 57000;
  trace('to-client', { id: 3 });
  assert.equal(forwarded.length, 6);
  assert.equal(cardTime(dir, 60).cardWaitSeconds, 49);
  assert.deepEqual(cardTime(dir, 50, { started: 0, finished: 50000 }), { cardWaitSeconds: 46, adjustedSeconds: 4 });
});

test('both launch paths record only the wait after card presentation and preserve status delivery', async t => {
  const dir = temp(t);
  const bank = await launchBenchmarkArm({ race: 'firefox' }, { env: { SLEIGHT_TRACE: dir }, launch: async options => {
    assert.equal(typeof options.paymentCardFactory, 'function');
    assert.equal(options.ownRuntimeOptions.paymentCardFactory, options.paymentCardFactory);
    assert.equal(options.ownRuntimeOptions.logging, options.logging);
    const { trace } = options.logging(new Set());
    trace('call-received', { id: 4 });
    const states = [];
    const card = options.paymentCardFactory({ onStatus: ({ state }) => states.push(state), open: async () => ({
      present: (id, data, choices, deliver) => setImmediate(() => deliver({ id, choice: 'cancel' })),
      authenticate: () => true,
    }) });
    try { assert.equal(await card.ask({ session: 'fixture', site: 'private', control: 'test' }), 'cancel'); }
    finally { await card.close(); }
    trace('to-client', { id: 4 });
    assert.deepEqual(states, ['waiting', 'answered']);
    const pair = JSON.parse(readFileSync(join(dir, 'card-waits.jsonl'), 'utf8'));
    assert.equal(pair.length, 2);
    assert.ok(pair.every(Number.isFinite) && pair[1] >= pair[0]);
  } });
  await bank.close();
});

test('release ratios remove the union of card waits only, retaining raw times and grades on all sides', t => {
  const task = 'form-checkout', kind = 'safari-haiku';
  const rows = ['E', 'G', 'A'].map(side => {
    const dir = temp(t), folder = join(dir, 'observations/tasks', task);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'card-waits.jsonl'), '[0,70000]\n[60000,120000]\n[50,10]\n');
    const seconds = side === 'E' ? 180 : 156;
    const row = saveSlot(dir, { task, side, round: 1, kind, seconds, id: kind + '-' + task + '-' + side + '-r1', turns: 3 },
      { graded: { passed: true, completeTrace: true } });
    assert.equal(row.cardWaitSeconds, 120);
    assert.equal(row.adjustedSeconds, seconds - 120);
    assert.equal(row.seconds, seconds);
    return row;
  });
  const report = summary(rows, rows, undefined, undefined, { paired: true });
  assert.equal(report.scoreboard.total.rawTimeRatio, 156 / 180);
  assert.equal(report.scoreboard.total.timeRatio, 36 / 60);
  const group = score(rows).speed.find(g => g.kind === kind);
  assert.deepEqual([group.rawA, group.rawB, group.aTotal, group.bTotal], [180, 156, 60, 36]);
  assert.match(markdown(report), /156 \| 120 \| 36/);
});
