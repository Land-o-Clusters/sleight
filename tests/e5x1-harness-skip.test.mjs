import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { atomic, parseArgs, runBank } from '../bench/release-ab/v200/queue.mjs';
import { plan } from '../bench/release-ab/v200/plan.mjs';
import { legacyStop } from './fixtures/glh1-legacy-stop.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const reason = 'Finder fixture harness: inline name editor and fixture-identity-changed (FINDERH1), known problem';
const target = 'native-haiku/finder-create-folder';
const skip = (name = target, text = reason) => ({ target: name, reason: text });
const read = (out, file = 'bank.json') => JSON.parse(readFileSync(join(out, file), 'utf8'));
const fixture = t => registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'e5x1-')));
const config = out => ({ smoke: true, untimed: true, out, candidateRoot: ROOT, baselineRoot: ROOT,
  ownerAwayFile: join(out, 'away') });
const args = out => ['--out', out, '--owner-away-file', join(out, 'away'), '--untimed'];
const matches = (row, name = target) => `${row.kind}/${row.task}` === name;
const good = async (row, root, dir) => {
  mkdirSync(dir);
  return { ...row, passed: true, seconds: 2, turns: 3, glideServed: true };
};
const deps = execute => ({ print: () => {}, preflight: async () => {}, readEngine: () => ({ version: 'offline', build: '1' }), prepare: async () => ({ status: 'ready' }),
  identity: () => ({ smoke: true, roots: { G: ROOT }, products: { G: 'product' }, builds: { G: 'commit' },
    harnessHash: 'harness', scheduleHash: 'schedule' }), execute });

test('smoke parser accepts repeated task/reason pairs and a shared reason for several tasks', t => {
  const base = args(fixture(t));
  const second = 'native-haiku/finder-rename';
  assert.deepEqual(parseArgs([...base, '--skip', target, '--reason', reason,
    '--skip', second, '--reason', 'second fixture'], true).skips, [skip(), skip(second, 'second fixture')]);
  assert.deepEqual(parseArgs([...base, '--skip', target, '--skip', second, '--reason', reason], true).skips,
    [skip(), skip(second)]);
});

test('CLI refuses unknown or absent smoke tasks, empty reasons, duplicate tasks and timed banks before output', t => {
  const out = join(fixture(t), 'absent'), base = args(out);
  for (const extra of [
    ['--skip', target], ['--skip', target, '--reason', '  '], ['--skip', target, '--reason', ''],
    ['--skip', 'native-haiku/finder-missing', '--reason', reason],
    ['--skip', 'chrome-haiku/form-checkout', '--reason', reason],
    ['--skip', target, '--skip', target, '--reason', reason],
    ['--skip', target, '--reason', reason, '--exclude', target],
    ['--skip', target, '--reason', reason, '--rerun-group', 'native-haiku'],
  ]) {
    const result = spawnSync(process.execPath, [join(ROOT, 'bench/release-ab/glide-smoke.mjs'), ...base, ...extra], {
      encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
    });
    assert.equal(result.status, 2, JSON.stringify(extra) + result.stderr);
    assert.equal(existsSync(out), false);
  }
  const timed = ['--bank', 'validation-200e5x1', '--out', out, '--baseline-root', ROOT,
    '--owner-away-file', join(out, 'away')];
  const result = spawnSync(process.execPath, [join(ROOT, 'bench/release-ab/v200/queue.mjs'), ...timed,
    '--skip', target, '--reason', reason], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 2); assert.match(result.stderr, /--skip is smoke-only/);
  assert.equal(existsSync(out), false);
  assert.equal(parseArgs([...timed, '--exclude', target, '--reason', reason]).exclude, target);
  assert.throws(() => parseArgs([...base, '--exclude', target, '--reason', reason], true), /Bank repair/);
});

