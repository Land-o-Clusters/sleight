import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import * as spool from '../bench/live-jobs/spool.mjs';
import { classify, slotFacts } from '../bench/release-ab/v200/slot.mjs';
import { execute } from '../bench/release-ab/v200/runner.mjs';
import { plan } from '../bench/release-ab/v200/plan.mjs';
import * as instrument from '../bench/release-ab/v200/instrument.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const temp = t => registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'glh1-continuity-'))));
const fixture = t => {
  const policy = spool.hostPolicy(temp(t)); spool.initializeHost(policy);
  mkdirSync(join(policy.trees, 'ledger', 'vc', 'night'), { recursive: true }); writeFileSync(policy.away, 'away');
  return { policy, folder: policy.spool, durable: value => value };
};
for (const stopped of [{ appDialog: { category: 'save' } }, { observerError: 'permission observation failed' }, { exitDisagreements: [{ pid: 123 }] }]) {
  test('a harness stop is indeterminate: ' + Object.keys(stopped)[0], () => {
    const facts = slotFacts({}, { result: { ...stopped, groupClean: true } }, { passed: false, groupClean: true }, true);
    assert.equal(classify(facts).class, 'indeterminate');
  });
}
test('Word already running skips one slot without quarantining the app', async t => {
  const out = temp(t), away = join(out, 'away'); writeFileSync(away, 'away');
  const row = plan({ smoke: true }).find(row => row.task === 'word-brief');
  const result = await execute(row, root, join(out, 'slot'), away, {
    fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), wordRunning: async () => true,
    launch: () => assert.fail('Word-running refusal must precede any child'),
  });
  assert.equal(result.class, 'harness-skip'); assert.notEqual(result.quarantine?.exited, false);
});
test('TextEdit left open by an earlier slot skips the slot before anything starts, and Finder is never asked about', async t => {
  const out = temp(t), away = join(out, 'away'); writeFileSync(away, 'away');
  const slot = async (task, dir, launch, asked = []) => ({ asked, result: await execute(plan({ smoke: true }).find(row => row.task === task), root, join(out, dir), away, {
    fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }),
    appsRunning: async bundles => { asked.push(...bundles); return bundles; }, launch }).catch(error => error) });
  const left = await slot('textedit-edit', 'slot', () => assert.fail('nothing may start'));
  assert.equal(left.result.class, 'harness-skip');
  assert.equal(left.result.reason, 'DIRTY_FIXTURE_APP: TextEdit is already running');
  assert.deepEqual(left.asked, ['com.apple.TextEdit']);
  let started = 0;
  const finder = await slot('finder-rename', 'finder', () => { started++; throw Error('started'); });
  assert.deepEqual(finder.asked, []); assert.equal(started, 1);
});
test('one half-written job is rejected with a reason and the next signed job still runs', async t => {
  const f = fixture(t); spool.submit(f.folder, { id: 'b-good', kind: 'e5' }, f);
  writeFileSync(join(f.folder, 'a-bad.job'), '{', { mode: 0o600 });
  let launches = 0;
  await spool.runSpool(f.folder, { ...f, once: true, pollMs: 5, launch(_file, _args, options) {
    launches++; return spawn(process.execPath, ['-e', ''], options);
  } });
  assert.equal(launches, 1);
  const reasons = readdirSync(join(f.folder, 'rejected')).filter(name => name.endsWith('.reason.json'));
  assert.equal(reasons.length, 1); assert.match(JSON.parse(readFileSync(join(f.folder, 'rejected', reasons[0]))).reason, /JSON/);
  assert.equal(JSON.parse(readFileSync(join(f.folder, 'b-good.done'))).code, 0);
});

