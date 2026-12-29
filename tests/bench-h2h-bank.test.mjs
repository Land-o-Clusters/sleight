import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { arms, bank, chromePlan, commandFor, grade, plan, refusedArms, tasks } from '../bench/h2h/bank.mjs';
import { invocation, ROOT } from '../bench/release-ab/v200/runner.mjs';

const temp = t => registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-bank-')));
const config = t => ({ dryRun: false, out: temp(t), away: '/fixture/away', admit: async () => {}, print() {},
  signal: new AbortController().signal });
const paid = { usd: 0.1, passed: false, seconds: 1, source: 'modelUsage' };

test('R6 every arm follows all seven peers within groups', () => {
  const rows = plan();
  for (const arm of arms)
    assert.equal(new Set(rows.filter(r => r.arm === arm && r.position > 1).map(r => rows[r.order - 2].arm)).size, 7);
});

test('Review 3 missing sampler refuses startup before trial admission or receipts', async t => {
  for (const generation of [() => { throw Error('timeout'); }, () => null]) {
    const options = { ...config(t), generation, admit: assert.fail, execute: assert.fail };
    await assert.rejects(bank(options), /H2H_CLIPBOARD_UNOBSERVED/);
    assert.equal((await bank({ out: options.out, print() {} })).completed, 0);
  }
});

test('R5 counter timeouts fail only the unobserved slot and retain actual charges across resume', async t => {
  for (const failAt of [1, 2]) {
    let reads = 0;
    const options = { ...config(t), generation() {
      if (++reads === failAt + 1) throw Error('timeout'); // First read is startup readiness.
      return 7;
    } };
    const summary = await bank({ ...options, execute: async () => ({ ...paid, passed: true }) });
    assert.equal(summary.completed, 216);
    assert.equal(summary.spentUsd, failAt === 1 ? 21.5 : 21.6);
    const first = plan()[0];
    const receipt = JSON.parse(readFileSync(join(options.out, first.id, 'receipt.json')));
    assert.equal(receipt.clipboardChanged, null);
    assert.equal(receipt.harnessFault, 'H2H_CLIPBOARD_UNOBSERVED');
    assert.equal(receipt.passed, false);
    assert.equal(summary.table[first.arm].passed, 26);
    assert.deepEqual(await bank({ ...options, execute: assert.fail }), summary);
  }
});

test('round then task then balanced rotation of all eight arms, with no Chrome penalty', () => {
  const rows = plan();
  assert.deepEqual(rows, plan());
  for (const arm of arms) {
    const slots = rows.filter(row => row.arm === arm);
    for (const task of tasks)
      assert.equal(new Set(slots.filter(row => row.kind + '/' + row.task === task).map(r => r.position)).size, 3);
    for (let p = 1; p <= arms.length; p++) {
      const matches = slots.filter(r => r.position === p);
      assert.ok([3, 4].includes(matches.length));
      assert.ok([1, 2].includes(matches.filter(r => r.kind.includes('safari') || r.kind === 'cc-haiku').length));
    }
  }
  assert.ok(arms.includes('sleight') && !arms.includes('chrome-devtools'));
  for (let i = 0; i < rows.length; i += arms.length) {
    const group = rows.slice(i, i + arms.length);
    assert.deepEqual(new Set(group.map(r => r.arm)), new Set(arms));
    for (const [j, row] of group.entries()) {
      assert.equal(row.position, j + 1);
      assert.equal(row.order, i + j + 1);
      assert.equal(row.round, 1 + Math.floor(i / (arms.length * tasks.length)));
      assert.equal(row.kind + '/' + row.task, tasks[(i / arms.length) % tasks.length]);
    }
  }
});

test('Chrome dry manifest is separate and covers identical task sets at API auth', () => {
  const rows = chromePlan();
  assert.equal(rows.length, 63);
  for (const arm of ['sleight-turbo', 'chrome-devtools', 'fmu']) {
    assert.deepEqual(rows.filter(r => r.arm === arm).map(r => [r.task, r.round]),
      rows.filter(r => r.arm === 'chrome-devtools').map(r => [r.task, r.round]));
  }
  assert.ok(rows.every(row => row.auth === 'api' && row.track === 'chrome'));
});

test('unqualified arms are refused independently before launching any fixture', () => {
  const checked = [], output = [];
  const refused = refusedArms(arm => {
    checked.push(arm);
    if (arm === 'fmu' || arm === 'freefall') throw Error('Missing permission');
  }, message => output.push(JSON.parse(message)));
  assert.deepEqual(checked, arms);
  assert.deepEqual([...refused.keys()], ['fmu', 'freefall']);
  assert.deepEqual(output.map(row => row.refused), [...refused.keys()]);
});