test('real smoke CLI dry-run marks each skipped slot with its reason and creates no bank', t => {
  const out = join(fixture(t), 'absent');
  const result = spawnSync(process.execPath, [join(ROOT, 'bench/release-ab/glide-smoke.mjs'), ...args(out),
    '--skip', target, '--reason', reason, '--dry-run'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
      env: { HOME: fixture(t), PATH: process.env.PATH } });
  assert.equal(result.status, 1, result.stderr);
  const rows = result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.equal(rows.length, 59);
  assert.ok(rows.filter(row => !row.skipped).every(row => row.login.loggedIn === false));
  assert.deepEqual(rows.filter(row => row.skipped).map(row => row.status), [`skipped (harness): ${reason}`]);
  assert.equal(existsSync(out), false);
});

test('real queue persists skips before preparation or any slot and counts them separately from results', async t => {
  const out = fixture(t), opt = { ...config(out), skips: [skip(), skip('native-haiku/finder-rename')] };
  let calls = 0;
  const check = () => assert.deepEqual(read(out).skips.map(({ target, reason }) => ({ target, reason })), opt.skips);
  const dependencies = { ...deps(async (row, root, dir) => {
    check(); calls++;
    assert.equal(opt.skips.some(entry => matches(row, entry.target)), false);
    return good(row, root, dir);
  }), prepare: async () => { check(); return { status: 'ready' }; } };
  assert.equal(await runBank(opt, dependencies), 0);
  assert.equal(calls, 57);
  const state = read(out), report = read(out, 'summary.json');
  assert.deepEqual(report.selection, { total: 57, passed: 57, failed: 0, missing: 0, ok: true });
  assert.equal(Object.keys(state.completed).length, 57);
  assert.equal(state.history.filter(event => event.type === 'harness-skip').length, 2);
  assert.deepEqual([report.planned, report.ran, report.passed, report.failed, report.skipped, report.excluded, report.notRun],
    [59, 57, 57, 0, 2, 0, 0]);
  assert.deepEqual(report.totals, { seconds: 114, turns: 171, turnsMissing: 0 });
  assert.equal(report.timingResult, false);
  const skipped = report.rows.filter(row => row.skipped);
  assert.equal(skipped.length, 2);
  for (const row of skipped) {
    assert.equal(row.status, `skipped (harness): ${reason}`);
    assert.equal(row.passed, undefined);
    assert.equal(read(out, `${row.id}/slot.json`).class, 'harness-skip');
  }
  const md = readFileSync(join(out, 'summary.md'), 'utf8');
  assert.match(md, /57 of 59 ran, 57 passed, 0 failed, 0 excluded, 2 skipped \(harness\), 0 not run/);
  assert.equal(md.split(`skipped (harness): ${reason}`).length - 1, 2);
});

test('resume clears the stopped Finder step, keeps receipts and persists skips on later resumes', async t => {
  const out = fixture(t), opt = config(out);
  // Stop/cause are the recorded E5 bank shape: native-haiku-finder-create-folder-G-r1, CLEANUP_ERROR.
  const finder = plan(opt).find(row => matches(row));
  assert.equal(await runBank(opt, deps(async (row, root, dir) => {
    if (row.id === finder.id) throw Error('CANCELLED');
    return good(row, root, dir);
  })), 2);
  legacyStop(out, 'CLEANUP_ERROR');
  const before = read(out), receipts = Object.fromEntries(Object.keys(before.completed)
    .map(id => [id, readFileSync(join(out, id, 'receipt.json'), 'utf8')]));
  assert.equal(before.stop.step, finder.id);
  // Legacy banks have no skips field.
  delete before.skips; atomic(join(out, 'bank.json'), before);
  let attempts = 0;
  assert.equal(await runBank({ ...opt, resume: true, cleared: finder.id, skips: [skip()] }, deps(async (row, root, dir) => {
    assert.equal(matches(row), false); attempts++;
    return good(row, root, dir);
  })), 1);
  const after = read(out);
  assert.equal(after.stop, undefined);
  assert.equal(after.history.filter(event => event.type === 'stop-cleared' && event.step === finder.id).length, 1);
  assert.equal(after.history.find(event => event.type === 'stop-cleared' && event.step === finder.id).by, 'operator');
  for (const [id, row] of Object.entries(before.completed)) assert.deepEqual(after.completed[id], row);
  for (const [id, text] of Object.entries(receipts)) assert.equal(readFileSync(join(out, id, 'receipt.json'), 'utf8'), text);
  assert.equal(attempts, 58 - Object.keys(before.completed).length);
  assert.equal(read(out, 'summary.json').stopped, null);
  assert.equal(await runBank({ ...opt, resume: true }, deps(() => assert.fail('completed or skipped slot reran'))), 1);
  assert.deepEqual(read(out).skips, after.skips);
  assert.equal(await runBank({ ...opt, resume: true, skips: [skip()] }, deps(good)), 1);
  assert.equal(read(out).history.filter(event => event.type === 'harness-skip').length, 1);
});

