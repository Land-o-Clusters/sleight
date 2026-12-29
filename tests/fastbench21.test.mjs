import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { identity, parseArgs, runBank } from '../bench/release-ab/v200/queue.mjs';
import { plan } from '../bench/release-ab/v200/plan.mjs';
import { childEnv } from '../bench/release-ab/v200/runner.mjs';

const args = ['--fast', '--baseline-root', 'base', '--owner-away-file', 'away', '--out', 'out'];
const options = () => parseArgs(args, true);
const text = (out, file) => readFileSync(join(out, file), 'utf8');
const bank = out => JSON.parse(text(out, 'bank.json'));

test('fast is development only, exactly 21 matched double rounds reversing first arm', () => {
  const rows = plan(options());
  assert.equal(rows.length, 84);
  assert.equal(plan().length, 510);
  assert.equal(plan({ smoke: true, paired: true }).length, 118);
  assert.equal(new Set(rows.map(r => r.id)).size, 84);
  assert.equal(new Set(rows.map(r => r.kind + r.task)).size, 21);
  for (const row of rows.filter(r => r.task === 'form-settings')) {
    const env = childEnv(row, 'cfg', { SLEIGHT_SETTINGS_SELECT_ROUTE: 'command-flag' });
    assert.equal(env.SLEIGHT_SETTINGS_SELECT_ROUTE, 'command-flag');
  }
  for (let i = 0; i < rows.length; i += 4) {
    const block = rows.slice(i, i + 4);
    assert.equal(new Set(block.map(r => r.kind + r.task)).size, 1);
    assert.deepEqual(block.map(r => r.round), [1, 1, 2, 2]);
    assert.match(block.map(r => r.side).join(''), /^(AGGA|GAAG)$/);
    for (const row of block) assert.equal(childEnv(row, 'cfg').SLEIGHT_RUNTIME, 'own');
  }
  assert.throws(() => parseArgs(args, false));
  for (const option of ['--canary', '--untimed', '--cloud', '--paired'])
    assert.throws(() => parseArgs([...args, option], true));
  assert.throws(() => parseArgs(args.slice(0, 1).concat(args.slice(3)), true));
  assert.throws(() => parseArgs([...args, '--skip', 'native-haiku/textedit-edit', '--reason', 'x'], true));
});

test('two clean roots are pinned independently, schedule is bound to product identity', () => {
  const opts = options();
  // Use real harness bytes with simulated git identity.
  opts.baselineRoot = opts.candidateRoot;
  const info = identity(opts, { readGit: (_root, op, arg) => op === 'rev-parse' ? arg : '' });
  assert.deepEqual(info.roots, { A: opts.baselineRoot, G: opts.candidateRoot });
  assert.ok(info.scheduleHash);
});