test('all three rounds preserve paired invocations except the arm and funding route', async () => {
  const lines = [];
  const forbidden = () => assert.fail('dry run called a live dependency');
  const summary = await bank({ print: l => lines.push(JSON.parse(l)), admit: forbidden, execute: forbidden });
  assert.equal(lines.length, 217);
  assert.equal(summary.projectedUsd, 8.64);
  assert.equal(summary.runnable, 216);
  assert.deepEqual(new Set(lines.slice(0, -1).map(row => row.arm)), new Set(arms));
  const rows = plan();
  assert.equal(new Set(rows.map(row => row.id)).size, 216);
  assert.equal(rows.filter(row => row.arm === 'fmu' && row.skip).length, 0);
  assert.equal(rows.filter(row => row.arm === 'chrome-devtools').length, 0);
  for (const row of rows) {
    assert.ok(row.version);
    if (row.skip) { assert.throws(() => commandFor(row, '/out')); continue; }
    const call = commandFor(row, '/out'), original = invocation(row, ROOT, '/out');
    assert.ok(call.args.includes('claude-haiku-5-5'));
    assert.equal(call.args[call.args.indexOf('--auth') + 1], 'api');
    assert.deepEqual(call.args.map(s => s === 'h2h-' + row.arm ? 'sleight' : s === 'api' ? 'login' : s), original.args);
    assert.equal(call.native, ['native-haiku', 'cc-haiku'].includes(row.kind));
  }
});

test('measure round one, interrupt at a boundary, resume including failed tasks, preserve measured spend', async t => {
  const options = config(t), ids = new Set(), log = [];
  const execute = async row => {
    assert.ok(!ids.has(row.id)); ids.add(row.id);
    return paid;
  };
  await assert.rejects(bank({ ...options, execute, print: line => log.push(JSON.parse(line)),
    admit: () => { if (ids.size === tasks.length * arms.length) throw Error('pause'); } }), /pause/);
  const calibrated = log.find(row => row.firstRoundUsd !== null && row.calibrationCount === 72);
  assert.equal(calibrated.firstRoundUsd, 7.2);
  assert.equal(calibrated.projectedUsd, 21.6);
  const summary = await bank({ ...options, execute });
  assert.equal(summary.completed, 216);
  assert.equal(summary.spentUsd, 21.6);
  assert.equal((await bank({ ...options, execute })).completed, 216);
  const path = join(options.out, plan()[0].id, 'receipt.json');
  const receipt = JSON.parse(readFileSync(path));
  writeFileSync(path, JSON.stringify({ ...receipt, version: 'stale' }));
  await assert.rejects(bank({ ...options, execute }), /RESUME_MISMATCH/);
});