test('cover classification uses the existing five-percent threshold and the real preload transform', () => {
  for (const fraction of [0, 0.001, 0.049]) {
    assert.equal(instrument.coverFacts({ covering: [{ owner: 'Terminal', layer: 0, fraction }] }).coverAtStart, false);
    assert.equal(instrument.coverFacts(null, { seen: [{ owner: 'SecurityAgent', fraction }] }).systemAlertCover, false);
  }
  assert.equal(instrument.coverFacts({ covering: [{ owner: 'Terminal', layer: 0, fraction: 0.05 }] }).coverAtStart, true);
  const transformed = instrument.transform('bench/fowl/real-gate.mjs', readFileSync(join(root, 'bench/fowl/real-gate.mjs'), 'utf8'), '/offline-config');
  assert.match(transformed, /__slot\?\.sampleCover\(cover\);[\s\S]*__slot\?\.start\('agent'\)/);
  assert.match(transformed, /__slot\?\.sampleCover\(cover, coverRun\)/);
});
test('Finder cleanup with no launched process preserves its grade without quarantining later Finder slots', async t => {
  const out = temp(t), away = join(out, 'away'); writeFileSync(away, 'away');
  const row = plan({ smoke: true }).find(row => row.task === 'finder-create-folder');
  const result = await execute(row, root, join(out, 'slot'), away, {
    fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
    receipt: () => ({ ...row, passed: false, groupClean: true, cleanupError: 'recorded Finder window cleanup unconfirmed' }),
    quarantineApps: async items => { assert.deepEqual(items, []); return { exited: true, processes: [] }; },
    launch: () => spawn(process.execPath, ['--input-type=module', '-e',
      `import {lifecycle} from ${JSON.stringify(new URL('../bench/release-ab/v200/slot.mjs', import.meta.url).href)};
       const s=lifecycle(${JSON.stringify(join(out, 'slot'))});s.start('agent');s.start('grade');s.graded({passed:false,groupClean:true});s.start('cleanup');s.end('cleanup');`], { stdio: 'ignore' }),
  });
  assert.equal(result.class, 'glide-fail'); assert.equal(result.quarantine.exited, true);
});
test('runner kernel lock refuses a contender and can be acquired again after release, without moving a lock', async t => {
  const f = fixture(t); spool.submit(f.folder, { id: 'lock', kind: 'e5' }, f);
  const release = await spool.lockRunner(f.folder);
  await assert.rejects(spool.lockRunner(f.folder), /RUNNER_ALREADY_ALIVE/);
  await release();
  const releaseAgain = await spool.lockRunner(f.folder); await releaseAgain();
  assert.equal(readdirSync(f.folder).some(name => name.includes('.dead-')), false);
});
test('one live job lock spans two spools and releases only after the child group exits', async t => {
  const f = fixture(t), other = join(f.policy.state, 'second-spool');
  spool.submit(f.folder, { id: 'one', kind: 'e5' }, f);
  spool.submit(other, { id: 'two', kind: 'e5' }, f);
  let concurrent = 0, peak = 0;
  const options = { ...f, once: true, pollMs: 5, launch(_file, _args, options) {
    concurrent++; peak = Math.max(peak, concurrent);
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},200)'], options);
    child.once('close', () => { concurrent--; }); return child;
  } };
  await Promise.all([spool.runSpool(f.folder, options), spool.runSpool(other, options)]);
  assert.equal(peak, 1);
  const remaining = existsSync(join(f.folder, 'one.done')) ? other : f.folder;
  await spool.runSpool(remaining, options);
  assert.equal(peak, 1); assert.equal(concurrent, 0);
  assert.ok(existsSync(join(f.folder, 'one.done')) && existsSync(join(other, 'two.done')));
});
test('a surviving signed machine-wide group remains reserved after its runner is gone', async t => {
  const { createHmac } = await import('node:crypto');
  const f = fixture(t); spool.submit(f.folder, { id: 'pending', kind: 'e5' }, f);
  const body = { id: 'survivor', pid: process.pid, pgid: process.pid };
  writeFileSync(join(f.policy.state, 'machine-live.json'), JSON.stringify({ body,
    signature: createHmac('sha256', readFileSync(f.policy.key, 'utf8')).update(JSON.stringify(body)).digest('hex') }), { mode: 0o600 });
  await spool.runSpool(f.folder, { ...f, once: true, launch: () => assert.fail('surviving group must retain machine exclusion') });
  assert.equal(existsSync(join(f.folder, 'pending.log')), false);
});
test('fix 3 dialog-classification mutant fails the indeterminate assertion', async () => {
  const before = 'facts.appDialog || facts.observerError || facts.exitDisagreements?.length';
  const broken = await moduleWithMutation('../bench/release-ab/v200/slot.mjs', before, 'false');
  const facts = slotFacts({}, { result: { appDialog: { category: 'save' } } }, { passed: false }, true);
  const assertion = module => assert.equal(module.classify(facts).class, 'indeterminate');
  assertion({ classify }); assert.throws(() => assertion(broken), assert.AssertionError);
});
test('fix 3 cover-threshold mutant fails the one-pixel-sliver assertion', async () => {
  const broken = await moduleWithMutation('../bench/release-ab/v200/cover.mjs', 'w.fraction >= COVER_MIN', 'w.fraction > 0');
  const assertion = cover => assert.equal(cover({ covering: [{ owner: 'Terminal', layer: 0, fraction: 0.001 }] }).coverAtStart, false);
  assertion(instrument.coverFacts); assert.throws(() => assertion(broken.coverFacts), assert.AssertionError);
});

