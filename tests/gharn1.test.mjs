import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { regradeRow } from '../bench/fowl/race-score.mjs';
import { getTasks } from '../bench/tasks.mjs';
import { executeRealTask } from '../bench/real-run.mjs';
import { openFixture } from '../bench/real-fixture.mjs';
import { runBank } from '../bench/release-ab/v200/queue.mjs';
import { plan } from '../bench/release-ab/v200/plan.mjs';

const fixture = name => JSON.parse(readFileSync(new URL('./fixtures/' + name + '.json', import.meta.url)));
const temp = t => registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gharn1-')));
const receipts = fixture('gharn1-receipts');
const tasks = getTasks('world');

test('offline regrade rejects the gopen4 tool-input-only MDN pass and keeps five observed visits', () => {
  for (const [index, row] of fixture('firefox-mdn-grades').entries()) {
    const result = regradeRow({ ...row, outcome: { ok: row.wasPassed }, successfulBrowserCalls: row.evidence.successfulCalls });
    assert.equal(result.passed, index !== 0, row.id);
  }
});

// Projected result.json rows plus nonce, URL and receipt from the corresponding transcript.
// Rebuild only the prerequisites proved by the old checks. The bank saved no end inventory.
function replay(t, row) {
  const task = tasks.find(task => task.id === row.task);
  const ctx = { ...row, dir: temp(t) };
  if (row.task === 'cc-new-tab-safari') {
    const expected = { receipt: row.receipt };
    ctx.cc = { kind: 'new-tab', nonce: row.nonce, expected, views: ['', 'arrival'],
      tabs: [{ page: 'start', tab: 'one' }, { page: 'arrival', tab: 'two' }], posted: { ...expected, tab: 'two' } };
  } else {
    task.prepare(ctx);
    if (ctx.document) writeFileSync(ctx.document, 'alpha delta gamma\n');
    else renameSync(join(ctx.folder, 'alpha.txt'), join(ctx.folder, 'renamed.txt'));
  }
  return { task, ctx };
}

for (const row of receipts) test(row.slot + ' lacks independent end evidence', async t => {
  assert.equal(row.taskPassed, true);
  const { task, ctx } = replay(t, row);
  assert.match(String(await task.check(ctx)), /UNOBSERVED/);
});

const ax = { ObjC: { import() {} } };
runInNewContext(readFileSync(new URL('../bench/real-fixture.js', import.meta.url), 'utf8'), ax);

test('TextEdit must lose the window and the document with no remaining save sheet', async t => {
  const { task, ctx } = replay(t, receipts[0]), owned = {};
  const api = { text: () => 'AXWindow', equal: Object.is, matches: () => true,
    hiddenSheet: () => null, windowNumberPresent: () => false, windows: () => [] };
  const grade = extra => task.check({ ...ctx, endEvidence: ax.fixtureEndState(owned,
    { bundle: 'com.apple.TextEdit', mode: 'document' }, {}, { ...api, ...extra }, ctx.fixtureDiagnostics[0].fixtureWindow) });
  for (const change of [{ windows: () => [owned] }, { hiddenSheet: () => ({}) },
    { windows: () => [{}] }, { windowNumberPresent: () => true }, { windows: () => [null] }])
    assert.notEqual(await grade(change), true);
  assert.equal(await grade({}), true);
  writeFileSync(ctx.document, 'alpha beta gamma');
  assert.notEqual(await grade({}), true);
});

test('Finder must keep the exact window on the fixture folder', async t => {
  const { task, ctx } = replay(t, receipts[1]), owned = {};
  const token = ctx.folder.split('/').at(-1);
  const request = { bundle: 'com.apple.finder', mode: 'folder', target: ctx.folder, token,
    fixtureRoot: ctx.dir, finderOwnership: { windowNumber: 9 } };
  const api = { equal: Object.is, finderRole: () => 'AXWindow', windows: () => [owned], path: value => value,
    text: (_, key) => key === 'AXTitle' ? token : ctx.folder, windowNumber: () => 9 };
  const grade = extra => task.check({ ...ctx, endEvidence: ax.fixtureEndState(owned, request, {}, { ...api, ...extra }) });
  for (const change of [{ windows: () => [] }, { windows: () => [{}] }, { windowNumber: () => 8 },
    { text: (_, key) => key === 'AXTitle' ? token : 'wrong' }]) assert.notEqual(await grade(change), true);
  assert.equal(await grade({}), true);
});