test('dry run prints the development warning, stop rule, timed parts and slots without probes', async () => {
  const lines = [];
  const code = await runBank(parseArgs([...args, '--dry-run'], true), {
    print: s => lines.push(s), readiness: { exists: () => assert.fail('login') }, execute: () => assert.fail('live'),
  });
  assert.equal(code, 0);
  assert.match(lines[0], /release.*full bank/i);
  assert.equal(lines.filter(l => l.startsWith('{')).length, 84);
  assert.match(lines.join('\n'), /64 slots.*min/);
  assert.match(lines.join('\n'), /20 slots.*min/);
  assert.match(lines.join('\n'), /preflight.*min/i);
  assert.match(lines.join('\n'), /4 passes/);
  const command = 'bench/release-ab/glide-smoke.mjs --fast --baseline-root ../../sleight --owner-away-file ../ledger/vc/night/owner-away --out ../race-1017/fastbench21 --dry-run';
  const output = execFileSync(process.execPath, command.split(' '), { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(output.split('\n').filter(l => l.startsWith('{')).length, 84);
  assert.match(output, /^# Development comparison/);
});

function fixture(t) {
  const out = mkdtempSync(join(realpathSync(tmpdir()), 'fastbench-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const opts = { ...options(), out }, calls = [];
  const roots = { A: opts.baselineRoot, G: opts.candidateRoot };
  const deps = {
    print() {}, preflight() {}, readEngine: () => null, checkLock() {},
    readiness: { exists: () => true, login() {} },
    identity: () => ({ roots, builds: { A: 'a', G: 'g' }, harnessHash: 'h', scheduleHash: 's' }),
    prepare: async root => ({ root, status: 'ready' }),
    execute: async (row, root, dir, away, config) => {
      mkdirSync(dir);
      if (!['native-haiku', 'cc-haiku'].includes(row.kind)) {
        mkdirSync(join(dir, 'browser'));
        writeFileSync(join(dir, 'browser', 'cleanup.json'), '{"browserClosed":true,"profileDeleted":true}');
      }
      assert.equal(root, roots[row.side]);
      assert.equal(config.glidePreparation.root, root);
      calls.push(row);
      return { ...row, passed: true, seconds: row.side === 'G' ? 8 : 10, turns: 2, toolCalls: 1,
        glideServed: true, transcript: { toolCalls: 1, toolErrors: 0 }, phases: { launched: [{ launched: true,
          bundle: row.kind.includes('safari') ? 'com.apple.Safari' : 'org.mozilla.firefox' }] } };
    },
  };
  return { opts, out, deps, calls };
}

test('two unscored browser probes precede measured slots and the report gives the paired interval', async t => {
  const { opts, deps, out, calls } = fixture(t);
  assert.equal(await runBank(opts, deps), 0);
  assert.deepEqual(calls.slice(0, 2).map(r => [r.kind, r.side]), [['as3-safari', 'A'], ['as3-firefox', 'G']]);
  assert.equal(calls.length, 86);
  assert.equal(Object.keys(bank(out).slotAttempts).length, 84);
  const summary = JSON.parse(text(out, 'summary.json'));
  assert.equal(summary.fast.pairs, 42);
  assert.ok(Math.abs(summary.fast.ratio - .8) < 1e-6);
  assert.match(text(out, 'summary.md').split('\n')[0], /release.*full bank/i);
  assert.match(text(out, 'summary.md'), /6 of 9/);
});

for (const fault of ['login', 'no-call', 'no-launch', 'lock', 'harness', 'void', 'cleanup', 'post-lock', 'browser']) {
  test('fast pauses without charging a slot on ' + fault, async t => {
    const { opts, deps, out, calls } = fixture(t);
    const run = deps.execute;
    if (fault === 'login') deps.readiness.login = () => { throw Error('unavailable'); };
    if (fault === 'post-lock') deps.checkLock = () => { if (calls.length === 3) throw Error('LIVE_LOCK_KEPT'); };
    deps.execute = async (...args) => {
      const result = await run(...args);
      if (fault === 'no-call') return { ...result, toolCalls: 0, transcript: {} };
      if (fault === 'no-launch') return { ...result, phases: {} };
      if (fault === 'browser') writeFileSync(join(args[2], 'browser', 'harness-failure.json'), '{}');
      if (calls.length === 3) {
        if (fault === 'lock') throw Object.assign(Error('retained'), { code: 'LIVE_LOCK_KEPT' });
        if (fault === 'harness') throw Error('HARNESS_ERROR');
        if (fault === 'void') return { ...result, class: 'indeterminate' };
        if (fault === 'cleanup') return { ...result, cleanupWarning: 'unverified' };
      }
      return result;
    };
    assert.equal(await runBank(opts, deps), 2);
    assert.deepEqual(bank(out).slotAttempts, {});
    assert.deepEqual(bank(out).completed, {});
    assert.ok(bank(out).stop);
    assert.equal(calls.length, fault === 'login' ? 0 : fault.startsWith('no-') || fault === 'browser' ? 1 : 3);
    assert.match(bank(out).stop.cause, ({
      login: /LOGIN/, 'no-call': /CALL_OR_LAUNCH/, 'no-launch': /CALL_OR_LAUNCH/,
      lock: /LIVE_LOCK_KEPT/, 'post-lock': /LIVE_LOCK_KEPT/, harness: /HARNESS_ERROR/,
      void: /HARNESS_PAUSE/, cleanup: /cleanup/, browser: /BROWSER_HARNESS/,
    })[fault]);
    if (fault === 'harness') {
      deps.execute = run;
      assert.equal(await runBank({ ...opts, resume: true, cleared: bank(out).stop.step }, deps), 0);
      assert.equal(calls[5].id, calls[2].id);
    }
  });
}

test('one symmetric screen after 16 complete tasks, terminal on resume', async t => {
  const { opts, deps, out, calls } = fixture(t);
  const run = deps.execute;
  deps.execute = async (...args) => {
    const result = await run(...args);
    if (calls.length > 2 && calls.length <= 26 && result.side === 'G' && result.round === 1) result.passed = false;
    return result;
  };
  assert.equal(await runBank(opts, deps), 1);
  assert.equal(calls.length, 66);
  assert.equal(bank(out).earlyStop.leader, 'A');
  assert.equal(bank(out).earlyStop.p, .03125);
  assert.equal(await runBank({ ...opts, resume: true }, deps), 1);
  assert.equal(calls.length, 66);
});

test('completed slots survive a mid-pair failure and restart rechecks both probes', async t => {
  const { opts, deps, out, calls } = fixture(t);
  const run = deps.execute;
  deps.execute = async (...args) => {
    const result = await run(...args);
    if (calls.length === 4) throw Error('LIVE_HOLD');
    return result;
  };
  assert.equal(await runBank(opts, deps), 2);
  assert.deepEqual(Object.keys(bank(out).completed), [calls[2].id]);
  assert.equal(await runBank({ ...opts, resume: true }, deps), 0);
  assert.equal(calls[6].id, calls[3].id);
  assert.equal(calls.filter(r => r.id === calls[2].id).length, 1);
});

test('four passes from two tasks cannot stop, the same six-task win works for either side', async () => {
  const { screen } = await import('../bench/release-ab/v200/fastbench.mjs');
  assert.equal(screen([2, 2, ...Array(14).fill(0)]), null);
  assert.equal(screen([...Array(6).fill(1), ...Array(10).fill(0)]).leader, 'G');
});

test('a proven agent timeout is a loss on any browser child exit, even with a missing report', async t => {
  const { opts, deps, out, calls } = fixture(t);
  const run = deps.execute;
  deps.execute = async (...args) => {
    const row = await run(...args);
    if (row.task !== 'form-travel') return row;
    writeFileSync(join(args[2], 'browser', 'failure.json'), '{"error":"cancelled"}');
    return { ...row, class: 'glide-fail', passed: false, childFailed: true,
      childExit: [130, null, 1, 130][calls.length - 11], receiptError: 'missing report',
      facts: { timeoutPhase: 'agent' }, quarantine: { exited: true }, toolCalls: 0, transcript: null };
  };
  assert.equal(await runBank(opts, deps), 1);
  const state = bank(out);
  assert.equal(Object.keys(state.completed).length, 84);
  assert.equal(Object.values(state.completed).filter(r => !r.passed).length, 4);
  assert.equal(Object.values(state.slotAttempts).flat().length, 84);
});

test('a timed out browser still pauses without cleanup proof', async t => {
  const { pauseReason } = await import('../bench/release-ab/v200/fastbench.mjs');
  const timeout = { class: 'glide-fail', passed: false, facts: { timeoutPhase: 'agent' }, toolCalls: 2 };
  assert.match(pauseReason(timeout), /cleanup/);
  for (const extra of [{ cleanupWarning: 'unknown' }, { quarantine: { exited: false } }, { groupClean: false }])
    assert.ok(pauseReason({ ...timeout, quarantine: { exited: true }, ...extra }));
});

for (const [name, reason, callsMade, expected] of [
  ['login', 'Not logged in. Please run /login', 0, /LOGIN_LOST/],
  ['limit', "You've hit your usage limit", 2, /USAGE_LIMIT/],
  ['no result', '', 0, /NO_TOOL_CALL/],
  ['transcript', 'task failed', 2, /USAGE_LIMIT/],
  ['rejected after grade', '', 2, /USAGE_LIMIT/],
]) test('mid-run ' + name + ' stops at the first affected slot without charging', async t => {
  const { opts, deps, out, calls } = fixture(t);
  const run = deps.execute;
  deps.execute = async (...args) => {
    const row = await run(...args);
    if (calls.length !== 13) return row;
    if (name === 'rejected after grade') {
      writeFileSync(join(args[2], 'transcript.jsonl'),
        JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }));
      return row;
    }
    if (name === 'transcript') writeFileSync(join(args[2], 'transcript.jsonl'),
      JSON.stringify({ type: 'result', is_error: true, result: "You've hit your limit · resets soon" }));
    return { ...row, passed: false, childFailed: true, childExit: 1, reason, toolCalls: callsMade,
      transcript: { toolCalls: callsMade } };
  };
  assert.equal(await runBank(opts, deps), 2);
  const state = bank(out);
  assert.equal(calls.length, 13);
  assert.match(state.stop.cause, expected);
  assert.equal(state.stop.step, plan(opts)[10].id);
  assert.equal(Object.keys(state.slotAttempts).length, 10);
  assert.equal(Object.keys(state.completed).length, 10);
});

test('three consecutive harness errors across cleared retries remain uncharged and named', async t => {
  // All three archived attempts must survive even in the same millisecond.
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { opts, deps, out } = fixture(t);
  const run = deps.execute;
  deps.execute = async (...args) => {
    const row = await run(...args);
    if (row.round) throw Error('HARNESS_ERROR');
    return row;
  };
  for (let i = 0; i < 3; i++) {
    assert.equal(await runBank(opts, deps), 2);
    assert.deepEqual(bank(out).slotAttempts, {});
    Object.assign(opts, { resume: true, cleared: bank(out).stop.step });
  }
  assert.match(bank(out).stop.cause, /THREE_CONSECUTIVE_HARNESS_ERRORS.*HARNESS_ERROR/);
  deps.execute = run;
  assert.equal(await runBank(opts, deps), 0);
  assert.equal(bank(out).harnessErrors, 0);
});

test('speed excludes the card wait on either arm while elapsed speed and both wait totals stay visible', async () => {
  const { fastSummary, fastMarkdown } = await import('../bench/release-ab/v200/fastbench.mjs');
  for (const side of ['A', 'G']) {
    const rows = plan(options()).map(row => {
      const wait = row.side === side && row.task === 'form-checkout' ? 120 : 0;
      return { ...row, seconds: (row.side === 'A' ? 10 : 9) + wait, cardWaitSeconds: wait, passed: true };
    });
    const fast = fastSummary(rows, new Set());
    assert.ok(Math.abs(fast.ratio - .9) < 1e-8);
    assert.ok(Math.abs(fast.elapsed.ratio - fast.ratio) > .05);
    assert.equal(fast.cardWaitSeconds[side], 240);
    assert.match(fastMarkdown({ fast }), /card wait.*240/i);
  }
});

test('old bank counts only distinct expired card results and respects measured zero', async t => {
  const { legacyCardWait } = await import('../bench/release-ab/v200/fastbench-replay.mjs');
  const { out } = fixture(t);
  const reply = (id, cellMs = 120200, text = "PAYMENT_REQUIRED: No answer came on sleight's card, so stopped") =>
    JSON.stringify({ direction: 'to-client', msg: { id, result: { isError: true,
      timing: { cellMs }, content: [{ type: 'text', text }] } } });
  writeFileSync(join(out, 'trace-1.jsonl'), [reply(1), reply(1), reply(2, 119999),
    reply(3, 120500, 'PAYMENT_REQUIRED: blocked')].join('\n'));
  writeFileSync(join(out, 'trace-2.jsonl'), reply(1));
  assert.equal(legacyCardWait(out), 240);
  assert.equal(legacyCardWait(out, 0), 0);
});

test('old bank also counts timed waiting replies and unions overlapping expiries', async t => {
  const { legacyCardWait } = await import('../bench/release-ab/v200/fastbench-replay.mjs');
  const { out } = fixture(t);
  const reply = (id, ms, text = "sleight: waiting for the user's answer on sleight's card.") => [
    { t: new Date(0), direction: 'call-received', msg: { id } },
    { t: new Date(ms), direction: 'to-client', msg: { id, result: { isError: true, content: [{ text }] } } },
  ].map(e => JSON.stringify(e)).join('\n');
  const file = join(out, 'trace-1.jsonl');
  writeFileSync(file, [reply(13, 45141), reply(13, 45141), reply(15, 44999), reply(16, 50000, 'other')].join('\n'));
  assert.equal(legacyCardWait(out), 45);
  writeFileSync(join(out, 'trace-2.jsonl'), reply(13, 120141, "PAYMENT_REQUIRED: No answer came on sleight's card, stopped"));
  assert.equal(legacyCardWait(out), 120);
});

test('replay reads benchgrade cardWaitSeconds by ID on all sides, preserving a measured zero', async () => {
  const { replayRows } = await import('../bench/release-ab/v200/fastbench-replay.mjs');
  const rows = ['E', 'G', 'A'].map(side => ['task-' + side + '-r1', 1, 180, 170, '', '', [], null]);
  const tsv = ['id\tside\tseconds\tcardWaitSeconds\tadjustedSeconds',
    'task-A-r1\tA\t180\t7\t173', 'task-E-r1\tE\t180\t45\t135', 'task-G-r1\tG\t180\t120\t60'].join('\n');
  assert.deepEqual(replayRows(rows, tsv).map(r => r[8]), [45, 120, 7]);
  rows[0][8] = 0;
  assert.deepEqual(replayRows(rows, tsv).map(r => r[8]), [0, 120, 7]);
  assert.throws(() => replayRows(rows, tsv.replace('120', 'NaN')));
});

test('unused comparison drops both arms of each sampled pair and any void pair', async () => {
  const { unusedPairs } = await import('../bench/release-ab/v200/fastbench-replay.mjs');
  const pairs = [{ task: 'a', round: 1 }, { task: 'a', round: 2 }, { task: 'b', round: 1, invalid: true }];
  assert.deepEqual(unusedPairs(pairs, [pairs[0]]), [pairs[1]]);
});
