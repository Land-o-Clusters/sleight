import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as installer from '../plugins/sleight/lib/setup.mjs';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { runtimeDoctorSection } from '../plugins/sleight/lib/runtime-doctor.mjs';
import { runDoctor, runWatch } from '../bench/compat.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const forbidden = () => assert.fail('must not open UI, run an installer or inspect the engine');
const build = 'a'.repeat(64);
const section = options => runtimeDoctorSection({ env: { SLEIGHT_RUNTIME: 'own' }, platform: 'darwin',
  selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }),
  buildState: () => ({ build, status: 'compiled (matching source and binary hashes; not executed)' }),
  compilerState: () => 'found', lastProbe: () => 'none', rendererRecords: () => '0 record(s)',
  consentRecipe: () => 'default', grants: { accessibility: true, screenRecording: false }, ...options });

test('fake filesystem retains engine checks for ChatGPT or an installed Codex engine', () => {
  const env = { CODEX_HOME: '/fixture/codex', SLEIGHT_CHATGPT_APP: '/fixture/ChatGPT.app' };
  assert.equal(installer.glideOnlyInstallation(env, () => false), true);
  for (const path of ['/fixture/ChatGPT.app', '/fixture/codex/plugins/cache/openai-bundled/unified-computer-use']) {
    assert.equal(installer.glideOnlyInstallation(env, candidate => candidate === path), false);
  }
  for (const SLEIGHT_RUNTIME of ['engine', 'invalid']) {
    assert.equal(installer.glideOnlyInstallation({ ...env, SLEIGHT_RUNTIME }, () => false), false);
  }
});

test('fake filesystem selects both install paths; only the engine install opens its existing panes', async () => {
  for (const [present, optOut] of [[false, false], [true, false], [true, true]]) {
    const lines = [], calls = [];
    assert.equal(await installer.setup({ recordRuntime: () => {}, env: { ...(optOut && { SLEIGHT_RUNTIME: 'engine' }), SLEIGHT_CHATGPT_APP: '/fixture/ChatGPT.app' },
      exists: () => present, readVersion: () => ({ version: '26.0' }), log: line => lines.push(line),
      glide: async () => { calls.push('glide'); return 0; },
      execFile: async (_file, args) => { calls.push(args[0]); return { stdout: 'OK installed' }; },
      resolveServer: () => ({ configPath: '/fixture/config' }), mkdir: () => calls.push('mkdir'),
      open: async () => calls.push('pane'), doctor: async () => { calls.push('doctor'); return 0; },
    }), 0);
    assert.deepEqual(calls, optOut ? ['status', 'mkdir', 'pane', 'pane', 'doctor'] : ['glide']);
    assert.match(lines.join('\n'), optOut ? /ChatGPT.app 26.0/ : present ? /Glide engine: selected for every target group/ : /absent.*fine for Glide/);
  }
});

test('Glide setup dry-run performs no build, probe, doctor or permission operation', async () => {
  const lines = [];
  assert.equal(await installer.setup({ recordRuntime: () => {}, exists: () => false, dryRun: true,
    log: line => lines.push(line), glide: forbidden, execFile: forbidden, open: forbidden,
    doctor: forbidden, resolveServer: forbidden, readVersion: forbidden }), 0);
  assert.match(lines.join('\n'), /would build.*without requesting permissions/);
});

for (const accessibility of [true, false]) for (const screenRecording of [true, false]) {
  test(`Glide setup builds and checks host grants AX=${accessibility} screen=${screenRecording}`, async () => {
    const lines = [], calls = [];
    assert.equal(await installer.prepareGlideSetup({ selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }), log: line => lines.push(line),
      prepare: async options => { assert.equal(options.automatic, false); calls.push('build');
        return { status: 'ready', origin: 'source', build, spawn: forbidden }; },
      consent: async () => { calls.push('cards'); return { status: 'ready', spawn: forbidden }; },
      grants: async () => { calls.push('preflight'); return { accessibility, screenRecording,
        ...(accessibility && { hostApp: 'Fixture Host' }) }; },
    }), accessibility && screenRecording ? 0 : 2);
    assert.deepEqual(calls, ['build', 'cards', 'preflight']);
    assert.match(lines.join('\n'), /Glide cards helper ready/);
    const text = lines.join('\n');
    assert.match(text, new RegExp(`source ${build}`));
    assert.ok(text.includes(`This grant check covers only ${accessibility ? 'Fixture Host' : 'this terminal'}.`));
    assert.match(text, /Run \S*sleight-mcp --doctor from inside your host to check its grants/);
    assert.equal(text.includes('System Settings > Privacy & Security'), !accessibility || !screenRecording);
    if (!accessibility || !screenRecording) assert.equal(lines.at(-1), 'Then run setup again to finish.');
    assert.match(text, /did not request permissions/);
    assert.equal(text.includes('Glide setup complete'), accessibility && screenRecording);
  });
}

test('Glide setup reports build and preflight failure, never a completed setup', async () => {
  for (const mode of ['tools', 'compile', 'grants', 'malformed']) {
    const lines = [];
    assert.equal(await installer.prepareGlideSetup({ selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }), log: line => lines.push(line),
      prepare: async () => {
        if (mode === 'compile') throw Object.assign(Error('fixture'), { code: 'HOST_COMPILE_FAILED' });
        return mode === 'tools' ? { status: 'unavailable', code: 'APPLE_TOOLS_MISSING' } : { status: 'ready' };
      }, consent: ['tools', 'compile'].includes(mode) ? forbidden : async () => ({ status: 'ready' }),
      grants: mode === 'grants' ? async () => ({ unavailable: 'DRIVER_UNAVAILABLE' })
        : mode === 'malformed' ? async () => ({}) : forbidden,
    }), 1);
    assert.doesNotMatch(lines.join('\n'), /setup complete/);
  }
});

