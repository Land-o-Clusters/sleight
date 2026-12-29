import { pathToFileURL } from 'node:url';
import { homedir, tmpdir } from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha, pins } from '../smoke/policy.mjs';
import { judgeRerun, loadRerun, prepareRerun, scoreFinishedBank, scoreRerun, scoringCodeHash, engineRecord } from './rerun.mjs';

import { trackTemp } from '../../../scripts/temp-leftovers.mjs';
import { addExclusion, inheritExclusions } from './exclusions.mjs';
const base = dirname(fileURLToPath(import.meta.url));
const rule = JSON.parse(readFileSync(join(base, 'scoring-policy.json')));
const write = (p, data) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data)); };
const engine = { version: 'fixture-engine', build: '42' };
function stampBank(out, steps, builds, start) {
  const records = [];
  for (const [i, step] of steps.entries()) {
    const path = join(out, step.id + '.receipt.json'), r = JSON.parse(readFileSync(path));
    Object.assign(r, { startedAt: new Date(start + i * 200 + 1).toISOString(), endedAt: new Date(start + i * 200 + 101).toISOString(), attempt: 1, engine, engineEnd: engine });
    write(path, r); records.push(...['start', 'end'].map(phase => engineRecord(r, phase, builds)));
  }
  write(join(out, 'engine-starts.jsonl'), records.map(JSON.stringify).join('\n') + '\n');
}
function changeEngine(out, next) {
  const steps = JSON.parse(readFileSync(join(out, 'schedule.json'))), pin = JSON.parse(readFileSync(join(out, 'queue-identity.json')));
  stampBank(out, steps, pin.builds, Date.parse(pin.startedAt));
  for (const step of steps) {
    const path = join(out, step.id + '.receipt.json'), r = JSON.parse(readFileSync(path));
    r.engine = next; r.engineEnd = next; write(path, r);
  }
  const log = join(out, 'engine-starts.jsonl');
  write(log, readFileSync(log, 'utf8').trim().split('\n').map(line => ({ ...JSON.parse(line), ...next })).map(JSON.stringify).join('\n') + '\n');
}
const git = (root, ...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function fixture(change = () => {}) {
  const W = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-ab4-'))), root = join(W, 'harness'), out = join(W, 'race-1017/first');
  write(join(root, 'bench/fowl/race-score.mjs'), `import {readFileSync} from 'node:fs'; import {join} from 'node:path';
export function loadRound(p) { const raw=JSON.parse(readFileSync(join(p,'results.json'))); return raw.some(r=>r.run?.harnessFailure) ? {excluded:'harnessFailure'} : {rows:raw.map(r=>({task:r.task.name,passed:r.passed,seconds:r.seconds ?? r.run?.wallMs / 1000}))}; }`);
  git(root, 'init', '-q'); git(root, 'config', 'user.name', 'Offline Fixture'); git(root, 'config', 'user.email', 'fixture@example.invalid');
  git(root, 'add', '--', 'bench/fowl/race-score.mjs'); git(root, 'commit', '-qm', 'Fixture harness', '--', 'bench/fowl/race-score.mjs');
  git(root, 'checkout', '--detach');
  const builds = { A: 'a'.repeat(40), B: git(root, 'rev-parse', 'HEAD') };
  const steps = Object.keys(rule.limits).flatMap(kind => Array.from({ length: kind === 'chrome-opus' ? 1 : 3 }, (_, i) =>
    ['A', 'B'].map(side => ({ id: `${kind}-${side}-${i}`, side, kind, tasks: 'one,two,three' })))).flat();
  const rows = [];
  for (const step of steps) {
    const samples = step.tasks.split(',').map(task => ({ kind: step.kind, side: step.side, task, seconds: 100, passed: true }));
    samples.forEach(change); rows.push(...samples);
    const native = ['native-haiku', 'cc-haiku'].includes(step.kind), result = join(out, step.id + (native ? '.json' : ''));
    if (native) write(result, { auth: 'login', results: samples.map(r => ({ ...r, arm: 'sleight', run: 1, groupClean: true })) });
    else {
      write(join(result, 'results.json'), samples.map(r => ({ ...r, task: { name: r.task }, run: { groupClean: true } })));
      write(join(result, 'report.md'), 'fixture'); write(join(result, 'cleanup.json'), { browserClosed: true, profileDeleted: true });
    }
    write(join(out, step.id + '.receipt.json'), { ...step, result, rc: 0, runnerRc: 0, build: builds[step.side] });
    write(join(out, step.id + '.rc'), '0\n');
  }
  const pin = { startedAt: new Date(Date.now() - 3600000).toISOString(), builds, ...pins(join(base, 'queue.sh'), steps), scoringPolicyHash: sha(JSON.stringify(rule)), scoringCodeHash: scoringCodeHash(base) };
  write(join(out, 'queue-identity.json'), pin); write(join(out, 'schedule.json'), steps); write(join(out, 'scoring-policy.json'), rule);
  stampBank(out, steps, builds, Date.parse(pin.startedAt));
  return { W, root, out, rows, steps, pin };
}
function rerunFixture(f, name, groups, { fail = false, tasks = {}, build = f.pin.builds.B } = {}) {
  const local = join(f.W, 'ledger/p160/v150');
  cpSync(join(base, '..'), dirname(local), { recursive: true });
  mkdirSync(join(dirname(local), 'reruns'), { recursive: true });
  const selected = [...new Set([...groups, ...Object.keys(tasks)])];
  prepareRerun(name, 'first', { tasks, groups, counts: Object.fromEntries(selected.map(kind => [kind, kind === 'chrome-opus' ? 1 : 3])) }, { base: local, W: f.W });
  const plan = loadRerun(name, { base: local, W: f.W });
  const latest = readdirSync(join(f.W, 'race-1017')).flatMap(bank => readdirSync(join(f.W, 'race-1017', bank)).filter(file => file.endsWith('.receipt.json')).map(file => Date.parse(JSON.parse(readFileSync(join(f.W, 'race-1017', bank, file))).endedAt)));
  const pin = { ...f.pin, builds: { ...f.pin.builds, B: build }, startedAt: new Date(Math.max(...latest) + 1000).toISOString(), ...pins(plan.queue, plan.steps), ...plan.pins };
  for (const step of plan.steps) {
    const original = f.steps.find(s => s.kind === step.kind && s.side === step.side);
    const native = ['native-haiku', 'cc-haiku'].includes(step.kind);
    const source = join(f.out, original.id + (native ? '.json' : '')), result = join(plan.out, step.id + (native ? '.json' : ''));
    mkdirSync(dirname(result), { recursive: true }); cpSync(source, result, { recursive: true });
    const path = native ? result : join(result, 'results.json'), raw = JSON.parse(readFileSync(path));
    const samples = native ? raw.results : raw;
    const chosen = samples.filter(r => step.tasks.split(',').includes(native ? r.task : r.task.name));
    for (const r of chosen) { r.passed = true; r.seconds = fail && step.side === 'B' ? 150 : 100; if (r.run?.harnessFailure) delete r.run.harnessFailure; }
    write(path, native ? { ...raw, results: chosen } : chosen);
    write(join(plan.out, step.id + '.receipt.json'), { ...step, result, rc: 0, runnerRc: 0, build: pin.builds[step.side] });
    write(join(plan.out, step.id + '.rc'), '0\n');
  }
  write(join(plan.out, 'queue-identity.json'), pin); write(join(plan.out, 'schedule.json'), plan.steps);
  write(join(plan.out, 'rerun.json'), plan.config); write(join(plan.out, 'scoring-policy.json'), rule);
  stampBank(plan.out, plan.steps, pin.builds, Date.parse(pin.startedAt));
  return { local, plan };
}
const statusCLI = (f, local = base) => spawnSync(process.execPath, [join(local, 'score.mjs'), '--release-status', f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
test('load and tracing receipt fields never affect the frozen score', async () => {
  const f = fixture();
  const before = await scoreFinishedBank(f.out, f.root, { base });
  for (const step of f.steps) {
    const file = join(f.out, step.id + '.receipt.json'), receipt = JSON.parse(readFileSync(file));
    receipt.observations = { trace: true, loadAverage: [999, 999, 999], memory: 'critical', thermal: 'throttled', holds: true, processes: 999 };
    write(file, receipt);
  }
  const after = await scoreFinishedBank(f.out, f.root, { base });
  delete before.at; delete after.at; // The scorer timestamps each evaluation.
  assert.deepEqual(after, before);
});
function partialFirst(f, count) {
  for (const step of f.steps.slice(count)) {
    rmSync(join(f.out, step.id + '.receipt.json'));
    rmSync(join(f.out, step.id + '.rc'));
  }
  stampBank(f.out, f.steps.slice(0, count), f.pin.builds, Date.parse(f.pin.startedAt));
}
test('partial first bank: a completed group rerun scores through the queue scorer and offline CLI', async () => {
  const f = fixture();
  partialFirst(f, 6); // All Chrome steps exist, later groups have no receipts.
  const { local, plan } = rerunFixture(f, 'partial-first', ['chrome-haiku']);
  const result = await scoreRerun(plan, f.root);
  assert.equal(result.exitCode, 0); assert.deepEqual(result.engines, [engine]);
  const cli = spawnSync(process.execPath, [join(local, 'score.mjs'), plan.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr); assert.match(cli.stdout, /RELEASE PASS/);
});
test('partial first bank: different rerun engine versions and builds remain unscorable', async () => {
  for (const next of [{ version: 'new-engine', build: '42' }, { version: 'fixture-engine', build: '43' }]) {
    const f = fixture(); partialFirst(f, 6);
    const { local, plan } = rerunFixture(f, 'partial-mismatch', ['chrome-haiku']);
    changeEngine(plan.out, next);
    const result = await scoreFinishedBank(plan.out, f.root, { base: local });
    assert.equal(result.exitCode, 2);
    assert.match(result.errors.join('; '), /differs from first-bank engine fixture-engine build 42/);
  }
});
test('partial first bank: existing receipts retain engine boundary validation', async () => {
  for (const mode of ['short', 'mismatch', 'duplicate', 'receipt']) {
    const f = fixture(); partialFirst(f, 6);
    const { local, plan } = rerunFixture(f, 'partial-history', ['chrome-haiku']);
    const path = join(f.out, 'engine-starts.jsonl'), records = readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse);
    if (mode === 'short') records.pop();
    if (mode === 'mismatch') records[0].version = 'hidden-change';
    if (mode === 'duplicate') records.push(records[0]);
    if (mode === 'receipt') {
      const path = join(f.out, f.steps[0].id + '.receipt.json'), r = JSON.parse(readFileSync(path));
      r.engineEnd = { version: 'hidden-end', build: '43' }; write(path, r);
    }
    write(path, records.map(JSON.stringify).join('\n') + '\n');
    await assert.rejects(scoreFinishedBank(plan.out, f.root, { base: local }), /engine history does not match/);
  }
});
test('partial first bank: engine starts without a final receipt still count toward identity', async () => {
  const f = fixture(); partialFirst(f, 6);
  const { local, plan } = rerunFixture(f, 'partial-start', ['chrome-haiku']);
  const path = join(f.out, 'engine-starts.jsonl'), records = readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse);
  records.push({ ...records[0], step: f.steps[6].id, version: 'new-engine', attempt: 2 });
  write(path, records.map(JSON.stringify).join('\n') + '\n');
  const result = await scoreFinishedBank(plan.out, f.root, { base: local });
  assert.equal(result.exitCode, 2); assert.match(result.errors.join('; '), /new-engine build 42/);
});
test('release status: partial first bank stays blocked even beside a passing group rerun', () => {
  const f = fixture(); partialFirst(f, 6);
  const { local } = rerunFixture(f, 'partial-release', ['chrome-haiku']);
  const cli = statusCLI(f, local);
  assert.equal(cli.status, 2, cli.stdout + cli.stderr);
  assert.ok((cli.stdout + cli.stderr).includes(`first bank incomplete (6 of ${f.steps.length})`));
  assert.doesNotMatch(cli.stdout + cli.stderr, /RELEASE OK/);
});
test('release status: missing receipts and a failed last receipt report completed step counts', () => {
  for (const count of [0, 6, 'failed-last']) {
    const f = fixture(); partialFirst(f, count === 'failed-last' ? f.steps.length : count);
    if (count === 'failed-last') {
      const step = f.steps.at(-1), path = join(f.out, step.id + '.receipt.json');
      write(path, { ...JSON.parse(readFileSync(path)), rc: 1 });
      write(join(f.out, step.id + '.rc'), '1\n');
    }
    const cli = statusCLI(f), completed = count === 'failed-last' ? f.steps.length - 1 : count;
    assert.equal(cli.status, 2, cli.stdout + cli.stderr);
    assert.ok((cli.stdout + cli.stderr).includes(`first bank incomplete (${completed} of ${f.steps.length})`));
    assert.doesNotMatch(cli.stdout + cli.stderr, /RELEASE OK/);
  }
});
test('final policy covers eight groups at the owner limits', () => {
  assert.deepEqual(Object.values(rule.limits), [0.08, 0.20, 0.20, 0.20, 0.08, 0.20, 0.08, 0.20]);
  assert.equal(rule.statistic, 'passing-median'); assert.equal(rule.passDrop, 2);
  assert.deepEqual(rule.aggregate, { mode: 'any', minimumGroups: 1 });
});
test('finished synthetic bank: all eight groups pass, release CLI exits 0', async () => {
  const f = fixture(), result = await scoreFinishedBank(f.out, f.root);
  assert.equal(result.exitCode, 0); assert.equal(result.verdicts.length, 8);
  const cli = spawnSync(process.execPath, [join(base, 'score.mjs'), f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(cli.status, 0, cli.stderr); assert.equal((cli.stdout.match(/passes lost 0/g) || []).length, 8);
  assert.match(cli.stdout, /passing lower-median total/); assert.match(cli.stdout, /RELEASE PASS/);
});
test('finished synthetic bank: Chrome 9% slower fails and names only Chrome', async () => {
  const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B') r.seconds = 109; });
  const result = await scoreFinishedBank(f.out, f.root); assert.equal(result.exitCode, 3);
  assert.deepEqual(result.verdicts.filter(v => v.regressed).map(v => v.kind), ['chrome-haiku']);
  const cli = spawnSync(process.execPath, [join(base, 'score.mjs'), f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(cli.status, 3); assert.match(cli.stdout, /RELEASE FAIL: chrome-haiku/);
});
test('finished synthetic bank: native 19% slower passes', async () => {
  const f = fixture(r => { if (r.kind === 'native-haiku' && r.side === 'B') r.seconds = 119; });
  assert.equal((await scoreFinishedBank(f.out, f.root)).exitCode, 0);
});
test('finished synthetic bank: two lost passes fail', async () => {
  let lost = 0;
  const f = fixture(r => { if (r.kind === 'native-haiku' && r.side === 'B' && lost++ < 2) r.passed = false; });
  const result = await scoreFinishedBank(f.out, f.root); assert.equal(result.exitCode, 3);
  assert.equal(result.verdicts.find(v => v.kind === 'native-haiku').passesLost, 2);
});
test('passing lower medians match checkpoint: failures excluded and only comparable tasks summed', () => {
  const f = fixture();
  for (const row of f.rows) if (row.kind === 'chrome-haiku') {
    if (row.task !== 'one') row.passed = false;
    else row.seconds = row.side === 'A' ? 100 : 108;
  }
  const b = f.rows.filter(r => r.kind === 'chrome-haiku' && r.task === 'one' && r.side === 'B');
  b[0].passed = false; b[0].seconds = 100000; b[2].seconds = 10000;
  const result = judgeRerun(f.rows, f.steps, rule), v = result.verdicts.find(v => v.kind === 'chrome-haiku');
  assert.equal(v.aTotal, 100); assert.equal(v.bTotal, 108); assert.equal(v.comparable, 1);
  assert.equal(result.exitCode, 0); assert.equal(v.passesLost, 1);
});
test('every group limit is inclusive, including Chrome Opus', () => {
  const f = fixture();
  for (const row of f.rows) if (row.side === 'B') row.seconds = 100 * (1 + rule.limits[row.kind]);
  assert.equal(judgeRerun(f.rows, f.steps, rule).exitCode, 0);
  f.rows.filter(r => r.kind === 'chrome-opus' && r.side === 'B').forEach(r => r.seconds = 121);
  assert.equal(judgeRerun(f.rows, f.steps, rule).exitCode, 3);
});
test('rerun copies first policy hash, changed policy refuses even with a recalculated local hash', () => {
  const f = fixture(), local = join(f.W, 'ledger/p160/v150'); mkdirSync(join(local, '../reruns'), { recursive: true });
  write(join(local, 'rerun.mjs'), readFileSync(join(base, 'rerun.mjs'), 'utf8'));
  for (const file of ['score.mjs', 'exclusions.mjs', 'checkpoint.mjs', 'queue.sh']) write(join(local, file), readFileSync(join(base, file), 'utf8'));
  write(join(local, '../smoke/verdict.mjs'), readFileSync(join(base, '../smoke/verdict.mjs'), 'utf8'));
  const folder = prepareRerun('chrome-fix', 'first', { tasks: {}, groups: ['chrome-haiku'], counts: { 'chrome-haiku': 3 } }, { base: local, W: f.W });
  const options = { base: local, W: f.W }, plan = loadRerun('chrome-fix', options);
  assert.equal(plan.pins.scoringPolicyHash, f.pin.scoringPolicyHash); assert.deepEqual(plan.config.rule, rule);
  assert.equal(judgeRerun(f.rows.filter(r => r.kind === 'chrome-haiku'), plan.steps, plan.config.rule).exitCode, 0);
  const changed = JSON.parse(readFileSync(join(folder, 'rerun.json'))); changed.rule.limits['chrome-haiku'] = 0.50;
  changed.first.policyHash = sha(JSON.stringify(changed.rule)); write(join(folder, 'rerun.json'), changed);
  assert.throws(() => loadRerun('chrome-fix', options), /First A\/B policy/);
});
test('selection template binds a real first bank without an example refusal', () => {
  const f = fixture(), local = join(f.W, 'ledger/p160/v150'); mkdirSync(local, { recursive: true });
  write(join(local, 'scoring-policy.json'), rule); write(join(local, 'rerun.mjs'), 'fixture');
  for (const file of ['score.mjs', 'exclusions.mjs', 'checkpoint.mjs', 'queue.sh']) write(join(local, file), 'fixture');
  write(join(local, '../smoke/verdict.mjs'), 'fixture');
  write(join(local, '../reruns/selected/rerun.json'), { version: 1, selectionOnly: true, first: { bank: 'first' }, tasks: {}, groups: ['chrome-haiku'], counts: { 'chrome-haiku': 3 } });
  const plan = loadRerun('selected', { base: local, W: f.W });
  assert.equal(plan.steps.length, 6); assert.equal(plan.pins.scoringPolicyHash, f.pin.scoringPolicyHash);
  write(join(f.out, 'scoring-policy.json'), { ...rule, passDrop: 3 });
  assert.throws(() => loadRerun('selected', { base: local, W: f.W }), /First A\/B policy/);
});
test('finished-bank scorer refuses edited policy and unfinished evidence', async () => {
  const f = fixture(); write(join(f.out, 'scoring-policy.json'), { ...rule, passDrop: 3 });
  await assert.rejects(scoreFinishedBank(f.out, f.root), /pins changed/);
  write(join(f.out, 'scoring-policy.json'), rule); write(join(f.out, f.steps[0].id + '.rc'), '1\n');
  await assert.rejects(scoreFinishedBank(f.out, f.root), /invalid receipt/);
});

test('two-pass loss fails even with no comparable task; equal all-fail groups cannot pass', () => {
  const steps = ['A', 'B'].map(side => ({id:side,side,kind:'chrome-haiku',tasks:'one'}));
  const doubled = [...steps.map(s=>({...s,id:s.id+'1'})), ...steps.map(s=>({...s,id:s.id+'2'}))];
  const rows = doubled.map(s=>({kind:s.kind,side:s.side,task:'one',seconds:100,passed:s.side==='A'}));
  assert.equal(judgeRerun(rows,doubled,rule).exitCode,3);
  rows.forEach(r=>r.passed=false); assert.equal(judgeRerun(rows,doubled,rule).exitCode,2);
});

test('mixed engine versions or builds block scoring and print every identity', async () => {
  for (const engine of [{ version: 'new-engine', build: '42' }, { version: 'fixture-engine', build: '43' }]) {
    const f = fixture();
    const log = join(f.out, 'engine-starts.jsonl'), records = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    records.push({ ...records[0], ...engine, startedAt: new Date(Date.parse(f.pin.startedAt) + 1).toISOString(), attempt: 2 });
    write(log, records.map(JSON.stringify).join('\n') + '\n');
    const result = await scoreFinishedBank(f.out, f.root);
    assert.equal(result.exitCode, 2); assert.equal(result.pass, false);
    const cli = spawnSync(process.execPath, [join(base, 'score.mjs'), f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.equal(cli.status, 2); assert.match(cli.stdout + cli.stderr, /fixture-engine.*42/);
    assert.ok((cli.stdout + cli.stderr).includes(`${engine.version} build ${engine.build}`));
    assert.match(cli.stdout + cli.stderr, /owner decision/i);
  }
});
test('complete engine records remain scorable; missing or malformed engine log blocks', async () => {
  const f = fixture(), line = readFileSync(join(f.out, 'engine-starts.jsonl'), 'utf8');
  write(join(f.out, 'engine-starts.jsonl'), line);
  assert.equal((await scoreFinishedBank(f.out, f.root)).exitCode, 0);
  for (const text of ['', '{broken', '{}']) {
    write(join(f.out, 'engine-starts.jsonl'), text);
    const cli = spawnSync(process.execPath, [join(base, 'score.mjs'), f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.equal(cli.status, 2);
  }
});
test('aborted archives count attempts per kind and side, flag B > A without changing exit', async () => {
  const f = fixture();
  for (const [kind, side, n] of [['chrome-haiku', 'A', 1], ['chrome-haiku', 'B', 2], ['native-haiku', 'A', 3]]) {
    const step = f.steps.find(s => s.kind === kind && s.side === side);
    for (let i = 0; i < n; i++) {
      const archive = join(f.out, 'aborted', `${step.id}-${1000 + i}`);
      write(join(archive, step.id + '.log'), 'interrupted'); write(join(archive, step.id + '.rc'), '130');
    }
  }
  assert.equal((await scoreFinishedBank(f.out, f.root)).exitCode, 0);
  const cli = spawnSync(process.execPath, [join(base, 'score.mjs'), f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(cli.status, 0); assert.match(cli.stdout, /chrome-haiku: aborted attempts: A 1, B 2.*B > A/);
  assert.match(cli.stdout, /native-haiku: aborted attempts: A 3, B 0/);
  assert.match(cli.stdout, /chrome-opus: aborted attempts: A 0, B 0/);
});
test('native loses two passes beside a failed Chrome row without wallMs: exit 3 names native', async () => {
  let lost = 0, chrome = 0;
  const f = fixture(r => {
    if (r.kind === 'native-haiku' && r.side === 'B' && lost++ < 2) r.passed = false;
    if (r.kind === 'chrome-haiku' && r.side === 'B' && chrome++ === 0) { r.passed = false; delete r.seconds; }
  });
  const cli = spawnSync(process.execPath, [join(base, 'score.mjs'), f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(cli.status, 3, cli.stdout + cli.stderr); assert.match(cli.stdout, /RELEASE FAIL: native-haiku/);
  f.rows[0].seconds = NaN;
  assert.equal(judgeRerun(f.rows, f.steps, rule).exitCode, 2);
  f.rows[0].passed = 'false';
  assert.equal(judgeRerun(f.rows, f.steps, rule).exitCode, 2);
});
test('BLOCKED final line retains a real miss alongside an invalid passing sample', () => {
  const f = fixture(r => { if (r.kind === 'native-haiku' && r.side === 'B') r.seconds = 130; });
  const step = f.steps.find(s => s.kind === 'chrome-haiku');
  const path = join(f.out, step.id, 'results.json'), rows = JSON.parse(readFileSync(path));
  delete rows[0].seconds; write(path, rows);
  const cli = spawnSync(process.execPath, [join(base, 'score.mjs'), f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(cli.status, 2); assert.match(cli.stdout, /RELEASE BLOCKED: native-haiku/);
});
test('score CLI bytes are hash-pinned for first banks', async () => {
  const f = fixture(), local = join(f.W, 'ledger/p160/v150');
  cpSync(join(base, '..'), dirname(local), { recursive: true });
  mkdirSync(join(dirname(local), 'reruns'), { recursive: true });
  write(join(local, 'score.mjs'), readFileSync(join(local, 'score.mjs'), 'utf8') + '\n// changed exit mapping\n');
  await assert.rejects(scoreFinishedBank(f.out, f.root, { base: local }), /pins changed/);
});
test('rerun scorer edits keep existing first banks and reruns blocked by their original pins', async () => {
  const f = fixture(), { local, plan } = rerunFixture(f, 'old-pins', ['chrome-haiku']);
  write(join(local, 'rerun.mjs'), readFileSync(join(local, 'rerun.mjs'), 'utf8') + '\n// scorer changed\n');
  await assert.rejects(scoreFinishedBank(f.out, f.root, { base: local }), /First A\/B policy, schedule or scorer pins changed/);
  await assert.rejects(scoreFinishedBank(plan.out, f.root, { base: local }), /Rerun pins changed/);
});
test('release status: no first-bank misses is OK; a miss without a rerun stays blocked', () => {
  const clean = fixture(), ok = statusCLI(clean);
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /first-bank misses: none/); assert.match(ok.stdout, /RELEASE OK/);
  const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B') r.seconds = 109; });
  const missing = statusCLI(f);
  assert.equal(missing.status, 3); assert.match(missing.stdout, /chrome-haiku: rerun bank none/);
  assert.match(missing.stdout, /RELEASE BLOCKED: chrome-haiku/); assert.doesNotMatch(missing.stdout, /RELEASE OK/);
});
test('release status lists each miss and requires a passing rerun for all of them', () => {
  const f = fixture(r => { if (['chrome-haiku', 'native-haiku'].includes(r.kind) && r.side === 'B') r.seconds = 130; });
  const { local } = rerunFixture(f, 'chrome-bad', ['chrome-haiku'], { fail: true });
  let cli = statusCLI(f, local);
  assert.equal(cli.status, 3, cli.stderr); assert.match(cli.stdout, /chrome-bad FAIL/);
  rerunFixture(f, 'chrome-good', ['chrome-haiku']);
  cli = statusCLI(f, local); assert.equal(cli.status, 3, cli.stderr); assert.match(cli.stdout, /chrome-good PASS/);
  assert.match(cli.stdout, /RELEASE BLOCKED: native-haiku/);
  rerunFixture(f, 'native-good', ['native-haiku']);
  cli = statusCLI(f, local); assert.equal(cli.status, 0, cli.stderr); assert.match(cli.stdout, /native-good PASS/); assert.match(cli.stdout, /RELEASE OK/);
  const plan = loadRerun('native-good', { base: local, W: f.W });
  write(join(plan.out, plan.steps[0].id + '.rc'), '1\n');
  cli = statusCLI(f, local); assert.equal(cli.status, 2, cli.stdout + cli.stderr); assert.match(cli.stdout, /native-good BLOCKED/);
  assert.doesNotMatch(cli.stdout, /RELEASE OK/);
});
test('release status rejects a passing rerun from a different first-bank identity', () => {
  const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B') r.seconds = 109; });
  const { local, plan } = rerunFixture(f, 'foreign', ['chrome-haiku']);
  const config = { ...plan.config, first: { ...plan.config.first, identityHash: '0'.repeat(64) } };
  write(join(plan.out, 'rerun.json'), config);
  const cli = statusCLI(f, local);
  assert.equal(cli.status, 2, cli.stdout + cli.stderr); assert.match(cli.stdout, /different first-bank identity/); assert.doesNotMatch(cli.stdout, /RELEASE OK/);
});
test('excluded round cannot be waived; release status needs a passing whole-group rerun', async () => {
  const f = fixture(), step = f.steps.find(s => s.kind === 'chrome-haiku');
  const path = join(f.out, step.id, 'results.json'), rows = JSON.parse(readFileSync(path));
  rows[0].run.harnessFailure = true; write(path, rows);
  await assert.rejects(scoreFinishedBank(f.out, f.root), /harnessFailure/);
  const { local } = rerunFixture(f, 'partial', [], { tasks: { 'chrome-haiku': ['one'] } });
  let cli = statusCLI(f, local);
  assert.equal(cli.status, 2, cli.stdout + cli.stderr); assert.match(cli.stdout, /whole group required/); assert.doesNotMatch(cli.stdout, /RELEASE OK/);
  rerunFixture(f, 'whole', ['chrome-haiku']); cli = statusCLI(f, local);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr); assert.match(cli.stdout, /whole PASS/); assert.match(cli.stdout, /RELEASE OK/);
});
test('release status accepts the slow-task subset but cannot substitute an unrelated passing task', () => {
  const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B' && r.task === 'one') r.seconds = 130; });
  const { local } = rerunFixture(f, 'unrelated', [], { tasks: { 'chrome-haiku': ['two'] } });
  let cli = statusCLI(f, local);
  assert.equal(cli.status, 3, cli.stdout + cli.stderr); assert.match(cli.stdout, /slow or lost-pass tasks missing/);
  rerunFixture(f, 'slow-task', [], { tasks: { 'chrome-haiku': ['one'] } });
  cli = statusCLI(f, local); assert.equal(cli.status, 0, cli.stdout + cli.stderr); assert.match(cli.stdout, /slow-task PASS/);
});
test('reruns check engine history, aborted attempts and score CLI pins too', async () => {
  const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B') r.seconds = 109; });
  const { local, plan } = rerunFixture(f, 'diagnostics', ['chrome-haiku']);
  write(join(plan.out, 'aborted', plan.steps[1].id + '-1000', 'attempt.log'), 'interrupted');
  const result = await scoreFinishedBank(plan.out, f.root, { base: local });
  assert.equal(result.exitCode, 0); assert.deepEqual(result.aborted['chrome-haiku'], { A: 0, B: 1 });
  const log = join(plan.out, 'engine-starts.jsonl');
  const record = JSON.parse(readFileSync(log, 'utf8').split('\n')[0]);
  write(log, readFileSync(log, 'utf8') + JSON.stringify({ ...record, version: 'new-engine', build: '43', attempt: 2 }) + '\n');
  assert.equal((await scoreFinishedBank(plan.out, f.root, { base: local })).exitCode, 2);
  const cli = statusCLI(f, local); assert.equal(cli.status, 2);
  assert.match(cli.stdout, /fixture-engine build 42/); assert.match(cli.stdout, /new-engine build 43/);
  write(join(local, 'score.mjs'), readFileSync(join(local, 'score.mjs'), 'utf8') + '\n// drift\n');
  await assert.rejects(scoreFinishedBank(plan.out, f.root, { base: local }), /Rerun pins changed/);
});

test('a rerun on another engine version or build is unscorable and names both', async () => {
  for (const engine of [{ version: 'new-engine', build: '42' }, { version: 'fixture-engine', build: '43' }]) {
    const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B') r.seconds = 109; });
    const { local, plan } = rerunFixture(f, 'engine-change', ['chrome-haiku']);
    changeEngine(plan.out, engine);
    const result = await scoreFinishedBank(plan.out, f.root, { base: local });
    assert.equal(result.exitCode, 2); assert.equal(result.pass, false);
    const cli = spawnSync(process.execPath, [join(local, 'score.mjs'), plan.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.equal(cli.status, 2); assert.match(cli.stderr, /first-bank engine fixture-engine build 42/);
    assert.ok(cli.stderr.includes(`Rerun engine ${engine.version} build ${engine.build}`));
    assert.equal(statusCLI(f, local).status, 2);
  }
});
test('newest rerun per group decides by final receipt end and prints its B commit', () => {
  const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B') r.seconds = 109; });
  const { local } = rerunFixture(f, 'z-first-pass', ['chrome-haiku']);
  assert.equal(statusCLI(f, local).status, 0);
  const changed = join(f.W, 'b160');
  git(f.root, 'worktree', 'add', '--detach', changed, f.pin.builds.B);
  write(join(changed, 'candidate.txt'), 'new B');
  git(changed, 'add', '--', 'candidate.txt'); git(changed, 'commit', '-qm', 'New B', '--', 'candidate.txt');
  const build = git(changed, 'rev-parse', 'HEAD');
  const { plan } = rerunFixture(f, 'a-newest-fail', ['chrome-haiku'], { fail: true, build });
  let cli = statusCLI(f, local);
  assert.equal(cli.status, 3, cli.stdout + cli.stderr);
  assert.ok(cli.stdout.includes(`z-first-pass PASS B ${f.pin.builds.B}`));
  assert.ok(cli.stdout.includes(`a-newest-fail FAIL B ${build} (newest)`));
  assert.match(cli.stdout, /RELEASE BLOCKED: chrome-haiku/);
  write(join(plan.out, plan.steps[0].id + '.rc'), '1\n');
  cli = statusCLI(f, local); assert.equal(cli.status, 2); assert.match(cli.stdout, /a-newest-fail BLOCKED/);
  write(join(plan.out, plan.steps[0].id + '.rc'), '0\n');
  rerunFixture(f, 'm-latest-pass', ['chrome-haiku'], { build });
  cli = statusCLI(f, local); assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.ok(cli.stdout.includes(`m-latest-pass PASS B ${build} (newest)`));
});
test('existing resumed R1 across passing R2 blocks with overlapping spans', () => {
  const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B') r.seconds = 109; });
  const { local, plan: one } = rerunFixture(f, 'R1', ['chrome-haiku'], { fail: true });
  const { plan: two } = rerunFixture(f, 'R2', ['chrome-haiku']);
  const r2end = JSON.parse(readFileSync(join(two.out, two.steps.at(-1).id + '.receipt.json'))).endedAt;
  const last = join(one.out, one.steps.at(-1).id + '.receipt.json'), receipt = JSON.parse(readFileSync(last));
  receipt.endedAt = new Date(Date.parse(r2end) + 1000).toISOString(); write(last, receipt);
  const log = join(one.out, 'engine-starts.jsonl'), records = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  records.at(-1).at = receipt.endedAt; write(log, records.map(JSON.stringify).join('\n') + '\n');
  const cli = statusCLI(f, local);
  assert.equal(cli.status, 2, cli.stdout + cli.stderr); assert.match(cli.stderr, /overlapping reruns R1 and R2/);
  assert.match(cli.stdout, /R1 FAIL.*newest/); assert.doesNotMatch(cli.stdout, /RELEASE OK/);
});
test('clock reversal, future stamps and bank startedAt later than a receipt fail closed', () => {
  for (const mode of ['receipt', 'bank', 'future', 'first-bank']) {
    const f = fixture(r => { if (r.kind === 'chrome-haiku' && r.side === 'B') r.seconds = 109; });
    const { local, plan } = rerunFixture(f, 'skew', ['chrome-haiku']);
    const path = join(plan.out, 'queue-identity.json'), pin = JSON.parse(readFileSync(path));
    if (mode === 'receipt') {
      const path = join(plan.out, plan.steps[1].id + '.receipt.json'), r = JSON.parse(readFileSync(path));
      r.endedAt = new Date(Date.parse(r.startedAt) - 1).toISOString(); write(path, r);
    } else {
      pin.startedAt = mode === 'future' ? new Date(Date.now() + 120000).toISOString() : mode === 'bank' ? new Date().toISOString() : f.pin.startedAt;
      write(path, pin);
    }
    const cli = statusCLI(f, local); assert.equal(cli.status, 2, cli.stdout + cli.stderr);
    assert.match(cli.stderr, /timestamp|clock|startedAt/); assert.doesNotMatch(cli.stdout, /RELEASE OK/);
  }
});
test('engine history must cover and match both boundaries of every final receipt', () => {
  for (const mode of ['short', 'mismatch', 'receipt', 'duplicate']) {
    const f = fixture(), path = join(f.out, 'engine-starts.jsonl'), records = readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse);
    if (mode === 'short') records.pop();
    if (mode === 'mismatch') records[0].version = 'hidden-change';
    if (mode === 'duplicate') records.push(records[0]);
    if (mode === 'receipt') {
      const path = join(f.out, f.steps[0].id + '.receipt.json'), r = JSON.parse(readFileSync(path));
      r.engineEnd = { version: 'hidden-end', build: '43' }; write(path, r);
    }
    write(path, records.map(JSON.stringify).join('\n') + '\n');
    const cli = spawnSync(process.execPath, [join(base, 'score.mjs'), f.out, f.root], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.equal(cli.status, 2, cli.stdout + cli.stderr); assert.match(cli.stderr, /engine history does not match/);
  }
});
test('release status names a manifest-less abandoned folder and still scores the release', () => {
  const f = fixture(), abandoned = join(f.W, 'race-1017/validation-150b-rerun-pin-failed');
  mkdirSync(abandoned);
  let cli = statusCLI(f, base);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /RELEASE OK/); assert.match(cli.stderr, /validation-150b-rerun-pin-failed: no rerun.json; skipped/);
  // A folder with evidence or a queue owner cannot be safely ignored.
  for (const file of ['step.receipt.json', '.queue-owner/pid']) {
    write(join(abandoned, file), 'fixture');
    cli = statusCLI(f, base); assert.equal(cli.status, 2, cli.stdout + cli.stderr);
    assert.match(cli.stderr, /no rerun.json but receipts or queue owner exist/);
    rmSync(join(abandoned, file.split('/')[0]), { recursive: true });
  }
});

test('QL2R release status retains dropped slowdowns and lost passes and discloses safe exclusions', () => {
  for (const mode of ['slow','lost','safe']) {
    const f=fixture(), step=f.steps.at(-1), stem=join(f.out,step.id), receipt=JSON.parse(readFileSync(stem+'.receipt.json'));
    const raw=JSON.parse(readFileSync(receipt.result));
    raw.results.find(r=>r.task==='one').seconds=mode==='slow'?180:100;
    raw.results.find(r=>r.task==='one').passed=mode!=='lost';write(receipt.result,raw);
    receipt.rc=1;receipt.runnerRc=1;receipt.reason='Runner stopped';receipt.signal=null;write(stem+'.receipt.json',receipt);write(stem+'.rc','1');
    write(stem+'.log','FAIL sleight one #1 0s (Fixture setup failed: unavailable)\n');
    const e=addExclusion(f.out,'one','Recorded fixture failure',{kind:step.kind});
    assert.equal(e.dropped.A.length,3);assert.equal(e.dropped.B.length,3);
    raw.results=raw.results.filter(r=>r.task!=='one');write(stem+'.json',raw);
    const now=new Date().toISOString(), resumed={...receipt,tasks:'two,three',scheduledTasks:step.tasks,rc:0,runnerRc:0,attempt:2,startedAt:now,endedAt:now};delete resumed.reason;
    write(stem+'.receipt.json',resumed);write(stem+'.rc','0');
    const history=join(f.out,'engine-starts.jsonl');write(history,readFileSync(history,'utf8')+['start','end'].map(phase=>JSON.stringify(engineRecord(resumed,phase,f.pin.builds))).join('\n')+'\n');
    const result=statusCLI(f);
    assert.equal(result.status,mode==='safe'?0:3,result.stdout+result.stderr);
    assert.match(result.stdout,/evidence: aborted/);assert.match(result.stdout,/sha256=[a-f0-9]{64}/);assert.match(result.stdout,/dropped A: 3 samples, 3 passes/);
    assert.match(result.stdout,/seconds=100 passed=true/);
    assert.match(result.stdout,mode==='safe'?/RELEASE OK WITH DISCLOSED EXCLUSIONS/:/RELEASE BLOCKED: cc-haiku/);
    if (mode==='slow') {
      const {local,plan}=rerunFixture(f,'cannot-hide-dropped',['cc-haiku']);
      inheritExclusions(plan.out,f.out,[e]);
      for (const rerunStep of plan.steps) {
        const path=join(plan.out,rerunStep.id+'.receipt.json'), rr=JSON.parse(readFileSync(path));
        rr.scheduledTasks=rr.tasks;rr.tasks='two,three';write(path,rr);
        const raw=JSON.parse(readFileSync(rr.result));raw.results=raw.results.filter(r=>r.task!=='one');write(rr.result,raw);
      }
      const hidden=statusCLI(f,local);
      assert.equal(hidden.status,3,hidden.stdout+hidden.stderr);
      assert.match(hidden.stdout,/PARTIAL \(slow or lost-pass tasks missing\)/);
    }

  }
});