test('a projection over the remaining authorization stops before the next trial and remains stopped after restart', async t => {
  let count = 0;
  const options = { ...config(t), execute: async () => { count++; return { ...paid, usd: count <= 8 ? 0.25 : 0.6 }; } };
  await assert.rejects(bank(options), /H2H_BUDGET/);
  assert.equal(count, 9);
  await assert.rejects(bank(options), /H2H_BUDGET/);
  assert.equal(count, 9);
});
test('missing spend and interrupted attempts cannot become free retries', async t => {
  const options = { ...config(t), execute: async () => ({ ...paid, usd: null }) };
  await assert.rejects(bank(options), /H2H_UNPRICED/);
  await assert.rejects(bank(options), /H2H_INCOMPLETE/);
});
const cost = row => ({ name: row.arm, version: row.version, model: row.model, auth: 'api', usd: 0.02, source: 'modelUsage' });
test('native timing is outer seconds and retained TextEdit fails the paired end grade', t => {
  const root = temp(t), row = plan().find(r => r.arm === 'axline'), call = commandFor(row, root);
  mkdirSync(join(root, 'bench/results'), { recursive: true });
  const path = join(root, 'bench/results/test.json');
  writeFileSync(join(root, 'command.log'), 'results: ' + path);
  const raw = { task: row.task, arm: 'h2h-axline', run: 1, passed: true, seconds: 17, agentSeconds: 4,
    endEvidence: 'retained', groupClean: true, h2h: cost(row) };
  const run = () => {
    writeFileSync(path, JSON.stringify({ auth: 'api', model: row.model, results: [raw] }));
    return grade(row, root, call, { code: 0 }, root);
  };
  assert.equal(run().passed, false);
  raw.endEvidence = 'closed';
  assert.equal(run().passed, true);
  assert.equal(run().seconds, 17);
  raw.h2h = { ...cost(row), failed: true, usd: 0, source: 'timeout-no-reported-usage' };
  assert.equal(run().passed, false);
  assert.equal(run().harnessFault, undefined);
  raw.h2h = cost(row);
  raw.permissionPrompt = true;
  assert.throws(run, /PERMISSION_PROMPT/);
});
test('browser timing is wallMs and a memory answer without a tool call fails', t => {
  const root = temp(t), row = plan().find(r => r.arm === 'axline' && r.task === 'survey-p10'), call = commandFor(row, root), folder = join(root, 'browser');
  mkdirSync(join(folder, row.task), { recursive: true });
  writeFileSync(join(root, 'command.log'), '');
  writeFileSync(join(folder, 'report.md'), 'ok');
  writeFileSync(join(folder, 'cleanup.json'), JSON.stringify({ browserClosed: true, profileDeleted: true }));
  writeFileSync(join(folder, 'results.json'), JSON.stringify([{ surface: 'h2h-axline', task: { name: row.task, browser: 'firefox' },
    wallMs: 12345, agentSeconds: 2, outcome: { ok: true }, run: { h2h: cost(row), groupClean: true } }]));
  writeFileSync(join(folder, row.task, 'stderr.txt'), '');
  const events = join(folder, row.task, 'events.jsonl');
  writeFileSync(events, '');
  const run = () => grade(row, root, call, { code: 0 });
  assert.equal(run().passed, false);
  writeFileSync(events, JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', status: 'completed' } }));
  assert.equal(run().seconds, 12.345);
  assert.equal(run().passed, true);
  const [raw] = JSON.parse(readFileSync(join(folder, 'results.json')));
  raw.errorClass = { class: 'no tools' };
  raw.outcome = { ok: false, problems: ['MCP disconnected'] };
  writeFileSync(join(folder, 'results.json'), JSON.stringify([raw]));
  writeFileSync(join(folder, 'harness-failure.json'), JSON.stringify({ class: 'no tools', decided: 'automatic',
    count: 1, total: 1, tasks: [row.task] }));
  assert.equal(run().harnessFault, 'no tools');
  assert.equal(run().usd, 0.02);
  writeFileSync(join(folder, 'cleanup.json'), '{}');
  assert.throws(run, /CLEANUP_ERROR/);
});

test('stream and explicit no-usage failures leave resumable receipts and count towards spend', async t => {
  const options = config(t);
  let count = 0;
  const execute = async () => {
    count++;
    if (count === 1) return { ...paid, source: 'stream' };
    if (count === 2) return { ...paid, usd: 0, source: 'pre-submit', harnessFault: 'setup' };
    return paid;
  };
  assert.equal((await bank({ ...options, execute })).spentUsd, 21.5);
  assert.equal((await bank({ ...options, execute })).completed, 216);
  assert.equal(count, 216);
  await assert.rejects(bank({ ...config(t), execute: async () => ({ ...paid, usd: 0 }) }), /UNPRICED/);
});

test('tool-only timeout receipts count as losses and survive resume without stopping an arm', async t => {
  const options = config(t);
  const execute = async row => row.arm === 'axline' && row.round === 1
    ? { ...paid, usd: 0, source: 'timeout-no-reported-usage' } : paid;
  const summary = await bank({ ...options, execute });
  assert.equal(summary.completed, 216);
  assert.equal(summary.calibrationCount, 63);
  assert.deepEqual(summary.table.axline, { passed: 0, failed: 27, harnessFaults: 0, firstRoundFaults: 0 });
  assert.deepEqual(await bank({ ...options, execute: assert.fail }), summary);
});

test('a Freefall cap receipt parks only Freefall including on resume', async t => {
  const options = config(t);
  let freefall = 0;
  const execute = async row => row.arm === 'freefall' ? { ...paid, capReached: ++freefall === 1 } : paid;
  const summary = await bank({ ...options, execute });
  assert.equal(summary.completed, 190);
  assert.equal(summary.projectedUsd, summary.spentUsd);
  assert.equal((await bank({ ...options, execute })).completed, 190);
  assert.equal(freefall, 1);
});

test('ordinary first-round faults remain counted across a pause without parking the arm', async t => {
  const options = config(t);
  const counts = {};
  const execute = async row => {
    const n = counts[row.arm] = (counts[row.arm] ?? 0) + 1;
    if (row.arm === 'axline' && n !== 2 || row.arm === 'cua' && (n <= 3 || row.round === 2))
      return { ...paid, harnessFault: 'DRIVER_ERROR' };
    return { ...paid, passed: row.arm === 'peekaboo' };
  };
  await assert.rejects(bank({ ...options, execute, admit() { if (counts.axline === 4) throw Error('pause'); } }), /pause/);
  const { table, completed, spentUsd } = await bank({ ...options, execute });
  assert.equal(counts.axline, 27);
  assert.equal(counts.freefall, 27);
  assert.deepEqual(table.axline, { passed: 0, failed: 1, harnessFaults: 26, firstRoundFaults: 8 });
  assert.deepEqual(table.freefall, { passed: 0, failed: 27, harnessFaults: 0, firstRoundFaults: 0 });
  assert.equal(table.peekaboo.passed, 27);
  assert.equal(table.cua.harnessFaults, 12);
  assert.equal(table.cua.failed, 15);
  assert.equal(completed, 216);
  assert.equal(spentUsd, 21.6);
  assert.deepEqual((await bank({ ...options, execute: assert.fail })).table, table);
});

test('a priced outer safety stop keeps its charge without granting a restart', async t => {
  const options = config(t);
  await assert.rejects(bank({ ...options, execute: async () => ({ ...paid, seconds: null, source: 'stream',
    safetyStop: true, harnessFault: 'RUNNER_STOPPED' }) }), /RUNNER_STOPPED/);
  assert.equal(JSON.parse(readFileSync(join(options.out, plan()[0].id, 'receipt.json'))).usd, 0.1);
  await assert.rejects(bank({ ...options, execute: assert.fail }), /reconcile/);
});

for (const arm of ['claude-cu', 'freefall']) test(arm + ' distinguishes foreground loss from executor and grant faults', t => {
  const root = temp(t), row = plan().find(r => r.arm === arm), call = commandFor(row, root);
  mkdirSync(join(root, 'bench/results'), { recursive: true });
  const path = join(root, 'bench/results/result.json');
  writeFileSync(join(root, 'command.log'), 'results: ' + path);
  for (const harnessFault of ['H2H_GRANT', 'H2H_FRONT_APP', 'H2H_EXECUTOR', 'Messages HTTP 429']) {
    const raw = { task: row.task, arm: 'h2h-' + arm, run: 1, passed: false, seconds: 0, groupClean: true,
      h2h: { ...cost(row), harnessFault, failed: true, usd: 0, source: 'pre-submit' } };
    writeFileSync(path, JSON.stringify({ auth: 'api', model: row.model, results: [raw] }));
    const result = grade(row, root, call, { code: 1 }, root);
    assert.equal(result.safetyStop, harnessFault === 'H2H_FRONT_APP');
    assert.equal(result.harnessFault, harnessFault);
  }
});

test('quarantine one failed executor through resume but stop immediately on unsafe cleanup', async t => {
  const options = config(t);
  const summary = await bank({ ...options, execute: async row => row.arm === 'claude-cu'
    ? { ...paid, harnessFault: 'H2H_EXECUTOR' } : paid });
  assert.equal(summary.completed, 190);
  assert.equal(summary.table['claude-cu'].stopped, 'H2H_EXECUTOR');
  assert.equal(summary.table.sleight.failed, 27);
  assert.deepEqual(await bank({ ...options, execute: assert.fail }), summary);
  let calls = 0;
  await assert.rejects(bank({ ...config(t), execute: async () => {
    calls++;
    return { ...paid, harnessFault: 'CLEANUP_ERROR', safetyStop: true };
  } }), /RUNNER_STOPPED/);
  assert.equal(calls, 1);
});

test('clipboard change marks the affected slot for each arm, including opaque planners, and preserves cost on resume', async t => {
  let generation = 7;
  const options = { ...config(t), generation: () => generation };
  const summary = await bank({ ...options, execute: async row => {
    if (row.order <= 8) generation++;
    return { ...paid, passed: true };
  } });
  assert.equal(summary.spentUsd, 21.6);
  for (const row of plan().slice(0, 8)) {
    assert.equal(summary.table[row.arm].harnessFaults, 1);
    assert.equal(summary.table[row.arm].passed, 26);
    assert.equal(summary.byPosition[row.arm][row.position].harnessFaults, 1);
    const receipt = JSON.parse(readFileSync(join(options.out, row.id, 'receipt.json')));
    assert.equal(receipt.clipboardChanged, true);
    assert.equal(receipt.harnessFault, 'H2H_CLIPBOARD_CHANGED');
  }
  assert.deepEqual(await bank({ ...options, execute: assert.fail }), summary);
});
