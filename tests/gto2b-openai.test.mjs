import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const mutations = {
  local: ['local-tool-policy.mjs', 'if (glide) {', 'if (false) {'],
  person: ['runtime-select.mjs', '(ask ?? askWithDialog).allowsAlways !== false', 'true'],
};
const { loadMacAppPolicy } = await import('../plugins/sleight/lib/mac-safety.mjs');
const { localTargetPolicy } = await import('../plugins/sleight/lib/local-tool-policy.mjs');
const { skillRules } = await import('../plugins/sleight/lib/launch.mjs');
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const team = '2DC432GLL2';
const apps = [['ChatGPT', 'com.openai.chat'], ['Codex', 'com.openai.codex'], ['Atlas', 'com.openai.atlas']];
const other = ['com.openai.sora', 'com.openai.sky.CUAService', 'com.openai.codex.helper.renderer',
  'com.openai.chat.beta.helper', 'com.openai.atlas.future', 'com.openai.future'];
async function runtime(t, name = 'ChatGPT', bundleId = 'com.openai.chat', signer = team, options = {}) {
  const path = `/Fixtures/${name}.app`;
  let readId = 0;
  const f = await parityRuntime(t, { ...options,
    policy: await loadMacAppPolicy({ executable: () => path + '/Contents/MacOS/' + name }),
    nativeRequest(method, params, window) {
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: `Window: "${window.title}", App: ${name}.\n0 standard window Draft\n\t1 button Done` };
      if (method === 'resolveApp') return { app: { id: bundleId, name, path, pid: window.pid,
        running: true, processStart: window.processStart,
        ...params.inspectGrant ? { identity: { bundleId, path, executablePath: path + '/Contents/MacOS/' + name,
          codeIdentifier: bundleId, signingAuthority: options.signingAuthority ?? 'developer-id', teamIdentifier: signer, cdHash: 'a'.repeat(40) } } : {} }, windows: [window] };
    },
  });
  f.patch({ bundleId, app: name, secureInput: false, focusedSecureField: false, focusedTextInput: true });
  const file = join(f.directory, 'fixture.txt'); writeFileSync(file, 'fixture');
  return Object.assign(f, { open: (app = name) => f.call('open_file', { app, path: file }) });
}

const opens = f => f.calls.filter(row => row.method === 'localTool' && row.params.args[1].op === 'open');

for (const [name, bundleId] of apps) {
  test(`GTO2B ${name} open_file reaches the real client after one card (broken variant: local)`, { skip: replWorkerSkip }, async t => {
    const f = await runtime(t, name, bundleId);
    for (const app of [name, bundleId]) {
      const result = await f.open(app);
      assert.notEqual(result.result.isError, true, plain(result.result));
    }
    assert.equal(f.cards.length, 1);
    assert.equal(opens(f).length, 2);
    assert.ok(f.calls.some(row => row.method === 'getAXState'));
    assert.deepEqual(f.writes, []);
  });
  test(`GTO2B ${name} Decline opens nothing through the real client`, async t => {
    const f = await runtime(t, name, bundleId, team, { ask: () => 'decline' });
    const result = await f.open(); assert.equal(result.result.isError, true, plain(result.result));
    assert.equal(f.cards.length, 1); assert.equal(opens(f).length, 0);
    assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
  });
}

test('GTO2B all five local policies admit the exact Glide apps and keep ChatGPT path wording', () => {
  for (const tool of ['open_file', 'drag', 'hover', 'menu_bar', 'select_window']) for (const [app, appId] of apps) {
    const args = { app, op: 'open', title: 'Draft' };
    assert.deepEqual(localTargetPolicy(tool, args, { app, appId }, false, { glide: true }), {});
    assert.match(localTargetPolicy(tool, args, { app, appId }).refusal, /ComputerUseAllowForbiddenTargets/);
    for (const appId of other)
      assert.deepEqual(localTargetPolicy(tool, args, { app, appId }, false, { glide: true }), {});
    for (const id of ['com.apple.Terminal']) {
      const refusal = localTargetPolicy(tool, { ...args, app: id }, { app: id, appId: id }, false, { glide: true }).refusal;
      assert.match(refusal, /Glide (?:blocks|refuses)/); assert.doesNotMatch(refusal, /defaults write|The engine/);
    }
  }
});
test('GTO2B model and user docs distinguish Glide, the ChatGPT engine path and terminals', () => {
  for (const file of ['plugins/sleight/skills/drive-mac-apps/SKILL.md', 'plugins/sleight/skills/drive-mac-apps/SKILL.lean.md',
    'README.md', 'docs/known-problems.md']) {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.match(text, /Glide drives ChatGPT, Codex and Atlas behind the per-app (?:approval )?card/, file);
    assert.match(text, /ChatGPT engine path refuses/, file);
    assert.match(text, /[Tt]erminals stay refused/, file);
    assert.doesNotMatch(text, /Terminals and OpenAI apps .*refused unless user disabled/, file);
  }
  assert.match(skillRules(undefined, { SLEIGHT_RUNTIME: 'own' }), /Glide drives ChatGPT, Codex and Atlas/);
});

for (const [variant, file, target] of [
  ['local', 'gto2b-openai', replWorkerSkip ? 'GTO2B all five local policies' : 'GTO2B ChatGPT open_file'],
  ['person', 'mac-safety-relay', 'GTO2B OpenAI Always requires a person'],
]) test(`GTO2B detects broken variant ${variant}`, { skip: variant === 'person' && replWorkerSkip }, () => {
  // Install the mutation before either suite imports production code.
  const [sourceFile, before, after] = mutations[variant];
  const hook = `import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      const loaded = next(url, context);
      if (!url.endsWith('/' + ${JSON.stringify(sourceFile)})) return loaded;
      const source = String(loaded.source);
      if (!source.includes(${JSON.stringify(before)})) throw Error('GTO2B mutation anchor');
      return { ...loaded, source: source.replace(${JSON.stringify(before)}, ${JSON.stringify(after)}) };
    } });`;
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript;base64,' + Buffer.from(hook).toString('base64'),
    '--test', '--test-reporter=tap', '--test-name-pattern=' + target, `tests/${file}.test.mjs`],
  { cwd: new URL('..', import.meta.url), timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8',
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, GTO2B_MUTANT: variant } });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.doesNotMatch(output, /GTO2B mutation anchor|SyntaxError|ERR_MODULE_NOT_FOUND/);
  assert.match(output, /not ok /); assert.ok(output.includes(target), output);
});
