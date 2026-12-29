import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup } from '../plugins/sleight/lib/setup.mjs';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { runWatch } from '../bench/compat.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const env = { SLEIGHT_CHATGPT_APP: '/fixture/ChatGPT.app', CODEX_HOME: '/fixture/codex' };
const forbidden = () => assert.fail('no installer, engine probe, build or UI allowed');
const message = 'SLEIGHT_RUNTIME must be engine or own.';
function folder(t) {
  const path = trackTemp(mkdtempSync(join(realpathSync(tmpdir()), 'sleight-gpb2c-')));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

for (const installation of ['ChatGPT', 'Codex']) {
  const exists = path => installation === 'ChatGPT' ? path === env.SLEIGHT_CHATGPT_APP : path.endsWith('/unified-computer-use');
  test(`explicit Glide setup with ${installation} installed prepares only Glide`, async () => {
    const lines = [], calls = [];
    assert.equal(await setup({ env: { ...env, SLEIGHT_RUNTIME: 'own' }, exists,
      log: line => lines.push(line), recordRuntime: selected => calls.push(selected),
      glide: async () => { calls.push('glide'); return 0; }, readVersion: forbidden,
      execFile: forbidden, resolveServer: forbidden, doctor: forbidden, open: forbidden }), 0);
    assert.deepEqual(calls, ['glide', 'own']);
    assert.doesNotMatch(lines.join('\n'), /absent|Codex computer-use engine is installed/);
  });
  test(`explicit Glide watch with ${installation} installed keeps the doctor environment`, async t => {
    const logs = folder(t), ownEnv = { ...env, SLEIGHT_RUNTIME: 'own', SLEIGHT_COMPAT_LIVE: '1' };
    let calls = 0;
    assert.equal(await runWatch({ logs, env: ownEnv, deps: { exists,
      holdPath: join(logs, 'no-hold'), lockPath: join(logs, 'no-lock'),
      resolve: forbidden, capture: forbidden, open: forbidden, notify: forbidden,
      run: async (_file, args, options) => {
        calls++; assert.deepEqual(args, ['--doctor']); assert.deepEqual(options.env, ownEnv);
        return { stdout: `Glide driver protocol 2\nGlide helper build ${'a'.repeat(64)}\n` };
      } } }), 0);
    assert.equal(calls, 1);
    const report = JSON.parse(readFileSync(join(logs, readdirSync(logs).find(name => name.startsWith('compat-glide-')))));
    assert.equal(report.tier, 'glide');
    assert.doesNotMatch(JSON.stringify(report), /engine absent|Glide-only install/);
  });
}

test('doctor rejects a real saved setup branch that differs from explicit startup before probing', async t => {
  // Load the real store only inside this test so the base fails by behavior, not an import error.
  const state = await import('../plugins/sleight/lib/runtime-setup-state.mjs').catch(() => undefined);
  const home = folder(t), lines = [];
  assert.equal(await setup({ env, exists: () => false, glide: async () => 0, log() {},
    recordRuntime: selected => state?.writeSetupRuntime(selected, { home }) }), 0);
  assert.equal(await doctor({ ...offlineDoctor, env: { ...env, SLEIGHT_RUNTIME: 'engine' }, exists: () => true, platform: 'darwin',
    preparedRuntime: () => state?.readSetupRuntime({ home }), log: line => lines.push(line),
    runtime: forbidden, documentation: forbidden }), 1);
  assert.match(lines.join('\n'), /PROBLEM.*setup.*Glide.*startup.*ChatGPT/);
});

test('saved setup record follows both branches and dry runs preserve it', async t => {
  const { readSetupRuntime, writeSetupRuntime } = await import('../plugins/sleight/lib/runtime-setup-state.mjs');
  const home = folder(t), path = join(home, 'Library/Application Support/sleight/runtime-setup.json');
  const recordRuntime = selected => writeSetupRuntime(selected, { home });
  assert.equal(readSetupRuntime({ home }), undefined);
  assert.equal(await setup({ env, exists: () => false, glide: async () => 0, log() {}, recordRuntime }), 0);
  assert.equal(readSetupRuntime({ home }), 'own');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(await setup({ env: { ...env, SLEIGHT_RUNTIME: 'engine' }, exists: candidate => candidate.endsWith('/unified-computer-use'), log() {},
    resolveServer: () => ({ configPath: '/fixture/config' }), doctor: async () => {
      assert.equal(readSetupRuntime({ home }), 'engine'); return 0;
    }, readVersion: forbidden, open: forbidden, execFile: forbidden, recordRuntime }), 0);
  assert.equal(readSetupRuntime({ home }), 'engine');
  assert.equal(await setup({ env: { ...env, SLEIGHT_RUNTIME: 'own' }, exists: () => true, dryRun: true,
    log() {}, glide: forbidden, recordRuntime: forbidden }), 0);
  assert.equal(readSetupRuntime({ home }), 'engine');
  const lines = [];
  assert.equal(await doctor({ ...offlineDoctor, env: { ...env, SLEIGHT_RUNTIME: 'own' }, exists: () => true,
    platform: 'darwin', preparedRuntime: () => readSetupRuntime({ home }),
    log: line => lines.push(line), runtime: forbidden }), 1);
  assert.match(lines.join('\n'), /PROBLEM.*setup.*ChatGPT.*startup.*Glide/);
});

test('setup record rejects malformed, shared and linked files', async t => {
  const { readSetupRuntime, writeSetupRuntime } = await import('../plugins/sleight/lib/runtime-setup-state.mjs');
  const home = folder(t), path = join(home, 'Library/Application Support/sleight/runtime-setup.json');
  await writeSetupRuntime('own', { home });
  chmodSync(path, 0o644);
  assert.throws(() => readSetupRuntime({ home }), /RUNTIME_SETUP_UNREADABLE/);
  chmodSync(path, 0o600); writeFileSync(path, '{"version":1,"selected":"other"}\n');
  assert.throws(() => readSetupRuntime({ home }), /RUNTIME_SETUP_UNREADABLE/);
  rmSync(path); const target = join(home, 'target'); writeFileSync(target, 'untouched'); symlinkSync(target, path);
  assert.throws(() => readSetupRuntime({ home }), /RUNTIME_SETUP_UNREADABLE/);
  await assert.rejects(writeSetupRuntime('own', { home }));
  assert.equal(readFileSync(target, 'utf8'), 'untouched');
});

test('failed Glide preparation preserves the last setup record and a write error fails setup', async () => {
  assert.equal(await setup({ env, exists: () => false, glide: async () => 1, log() {}, recordRuntime: forbidden }), 1);
  const lines = [];
  assert.equal(await setup({ env, exists: () => false, glide: async () => 0,
    log: line => lines.push(line), recordRuntime: () => { throw Error('fixture'); } }), 1);
  assert.match(lines.join('\n'), /Could not save the setup runtime record/);
});

for (const entry of ['setup', 'watch', 'doctor']) {
  test(`${entry} rejects an invalid runtime with one plain line before work`, async t => {
    const lines = [], invalidEnv = { ...env, SLEIGHT_RUNTIME: 'bogus\nsecret' };
    let code;
    if (entry === 'setup') code = await setup({ env: invalidEnv, log: line => lines.push(line),
      exists: forbidden, glide: forbidden, readVersion: forbidden, recordRuntime: forbidden });
    if (entry === 'doctor') code = await doctor({ ...offlineDoctor, env: invalidEnv,
      log: line => lines.push(line), runtime: forbidden, preparedRuntime: forbidden });
    if (entry === 'watch') {
      const logs = folder(t);
      code = await runWatch({ logs, env: invalidEnv, deps: { exists: forbidden, run: forbidden, notify: forbidden,
        holdPath: join(logs, 'no-hold'), lockPath: join(logs, 'no-lock') } });
      lines.push(...readFileSync(join(logs, 'watch.log'), 'utf8').trim().split('\n').map(line => line.slice(20)));
    }
    assert.equal(code, 1); assert.deepEqual(lines, [message]);
  });
}