test('Glide setup builds the cards helper before the grants check and stops when it is unavailable', async () => {
  for (const cards of [{ status: 'unavailable', code: 'APPLE_TOOLS_MISSING' }, { status: 'failed' }, undefined]) {
    const lines = [], calls = [];
    assert.equal(await installer.prepareGlideSetup({ selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }), log: line => lines.push(line),
      prepare: async () => { calls.push('build'); return { status: 'ready', origin: 'source', build }; },
      consent: async () => { calls.push('cards'); return cards; },
      grants: forbidden,
    }), 1);
    assert.deepEqual(calls, ['build', 'cards']);
    const text = lines.join('\n');
    assert.match(text, new RegExp(`Glide cards helper unavailable: ${cards?.code ?? cards?.status ?? 'HELPER_UNAVAILABLE'}\\.`));
    assert.doesNotMatch(text, /setup complete|Host grants/);
  }
});

test('doctor selects Glide for an absent ChatGPT and Codex installation without an explicit runtime', async t => {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-glide-doctor-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lines = [];
  assert.equal(await doctor({ ...offlineDoctor, platform: 'darwin',
    env: { CODEX_HOME: join(root, 'codex'), SLEIGHT_CHATGPT_APP: join(root, 'absent.app') },
    log: line => lines.push(line), documentation: forbidden, turbo: () => [],
    codex: () => [], cursor: () => [], grok: () => [], grokbot: () => [],
    runtime: options => { assert.equal(options.env.SLEIGHT_RUNTIME, undefined); return section({ ...options, exists: () => false, grants: { accessibility: true, screenRecording: true } }); },
  }), 0);
  assert.match(lines.join('\n'), /ChatGPT engine absent \(fine for Glide/);
});

test('doctor reports Glide protocol version, source build and host grants with either filesystem', async () => {
  for (const present of [true, false]) {
    const lines = [];
    assert.equal(await doctor({ ...offlineDoctor, env: { SLEIGHT_RUNTIME: 'own' }, platform: 'darwin',
      log: line => lines.push(line), documentation: forbidden, turbo: () => [],
      codex: () => [], cursor: () => [], grok: () => [], grokbot: () => [],
      runtime: options => section({ ...options, exists: () => present }),
    }), 1);
    const text = lines.join('\n');
    assert.match(text, /^Glide driver protocol 2$/m);
    assert.ok(text.includes(`source    ${build}`));
    assert.match(text, /Accessibility: granted; Screen Recording: not granted/);
    assert.match(text, present ? /ChatGPT engine present/ : /ChatGPT engine absent \(fine for Glide/);
  }
});

test('compat doctor parses Glide success and failure without inventing an engine version', async () => {
  for (const code of [0, 1]) {
    const run = async () => {
      const stdout = `Glide driver protocol 2\nGlide helper build ${build}\nChatGPT engine absent (fine for Glide)\n`;
      if (code) throw Object.assign(Error('fixture'), { code, stdout });
      return { stdout };
    };
    const result = await runDoctor('/fixture/launcher', {}, run);
    assert.equal(result.runtime, 'own'); assert.equal(result.driverApiVersion, '2');
    assert.equal(result.version, undefined); assert.equal(result.result.status, code ? 'fail' : 'pass');
  }
});

for (const documentationOnly of [false, true]) for (const failed of [false, true]) {
  test(`Glide-only watch skips all engine checks, docs=${documentationOnly} failed=${failed}`, async t => {
    const logs = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-glide-watch-')));
    t.after(() => rmSync(logs, { recursive: true, force: true }));
    // An earlier engine receipt must survive a Glide-only observation.
    writeFileSync(join(logs, 'watch-engine-version'), '26.0\n');
    writeFileSync(join(logs, 'compat-accepted'), '26.0\n');
    const calls = [];
    const result = await runWatch({ logs, force: true, documentationOnly,
      env: { SLEIGHT_CHATGPT_APP: join(logs, 'absent.app'), SLEIGHT_COMPAT_LIVE: '1' }, deps: {
        holdPath: join(logs, 'no-hold'), lockPath: join(logs, 'no-lock'), exists: () => false,
        notify: forbidden, resolve: forbidden, capture: forbidden, open: forbidden,
        run: async (file, args, options) => {
          calls.push(args); assert.deepEqual(args, ['--doctor']); assert.equal(options.env.SLEIGHT_RUNTIME, undefined);
          const stdout = `Glide driver protocol 2\nGlide helper build ${build}\n`;
          if (failed) throw Object.assign(Error('fixture'), { code: 1, stdout });
          return { stdout };
        },
      } });
    assert.equal(result, failed && !documentationOnly ? 1 : 0);
    assert.equal(calls.length, documentationOnly ? 0 : 1);
    assert.match(readFileSync(join(logs, 'watch.log'), 'utf8'), /engine compatibility checks skipped/);
    assert.equal(readFileSync(join(logs, 'watch-engine-version'), 'utf8'), '26.0\n');
    assert.equal(readFileSync(join(logs, 'compat-accepted'), 'utf8'), '26.0\n');
    const report = JSON.parse(readFileSync(join(logs, readdirSync(logs).find(name => name.startsWith('compat-glide-')))));
    assert.equal(report.tier, 'glide'); assert.equal(report.engineVersion, undefined);
    assert.equal(report.steps.at(-1).status, 'skip');
  });
}
