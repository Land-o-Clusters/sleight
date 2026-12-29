import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import * as spool from '../bench/live-jobs/spool.mjs';

test('legacy script, cwd and raw arguments never enter the live spool', t => {
  const root = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'glh1-security-')))), script = join(root, 'fake.sh');
  writeFileSync(script, 'exit 0\n');
  assert.throws(() => spool.submit(root, { id: 'injected', lane: 'check', script, cwd: root, args: [] }), /UNKNOWN_JOB_FIELD|INVALID_JOB/);
});

import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const fixture = t => {
  const root = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'glh1-security-')))), policy = spool.hostPolicy(root);
  spool.initializeHost(policy);
  return { root, policy, folder: policy.spool, durable: value => value };
};
for (const extra of [{ script: '/bin/sh' }, { cwd: '/' }, { args: ['--cleared'] }, { kind: 'unknown' },
  { kind: 'check', tree: '../outside-live' }, { kind: 'check', tree: '/absolute-live' }, { kind: 'check', tree: 'normal' },
  { kind: 'task', target: 'native-haiku/unknown', rounds: 1 }, { kind: 'task', target: 'native-haiku/word-brief', rounds: 6 }]) {
  test('closed schema refuses ' + JSON.stringify(extra), t => {
    const f = fixture(t);
    assert.throws(() => spool.submit(f.folder, { id: 'bad', kind: 'e5', ...extra }, f), /UNKNOWN_JOB_FIELD|INVALID_/);
    assert.equal(existsSync(join(f.folder, 'bad.job')), false);
  });
}
for (const attack of ['symlink', 'mode', 'signature', 'tampered', 'filename', 'folder-mode', 'folder-symlink']) {
  test(`${attack} job refuses before launching any process`, async t => {
    const f = fixture(t), file = join(f.folder, 'bad.job');
    spool.submit(f.folder, { id: 'bad', kind: 'e5' }, f);
    if (attack === 'symlink') { const target = join(f.root, 'outside'); writeFileSync(target, readFileSync(file), { mode: 0o600 }); unlinkSync(file); symlinkSync(target, file); }
    if (attack === 'mode') chmodSync(file, 0o644);
    if (attack === 'signature') writeFileSync(file, JSON.stringify({ body: { id: 'bad', kind: 'e5' } }));
    if (attack === 'tampered') { const value = JSON.parse(readFileSync(file)); value.body.id = 'forged'; writeFileSync(file, JSON.stringify(value)); }
    if (attack === 'filename') { const value = readFileSync(file); unlinkSync(file); writeFileSync(join(f.folder, 'other.job'), value, { mode: 0o600 }); }
    if (attack === 'folder-mode') chmodSync(f.folder, 0o755);
    if (attack === 'folder-symlink') { f.folder = join(f.root, 'alias'); symlinkSync(f.policy.spool, f.folder); }
    let launches = 0;
    const run = () => spool.runSpool(f.folder, { ...f, once: true, launch: () => { launches++; throw Error('MUST_NOT_LAUNCH'); } });
    if (attack.startsWith('folder-')) await assert.rejects(run(), /UNSAFE_FILE/);
    else { await run(); assert.ok(readdirSync(join(f.folder, 'rejected')).some(name => name.endsWith('.reason.json'))); }
    assert.equal(launches, 0);
  });
}
test('missing away statement refuses checks as well as live jobs', t => {
  const f = fixture(t);
  for (const job of [{ id: 'e5', kind: 'e5' }, { id: 'check', kind: 'check', tree: 'test-live' }])
    assert.throws(() => spool.commandFor(job, f), /OWNER_AWAY_REQUIRED/);
});
async function mutant(before, after) {
  let source = readFileSync(new URL('../bench/live-jobs/spool.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes(before));
  source = source.replace(before, after)
    .replace("'../release-ab/v200/plan.mjs'", JSON.stringify(new URL('../bench/release-ab/v200/plan.mjs', import.meta.url).href))
    .replace("realpathSync(fileURLToPath(new URL('../..', import.meta.url)))", JSON.stringify(fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')));
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}
test('fix 1 schema mutant fails the unknown-field refusal assertion', async () => {
  const broken = await mutant("if (Object.keys(job).some", "if (false && Object.keys(job).some");
  const assertion = module => assert.throws(() => module.validate({ id: 'injected', kind: 'e5', script: '/bin/sh' }), /UNKNOWN_JOB_FIELD/);
  assertion(spool);
  assert.throws(() => assertion(broken), /Missing expected exception/);
});
test('fix 1 signature mutant fails the no-launch assertion', async t => {
  const broken = await mutant('function authenticate(envelope, key) {', 'function authenticate(envelope, key) { return envelope.body;');
  const f = fixture(t); mkdirSync(join(f.policy.trees, 'ledger', 'vc', 'night'), { recursive: true }); writeFileSync(f.policy.away, 'away');
  spool.submit(f.folder, { id: 'bad', kind: 'e5' }, f);
  writeFileSync(join(f.folder, 'bad.job'), JSON.stringify({ body: { id: 'bad', kind: 'e5' } }));
  let launched = 0;
  await broken.runSpool(f.folder, { ...f, once: true, launch: () => { launched++; throw Error('MUTANT_LAUNCHED'); } });
  assert.throws(() => assert.equal(launched, 0));
});
