import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { selectRuntime } from '../plugins/sleight/lib/runtime-choice.mjs';
import { prepareGlideSetup, setup } from '../plugins/sleight/lib/setup.mjs';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { runtimeDoctorSection } from '../plugins/sleight/lib/runtime-doctor.mjs';
import { main, runDoctor, runWatch } from '../bench/compat.mjs';
import { skillRules } from '../plugins/sleight/lib/skill-rules.mjs';
import { readSetupRuntime, writeSetupRuntime } from '../plugins/sleight/lib/runtime-setup-state.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';

const env = { CODEX_HOME: '/fixture/codex', SLEIGHT_CHATGPT_APP: '/fixture/ChatGPT.app' };
const build = 'a'.repeat(64), otherBuild = 'b'.repeat(64);
const forbidden = () => assert.fail('no desktop, compiler or engine operation allowed');
const section = options => runtimeDoctorSection({ platform: 'darwin', exists: () => false,
  selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }),
  buildState: () => ({ build, status: 'compiled (fixture)' }), compilerState: () => 'found',
  lastProbe: () => 'none', rendererRecords: () => '0 record(s)', consentRecipe: () => 'default',
  grants: { accessibility: true, screenRecording: true, build }, ...options });

test('startup selects Glide with or without an installed engine and honors explicit runtime', () => {
  assert.equal(selectRuntime(env, () => false), 'own');
  for (const path of [env.SLEIGHT_CHATGPT_APP, join(env.CODEX_HOME, 'plugins/cache/openai-bundled/unified-computer-use')]) {
    assert.equal(selectRuntime(env, candidate => candidate === path), 'own');
  }
  for (const SLEIGHT_RUNTIME of ['engine', 'own']) {
    for (const present of [true, false]) assert.equal(selectRuntime({ ...env, SLEIGHT_RUNTIME }, () => present), SLEIGHT_RUNTIME);
  }
});

test('Glide-only first call receives the Glide skill without a runtime override', () => {
  const absent = { SLEIGHT_CHATGPT_APP: '/nonexistent', CODEX_HOME: '/nonexistent' };
  const rules = skillRules(undefined, absent, 'darwin');
  assert.match(rules, /## Glide engine/);
  assert.doesNotMatch(rules, /app\.paste/);
  assert.equal(rules, skillRules(undefined, { ...absent, SLEIGHT_RUNTIME: 'own' }, 'darwin'));
  const installed = path => path === absent.SLEIGHT_CHATGPT_APP;
  assert.equal(skillRules(undefined, absent, 'darwin', installed), rules);
  assert.match(skillRules(undefined, { ...absent, SLEIGHT_RUNTIME: 'engine' }, 'darwin', installed), /app\.paste/);
  assert.equal(skillRules(undefined, { ...absent, SLEIGHT_RUNTIME: 'invalid' }, 'darwin'), undefined);
  assert.equal(skillRules(undefined, absent, 'win32'), skillRules(undefined, {}, 'win32'));
});

test('Glide doctor requires each probed grant', () => {
  for (const accessibility of [true, false]) for (const screenRecording of [true, false]) {
    const result = section({ env, grants: { accessibility, screenRecording, build } });
    assert.equal(result.selected, 'own');
    assert.equal(result.ok, accessibility && screenRecording);
    const problem = result.lines.find(line => line.startsWith('PROBLEM'));
    if (result.ok) {
      assert.equal(problem, undefined);
    } else {
      assert.match(problem, /System Settings > Privacy & Security/);
      assert.equal(problem.includes('Accessibility'), !accessibility);
      assert.equal(problem.includes('Screen Recording'), !screenRecording);
    }
  }
});

test('Glide setup records a ready build and exits 2 when the host is missing a grant', async t => {
  const home = trackTemp(mkdtempSync(join(realpathSync(tmpdir()), 'sleight-g2pm1-setup-')));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const lines = [], calls = [];
  const result = await setup({ env, log: line => lines.push(line), exists: () => false, open: forbidden,
    glide: ({ log }) => prepareGlideSetup({ log, selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }),
      prepare: async options => {
        assert.deepEqual(options, { automatic: false });
        calls.push('build');
        return { status: 'ready', origin: 'source', build };
      },
      consent: async () => { calls.push('cards'); return { status: 'ready' }; },
      grants: async () => { calls.push('preflight'); return { accessibility: false, screenRecording: true }; },
    }),
    recordRuntime: async selected => { calls.push('record'); await writeSetupRuntime(selected, { home }); },
  });
  assert.deepEqual(calls, ['build', 'cards', 'preflight', 'record']);
  assert.equal(result, 2);
  assert.equal(readSetupRuntime({ home }), 'own');
  assert.match(lines.join('\n'), /for this terminal in System Settings > Privacy & Security/);
  assert.match(lines.join('\n'), /exit 2/);
  assert.equal(lines.at(-1), 'Then run setup again to finish.');
});