test('skipping another task leaves a recorded stop requiring its explicit clearance', async t => {
  const out = fixture(t), opt = config(out), first = plan(opt)[0];
  assert.equal(await runBank(opt, deps(async () => { throw Error('CANCELLED'); })), 2);
  legacyStop(out, 'FIXTURE_FAILURE');
  assert.equal(await runBank({ ...opt, resume: true, skips: [skip()] }, deps(() => assert.fail('uncleared stop ran'))), 2);
  assert.equal(read(out).stop.step, first.id);
  assert.deepEqual(read(out).skips, []);
  assert.equal(read(out).history.some(event => event.type === 'harness-skip'), false);
  assert.equal(read(out, 'summary.json').skipped, 0);
  assert.equal(await runBank({ ...opt, resume: true, cleared: first.id, skips: [skip()] }, deps(good)), 1);
  assert.equal(read(out, 'summary.json').skipped, 1);
});

test('skips preserve passing and failing results, including NO_GLIDE_RECEIPT', async t => {
  for (const cause of [null, 'NO_GLIDE_RECEIPT']) {
    const out = fixture(t), opt = config(out);
    assert.equal(await runBank(opt, deps(async (row, root, dir) => ({ ...await good(row, root, dir),
      ...(matches(row) && cause ? { passed: false, glideServed: false, cause } : {}) }))), cause ? 1 : 0);
    const before = read(out).completed;
    assert.equal(await runBank({ ...opt, resume: true, skips: [skip()] }, deps(() => assert.fail('saved slot reran'))), cause ? 1 : 0);
    assert.deepEqual(read(out).completed, before);
    const report = read(out, 'summary.json');
    assert.equal(report.ran, 59); assert.equal(report.skipped, 0);
    assert.equal(report.rows.find(row => matches(row)).cause, cause ?? undefined);
    assert.equal(report.failed, cause ? 1 : 0);
  }
});

test('task skip covers every scheduled round while keeping an earlier result', async t => {
  const out = fixture(t), opt = config(out), first = plan(opt)[0];
  assert.equal(await runBank(opt, deps(async (row, root, dir) => {
    if (row.id !== first.id) throw Error('CANCELLED');
    return good(row, root, dir);
  })), 2);
  legacyStop(out, 'FIXTURE_FAILURE');
  // Exercise additional rounds with the queue's existing saved top-up schedule format.
  const state = read(out); state.topup = ['native-haiku']; atomic(join(out, 'bank.json'), state);
  const name = `${first.kind}/${first.task}`;
  assert.equal(await runBank({ ...opt, resume: true, cleared: state.stop.step, skips: [skip(name)] }, deps(async (row, root, dir) => {
    assert.equal(matches(row, name), false);
    return good(row, root, dir);
  })), 1);
  const report = read(out, 'summary.json');
  assert.equal(report.skipped, 4);
  assert.deepEqual(report.rows.filter(row => row.skipped).map(row => row.round), [4, 4, 5, 5]);
  assert.deepEqual(read(out).completed[first.id], state.completed[first.id]);
});