test('the retained helper receives grade only after drive and before close', async t => {
  for (const [row, endState] of [[receipts[0], 'closed'], [receipts[1], 'retained']]) {
    const { task, ctx } = replay(t, row);
    const done = Promise.withResolvers(), finder = row.task === 'finder-rename';
    const command = () => JSON.parse(readFileSync(join(ctx.dir, 'window-0-control.json'))).command;
    const lease = await openFixture(ctx, finder ? { app: 'Finder', mode: 'folder', bundle: 'com.apple.finder' } :
      { app: 'TextEdit', mode: 'document', bundle: 'com.apple.TextEdit' }, {
      open: async () => {}, helper: async () => ({ command: 'fake', args: [] }),
      run: (_, args, options) => {
        done.emit = options.onStdout;
        done.emit('{"stage":"armed","running":true}\n{"stage":"ready"}\n');
        return done.promise;
      },
    });
    ctx[finder ? 'finder' : 'app'] = lease;
    const result = await executeRealTask({ ...task, setup: undefined, prompt: () => 'fixture',
      cleanup: async () => {
        const closed = lease.close();
        assert.equal(command(), 'close');
        done.resolve({ exit: { code: 0 }, stdout: '{"stage":"closed"}', groupClean: true });
        await closed;
      } }, ctx, { lockHeld: true, retainFixture: true, drive: async () => {
      assert.equal(command(), 'opened');
      setImmediate(() => {
        assert.equal(command(), 'grade');
        done.emit(JSON.stringify({ stage: 'grade', endState }) + '\n');
      });
      return { code: 0, groupClean: true };
    } });
    assert.equal(result.endEvidence, endState);
    assert.equal(result.passed, true, result.reason ?? result.cleanupError);
  }
});

const mdn = 'firefox-haiku/mdn', edit = 'native-haiku/textedit-edit';
const short = (t, selected) => ({ smoke: true, out: temp(t), candidateRoot: process.cwd(),
  skips: plan({ smoke: true }).map(r => r.kind + '/' + r.task).filter(key => !selected.includes(key))
    .map(target => ({ target, reason: 'outside the selected short run' })) });
const offline = execute => ({ print() {}, preflight: async () => {}, readEngine: () => ({ version: 'offline' }),
  prepare: async () => ({}), identity: () => ({ roots: { G: '.', E: '.' }, builds: { G: 'test', E: 'test' } }),
  execute: async (row, root, dir) => { mkdirSync(dir); return { ...row, ...execute(row) }; } });

test('dry short run prints every selected arm, including the logged out MDN account', async t => {
  const lines = [], called = [];
  const code = await runBank({ ...short(t, [mdn, edit, 'cc-haiku/cc-new-tab-safari']), dryRun: true }, {
    print: line => lines.push(line), readiness: { exists: () => true, login({ command, env }) {
      called.push(command);
      if (env.CLAUDE_CONFIG_DIR.endsWith('/arms/sleight/claude-config')) throw Error('private detail');
    } },
  });
  assert.equal(code, 1);
  assert.equal(called.length, 2);
  const rows = lines.filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.deepEqual(rows.filter(row => !row.skipped).map(row => [row.task, row.login.loggedIn]),
    [['textedit-edit', true], ['mdn', false], ['cc-new-tab-safari', true]]);
  assert.ok(rows.filter(row => row.skipped).every(row => !row.login));
  assert.doesNotMatch(lines.join('\n'), /private detail/);
});

test('short run ignores only unselected rows and fails any selected skip or failure', async t => {
  for (const [result, expected] of [[{ passed: true }, 0], [{ passed: false }, 1],
    [{ passed: true, childFailed: true, childExit: 3 }, 1],
    [{ class: 'harness-skip', skipped: true }, 1], [{ class: 'indeterminate', skipped: true }, 1]]) {
    const opts = short(t, [mdn]);
    assert.equal(await runBank(opts, offline(() => result)), expected);
    assert.equal(JSON.parse(readFileSync(join(opts.out, 'summary.json'))).selection.ok, expected === 0);
  }
});

test('a ready selection checks only its isolated account and an empty selection cannot pass', async t => {
  const config = { exists: () => true, login: ({ env }) => {
    assert.match(env.CLAUDE_CONFIG_DIR, /arms\/sleight\/claude-config$/);
  } };
  for (const selected of [[mdn], []]) {
    const opts = { ...short(t, selected), dryRun: true };
    assert.equal(await runBank(opts, { print() {}, readiness: config }), selected.length ? 0 : 1);
  }
});

test('a completed canary with a failed selected slot exits nonzero', async t => {
  const opts = { smoke: true, paired: true, canary: true, out: temp(t), candidateRoot: process.cwd() };
  const code = await runBank(opts, offline(row => ({ passed: row.task !== 'mdn', seconds: 1, turns: 1 })));
  assert.equal(code, 1);
});