test('doctor preserves the unset variable and explains automatic Glide selection', async () => {
  const lines = [];
  assert.equal(await doctor({ ...offlineDoctor, env, exists: () => false, platform: 'darwin',
    log: line => lines.push(line), runtime: options => {
      assert.equal(options.env.SLEIGHT_RUNTIME, undefined);
      return section(options);
    }, turbo: () => [], codex: () => [], cursor: () => [],
    grok: () => [], grokbot: () => [], documentation: forbidden }), 0);
  assert.ok(lines.includes('Glide engine: selected because no ChatGPT engine is installed'));
  assert.doesNotMatch(lines.join('\n'), /SLEIGHT_RUNTIME=/);
});

test('doctor recommends setup for a 1.6.x engine record and prints every section for automatic Glide', async t => {
  const home = trackTemp(mkdtempSync(join(realpathSync(tmpdir()), 'sleight-doctor-upgrade-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await writeSetupRuntime('engine', { home });
  const lines = [];
  assert.equal(await doctor({ ...offlineDoctor, env, exists: () => false, platform: 'darwin',
    preparedRuntime: () => readSetupRuntime({ home }), log: line => lines.push(line), runtime: section,
    turbo: () => ['turbo'], hand: () => ['ghost hand'], permissions: () => ['permissions'],
    settings: () => ['settings'], codex: () => ['Codex'], cursor: () => ['Cursor'],
    grok: () => ['Grok CLI'], grokbot: () => ['Grok Bot'], documentation: forbidden }), 0);
  assert.match(lines.join('\n'), /note.*setup prepared the ChatGPT engine.*startup selects the Glide engine.*sleight-mcp setup/);
  for (const header of ['turbo', 'ghost hand', 'permissions', 'settings', 'Codex', 'Cursor', 'Grok CLI', 'Grok Bot']) {
    assert.ok(lines.includes(header), header);
  }
  assert.equal(readSetupRuntime({ home }), 'engine');
});

test('doctor rejects an unreadable setup runtime record before diagnostics', async () => {
  const lines = [];
  assert.equal(await doctor({ ...offlineDoctor, env, exists: () => false, platform: 'darwin',
    preparedRuntime: () => { throw Error('fixture unreadable'); }, log: line => lines.push(line), runtime: forbidden }), 1);
  assert.match(lines.join('\n'), /PROBLEM.*setup runtime record is unreadable/);
});

test('doctor reports a selection mismatch as a problem before any engine probe', async () => {
  const lines = [];
  assert.equal(await doctor({ ...offlineDoctor, env: { ...env, SLEIGHT_RUNTIME: 'engine' }, exists: () => true, platform: 'darwin',
    log: line => lines.push(line), runtime: () => ({ selected: 'own', ok: true, lines: ['Glide setup complete'] }),
    documentation: forbidden, turbo: forbidden }), 1);
  assert.match(lines.join('\n'), /PROBLEM.*startup.*engine.*Glide/);
});

test('setup rejects an explicit missing engine instead of preparing Glide', async () => {
  const lines = [];
  assert.equal(await setup({ recordRuntime: () => {}, env: { ...env, SLEIGHT_RUNTIME: 'engine' }, exists: () => false,
    log: line => lines.push(line), glide: forbidden, readVersion: forbidden, execFile: forbidden, open: forbidden }), 1);
  assert.match(lines.join('\n'), /SLEIGHT_RUNTIME=engine.*no ChatGPT engine is installed/);
});

test('Codex-only setup diagnoses its installed engine without building Glide or opening panes', async () => {
  const lines = [], calls = [];
  assert.equal(await setup({ recordRuntime: () => {}, env: { ...env, SLEIGHT_RUNTIME: 'engine' }, exists: path => path.endsWith('/unified-computer-use'),
    log: line => lines.push(line), glide: forbidden, readVersion: forbidden, execFile: forbidden, open: forbidden,
    resolveServer: () => ({ configPath: '/fixture/config' }),
    doctor: async () => { calls.push('doctor'); return 0; } }), 0);
  assert.deepEqual(calls, ['doctor']);
  assert.match(lines.join('\n'), /Codex.*engine.*installed/);
  assert.doesNotMatch(lines.join('\n'), /absent|Glide setup/);
});

test('setup and doctor print the same automatic selection reason', async () => {
  const lines = [];
  assert.equal(await setup({ recordRuntime: () => {}, env, exists: () => false, log: line => lines.push(line), glide: async () => 0 }), 0);
  const reason = 'Glide engine: selected because no ChatGPT engine is installed';
  assert.ok(lines.includes(reason));
  assert.ok(section({ env }).lines.includes(reason));
  for (const SLEIGHT_RUNTIME of ['engine', 'own']) {
    assert.match(section({ env: { ...env, SLEIGHT_RUNTIME } }).lines.join('\n'), new RegExp(`SLEIGHT_RUNTIME=${SLEIGHT_RUNTIME}`));
  }
});

test('doctor distinguishes helper build drift from the unchanged protocol number', () => {
  const first = section({ env: { ...env, SLEIGHT_RUNTIME: 'own' } });
  const second = section({ env: { ...env, SLEIGHT_RUNTIME: 'own' },
    grants: { accessibility: true, screenRecording: true, build: otherBuild } });
  assert.ok(first.lines.includes('Glide driver protocol 2'));
  assert.ok(first.lines.includes(`Glide helper build ${build}`));
  assert.ok(second.lines.includes(`Glide helper build ${otherBuild}`));
  assert.equal(first.ok, true); assert.equal(second.ok, false);
  assert.match(second.lines.join('\n'), /PROBLEM.*helper build.*source/);
});

test('watch parser records helper build and source hash separately from driver API version', async () => {
  for (const helperBuild of [build, otherBuild]) {
    const parsed = await runDoctor('/fixture/launcher', env, async () => ({ stdout:
      `Glide driver protocol 2\nGlide helper build ${helperBuild}\nsource    ${build}\n` }));
    assert.equal(parsed.helperBuild, helperBuild);
    assert.equal(parsed.driverApiVersion, '2');
    assert.equal(parsed.sourceBuild, build);
    assert.equal(parsed.version, undefined);
  }
});

test('Glide watch preserves the actual runtime setting and saves the helper build', async t => {
  const logs = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gpb2b-watch-')));
  t.after(() => rmSync(logs, { force: true, recursive: true }));
  assert.equal(await runWatch({ logs, env, deps: { exists: () => false,
    holdPath: join(logs, 'no-hold'), lockPath: join(logs, 'no-lock'),
    resolve: forbidden, capture: forbidden, open: forbidden, notify: forbidden,
    run: async (_file, args, options) => {
      assert.deepEqual(args, ['--doctor']); assert.equal(options.env.SLEIGHT_RUNTIME, undefined);
      return { stdout: `Glide driver protocol 2\nGlide helper build ${build}\nsource    ${build}\n` };
    } } }), 0);
  const report = JSON.parse(readFileSync(join(logs, readdirSync(logs).find(name => name.startsWith('compat-glide-')))));
  assert.equal(report.helperBuild, build); assert.equal(report.driverApiVersion, '2');
  assert.equal(report.verdict, 'pass');
  assert.deepEqual(report.steps.map(({ id, status }) => [id, status]), [['doctor', 'pass'], ['chatgpt-engine', 'skip']]);
  assert.match(readFileSync(join(logs, 'watch.log'), 'utf8'), /Glide engine: selected because no ChatGPT engine is installed/);
});

test('manual compat runs Glide doctor and skips ChatGPT checks on a Glide-only install', async t => {
  const logs = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-g2pm1-compat-')));
  t.after(() => rmSync(logs, { force: true, recursive: true }));
  for (const code of [0, 1]) {
    const path = join(logs, `manual-${code}.json`);
    const stdout = `Glide driver protocol 2\nGlide helper build ${build}\n` +
      (code ? 'PROBLEM   Missing host grants: Screen Recording.\n' : '');
    let calls = 0;
    assert.equal(await main(['--report', path, '--record'], { env, logs,
      deps: { exists: () => false, holdPath: join(logs, 'no-hold'), lockPath: join(logs, 'no-lock'),
        resolve: forbidden, open: forbidden, notify: forbidden, run: async (_file, args, options) => {
          calls++;
          assert.deepEqual(args, ['--doctor']);
          assert.deepEqual(options.env, env);
          if (code) throw Object.assign(Error('fixture'), { code, stdout });
          return { stdout };
        } },
    }), code);
    assert.equal(calls, 1);
    const report = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(report.verdict, code ? 'fail' : 'pass');
    assert.equal(report.tier, 'glide');
    assert.equal(report.helperBuild, build);
    assert.deepEqual(report.steps.map(({ id, status }) => [id, status]),
      [['doctor', code ? 'fail' : 'pass'], ['chatgpt-engine', 'skip']]);
  }
});

for (const [name, problem, status] of [
  ['only missing grants', 'PROBLEM   Missing host grants: Screen Recording.', 'skip'],
  ['another problem', 'PROBLEM   Glide helper build differs from the bundled source.', 'fail'],
  ['missing grants with another problem', 'PROBLEM   Missing host grants: Screen Recording.\nPROBLEM   Glide helper build differs from the bundled source.', 'fail'],
]) {
  test(`Glide watch handles ${name}`, async t => {
    const logs = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-glide-watch-')));
    t.after(() => rmSync(logs, { force: true, recursive: true }));
    assert.equal(await runWatch({ logs, env, deps: {
      exists: () => false, holdPath: join(logs, 'no-hold'), lockPath: join(logs, 'no-lock'),
      resolve: forbidden, capture: forbidden, open: forbidden, notify: forbidden,
      run: async () => {
        const stdout = `Glide driver protocol 2\nGlide helper build ${build}\n${problem}\n`;
        throw Object.assign(Error('fixture'), { code: 1, stdout });
      },
    } }), status === 'skip' ? 0 : 1);
    const report = JSON.parse(readFileSync(join(logs, 'compat.jsonl'), 'utf8'));
    assert.equal(report.steps[0].id, 'doctor');
    assert.equal(report.steps[0].status, status);
    assert.equal(report.steps[0].detail, status === 'skip'
      ? "grants belong to the host app and can't be read from launchd"
      : 'PROBLEM   Glide helper build differs from the bundled source.');
  });
}

test('Glide watch keeps a runtime prerequisite failure when grants are also missing', async t => {
  const logs = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-glide-watch-')));
  t.after(() => rmSync(logs, { force: true, recursive: true }));
  const { lines, ok } = section({ env, selectNode: () => undefined,
    grants: { accessibility: true, screenRecording: false, build } });
  assert.equal(ok, false);
  const stdout = lines.join('\n');
  assert.match(stdout, /Missing host grants: Screen Recording/);
  assert.equal(await runWatch({ logs, env, deps: {
    exists: () => false, holdPath: join(logs, 'no-hold'), lockPath: join(logs, 'no-lock'),
    notify: forbidden, run: async () => { throw Object.assign(Error('fixture'), { code: 1, stdout }); },
  } }), 1);
  const report = JSON.parse(readFileSync(join(logs, 'compat.jsonl'), 'utf8'));
  assert.equal(report.steps[0].status, 'fail');
  assert.match(report.steps[0].detail, /Glide runtime requirements failed/);
});

for (const args of [['--owner-away'], ['--min-idle', '60'], ['--owner-away', '--min-idle', '60']]) {
  test(`Glide compat reports unsupported live options: ${args.join(' ')}`, async t => {
    const logs = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-glide-compat-')));
    t.after(() => rmSync(logs, { force: true, recursive: true }));
    const output = t.mock.method(console, 'log', () => {});
    const ownerAway = args.includes('--owner-away');
    const code = await main(args, { env, logs, deps: {
      exists: () => false, holdPath: join(logs, 'no-hold'), lockPath: join(logs, 'no-lock'),
      open: forbidden, resolve: forbidden, capture: forbidden, notify: forbidden,
      run: async (_file, doctorArgs) => {
        assert.deepEqual(doctorArgs, ['--doctor']);
        return { stdout: `Glide driver protocol 2\nGlide helper build ${build}\n` };
      },
    } });
    assert.equal(code, ownerAway ? 2 : 0);
    assert.ok(output.mock.calls.some(call => call.arguments[0] === 'live checks are not available on Glide; not run'));
  });
}