async function moduleWithMutation(path, from, to) {
  const url = new URL(path, import.meta.url);
  const source = readFileSync(url, 'utf8');
  assert.equal(source.split(from).length, 2, from);
  const modified = source.replace(from, to)
    .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) => 'from ' + JSON.stringify(new URL(path, url).href))
    .replaceAll('import.meta.url', JSON.stringify(url.href));
  return import('data:text/javascript;base64,' + Buffer.from(modified).toString('base64'));
}

async function dispatchDeferral(t, module) {
  const f = fixture(t);
  spool.submit(f.folder, { id: 'pending', kind: 'e5' }, f);
  const reports = [];
  let launches = 0;
  const options = { ...f, once: true, pollMs: 5, report: value => reports.push(value), launch(_file, _args, config) {
    launches++; return spawn(process.execPath, ['-e', ''], config);
  } };
  unlinkSync(f.policy.away);
  await module.runSpool(f.folder, options);
  assert.equal(launches, 0);
  assert.equal(existsSync(join(f.folder, 'pending.job')), true, 'a missing away statement must leave the signed job queued');
  assert.equal(existsSync(join(f.folder, 'rejected')), false);
  writeFileSync(f.policy.away, 'away');
  await module.runSpool(f.folder, options);
  assert.equal(launches, 1);
  assert.equal(JSON.parse(readFileSync(join(f.folder, 'pending.done'))).code, 0);
  assert.deepEqual(reports, []);
}

test('an away refusal defers the signed job until the statement returns', async t => {
  await dispatchDeferral(t, spool);
  const broken = await moduleWithMutation('../bench/live-jobs/spool.mjs', "if (error.message === 'OWNER_AWAY_REQUIRED') continue;", '');
  await assert.rejects(dispatchDeferral(t, broken), /must leave the signed job queued/);
  t.diagnostic('mutant=reject-away originalOracle=FAIL');
});

async function corruptMachineRecord(t, module) {
  const f = fixture(t);
  spool.submit(f.folder, { id: 'pending', kind: 'e5' }, f);
  const file = join(f.policy.state, 'machine-live.json');
  writeFileSync(file, '{', { mode: 0o600 });
  const reports = [];
  await module.runSpool(f.folder, { ...f, once: true, report: value => reports.push(value),
    launch: () => assert.fail('an unverified live record must keep machine-wide exclusion') });
  assert.deepEqual(reports, ['INVALID_MACHINE_LIVE_RECORD']);
  assert.equal(readFileSync(file, 'utf8'), '{');
  assert.equal(existsSync(join(f.folder, 'pending.job')), true);
  assert.equal(existsSync(join(f.folder, 'pending.log')), false);
  assert.equal(spool.runnerStatus(f.folder).reopen, false);
  unlinkSync(file);
  await module.runSpool(f.folder, { ...f, once: true, launch(_file, _args, options) {
    return spawn(process.execPath, ['-e', ''], options);
  } });
  assert.equal(JSON.parse(readFileSync(join(f.folder, 'pending.done'))).code, 0);
}

test('corrupt machine-live state is reported while the live job stays queued', async t => {
  await corruptMachineRecord(t, spool);
  const broken = await moduleWithMutation('../bench/live-jobs/spool.mjs', "if (error.message !== 'INVALID_MACHINE_LIVE_RECORD') throw error;", 'throw error;');
  await assert.rejects(corruptMachineRecord(t, broken), /INVALID_MACHINE_LIVE_RECORD/);
  t.diagnostic('mutant=abort-on-corrupt-record originalOracle=FAIL');
});