test('persisted skip history and reasons cannot be silently changed', async t => {
  const out = fixture(t), opt = { ...config(out), skips: [skip()] };
  assert.equal(await runBank(opt, deps(good)), 0);
  assert.equal(await runBank({ ...opt, resume: true, skips: [skip(target, 'different')] }, deps(good)), 2);
  assert.equal(read(out).skips[0].reason, reason);
  const state = read(out); state.skips[0].reason = 'edited'; atomic(join(out, 'bank.json'), state);
  assert.equal(await runBank({ ...config(out), resume: true }, deps(() => assert.fail('invalid bank ran'))), 2);
  assert.match(read(out, 'summary.json').stopped, /SKIP_HISTORY_INVALID/);
});

test('programmatic queue rejects timed skips and invalid task/reason before bank creation', async t => {
  const out = join(fixture(t), 'absent');
  for (const [extra, error] of [
    [{ smoke: false, skips: [skip()] }, /smoke-only/],
    [{ skips: [skip('native-haiku/absent')] }, /smoke plan/],
    [{ skips: [skip(target, '')] }, /requires --reason/],
  ]) await assert.rejects(runBank({ ...config(out), untimed: false, ...extra }, deps(good)), error);
  assert.equal(existsSync(out), false);
});

test('all 59 harness-skipped slots exit nonzero without preparing or running a slot', async t => {
  const out = fixture(t), opt = config(out);
  opt.skips = plan(opt).map(row => skip(`${row.kind}/${row.task}`));
  assert.equal(await runBank(opt, { ...deps(() => assert.fail('skipped slot ran')),
    prepare: () => assert.fail('no runnable slot needs preparation') }), 1);
  const report = read(out, 'summary.json');
  assert.deepEqual([report.planned, report.ran, report.passed, report.failed, report.skipped], [59, 0, 0, 0, 59]);
  assert.equal(report.stopped, null);
});

for (const cause of ['CHATGPT_ENGINE_CHANGED', 'USER_STOPPED', 'NO_GLIDE_RECEIPT', 'CLEANUP_ERROR'])
test(`a skip cannot silently clear ${cause} or persist on a refused resume`, async t => {
  const out = fixture(t), opt = config(out), first = plan(opt)[0];
  assert.equal(await runBank(opt, deps(async () => { throw Error('CANCELLED'); })), 2);
  legacyStop(out, cause);
  const before = read(out);
  assert.equal(await runBank({ ...opt, resume: true, skips: [skip(`${first.kind}/${first.task}`)] },
    deps(() => assert.fail('uncleared stop ran'))), 2);
  assert.deepEqual(read(out).stop, before.stop);
  assert.deepEqual(read(out).skips, []);
  assert.equal(read(out).history.some(event => event.type === 'stop-cleared'), false);
});

test('a proven fixture skip with a harness change records its clearance method and changed files', async t => {
  const out = fixture(t), opt = config(out), first = plan(opt)[0];
  const dependencies = deps(good), identify = dependencies.identity;
  dependencies.identity = () => ({ ...identify(), sources: { 'bench/release-ab/v200/queue.mjs': 'before' } });
  assert.equal(await runBank(opt, { ...dependencies, execute: async () => { throw Error('CANCELLED'); } }), 2);
  legacyStop(out, 'FIXTURE_FAILURE');
  const updated = { ...dependencies, identity: () => ({ ...dependencies.identity(), harnessHash: 'new-harness',
    sources: { 'bench/release-ab/v200/queue.mjs': 'after' } }) };
  assert.equal(await runBank({ ...opt, resume: true, skips: [skip(`${first.kind}/${first.task}`)],
    harnessChanged: 'summary counts skipped (harness) separately; no result rows changed' }, updated), 1);
  const state = read(out);
  assert.equal(state.stop, undefined);
  assert.equal(state.history.find(event => event.type === 'stop-cleared').by, 'skip');
  assert.deepEqual(state.history.find(event => event.type === 'harness-change').changedFiles, ['bench/release-ab/v200/queue.mjs']);
  assert.equal(read(out, 'summary.json').skipped, 1);
});
