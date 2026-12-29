import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { offlineDoctor } from './fixtures/preapproved-storage.mjs';
import { macDriverToolsMissing, prepareMacDriver } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { prepareNativeHelpers } from '../plugins/sleight/lib/direct-browser/host.mjs';
import { HELPER_REL, NODE_REL, REPL_REL, prepareGlideSetup, setup, startupPlan } from '../plugins/sleight/lib/setup.mjs';
import { doctor } from '../plugins/sleight/lib/launch.mjs';
import { runtimeDoctor } from '../plugins/sleight/lib/runtime-doctor.mjs';

const platform = 'darwin';
const forbidden = () => assert.fail('unexpected operation');
const notice = /using the ChatGPT engine.*install Xcode command-line tools for Glide.*SLEIGHT_RUNTIME=engine/i;
const empty = () => [];
const absent = () => false;
const present = () => true;
function bank(t) {
  const root = trackTemp(mkdtempSync(join(realpathSync(tmpdir()), 'sleight-hfb1-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function installation(t, server) {
  const root = bank(t), config = join(root, 'plugins/cache/openai-bundled/unified-computer-use/1.0');
  const script = fileURLToPath(new URL('fixtures/socket-engine.mjs', import.meta.url));
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: server ?? {
    command: process.execPath, args: [script], env: { CUA_REPL_NODE_REPL_PATH: script, SKY_CUA_SERVICE_PATH: script,
      SLEIGHT_TEST_ENGINE_LOG: join(root, 'engine.log') },
  } } }));
  return { CODEX_HOME: root, SLEIGHT_CHATGPT_APP: join(root, 'absent.app'), SLEIGHT_SURFACES: 'computer' };
}

test('automatic setup and the doctor share one decision, one notice and five engine groups', async t => {
  const env = installation(t);
  const checks = { ...offlineDoctor, platform, env, turbo: empty, codex: empty, cursor: empty, grok: empty,
    grokbot: empty, documentation: empty, forbiddenTargets: () => '0', liveRead: async () => ({ ok: true }),
    runtime: options => runtimeDoctor({ ...options, grantState: forbidden, compilerState: () => 'not found',
      buildState: () => ({ status: 'not compiled' }), rendererRecords: empty, lastProbe: empty, consentRecipe: empty }) };
  for (const duringSetup of [false, true]) {
    const lines = [], records = [];
    let probes = 0;
    const options = { ...checks, log: line => lines.push(line), toolsMissing: () =>
      macDriverToolsMissing({ cacheRoot: join(env.CODEX_HOME, 'empty'), tools: () => ++probes > 1, prebuilt: absent }) };
    const code = duringSetup ? await setup({ ...options, glide: forbidden, open: forbidden, execFile: forbidden,
      recordRuntime: name => records.push(name), doctor: args => doctor({ ...options, ...args }) }) : await doctor(options);
    assert.equal(code, 0, lines.join('\n'));
    assert.equal(probes, 1);
    assert.deepEqual(records, duringSetup ? ['engine'] : []);
    assert.equal(lines.filter(line => notice.test(line)).length, 1);
    assert.ok(lines.includes('selected  engine'));
    assert.equal(lines.filter(line => /^group +.*: ChatGPT engine/.test(line)).length, 5);
    assert.equal(env.SLEIGHT_RUNTIME, undefined);
  }
});

test('a standalone ChatGPT bundle qualifies without a Codex cache', { skip: process.platform !== 'darwin' }, async t => {
  const root = bank(t), app = join(root, 'ChatGPT.app');
  const env = { CODEX_HOME: root, SLEIGHT_CHATGPT_APP: app };
  const lines = [], calls = [];
  for (const file of [NODE_REL, REPL_REL, HELPER_REL + '/Contents/SharedSupport/Codex Computer Use Installer.app/Contents/MacOS/Codex Computer Use Installer']) {
    mkdirSync(join(app, file, '..'), { recursive: true });
    writeFileSync(join(app, file), '');
  }
  writeFileSync(join(app, 'Contents/Info.plist'), '<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>26.0</string></dict></plist>');
  const code = await setup({ platform, env, toolsMissing: present, glide: forbidden, log: line => lines.push(line),
    execFile: (_, args) => { calls.push(args[0]); return { stdout: 'OK installed' }; },
    open: () => calls.push('pane'), recordRuntime: name => calls.push(name),
    doctor: ({ setupPlan }) => { calls.push(setupPlan.reason); return 0; } });
  assert.equal(code, 0, lines.join('\n'));
  assert.deepEqual(calls, ['status', 'pane', 'pane', 'engine', 'missing-tools']);
  assert.equal(lines.filter(line => notice.test(line)).length, 1);
});

test('own and no-engine installations keep the missing-tools failure, engine skips Glide', async t => {
  const installed = installation(t);
  const own = { ...installed, SLEIGHT_RUNTIME: 'own' };
  const none = { ...installed, CODEX_HOME: bank(t) };
  for (const env of [own, none]) {
    const lines = [];
    const exit = await setup({ env, platform, toolsMissing: forbidden, log: line => lines.push(line),
      glide: options => prepareGlideSetup({ ...options, selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }), prepare: () => prepareMacDriver({ platform,
        cacheRoot: join(env.CODEX_HOME, 'empty'), tools: absent, prebuilt: absent, cached: absent, prepare: forbidden }), consent: forbidden, grants: forbidden }) });
    assert.equal(exit, 1);
    assert.match(lines.join('\n'), /APPLE_TOOLS_MISSING/);
    assert.doesNotMatch(lines.join('\n'), notice);
  }
  const engine = await startupPlan({ env: { ...installed, SLEIGHT_RUNTIME: 'engine' }, platform, toolsMissing: forbidden });
  assert.equal(engine.primary, 'engine');
  assert.equal(engine.notice, undefined);
  for (const server of [{ command: 'node', enabled: false }, { command: '/absent', args: ['/missing'] }]) {
    const plan = await startupPlan({ env: installation(t, server), platform, toolsMissing: present });
    assert.equal(plan.primary, 'own');
    assert.equal(plan.notice, undefined);
  }
});

test('tools, a valid release or a matching cached pair each keep Glide, even without grants', async t => {
  const env = installation(t), cacheRoot = join(env.CODEX_HOME, 'driver');
  const check = async options => {
    const lines = [];
    const unavailable = await macDriverToolsMissing({ cacheRoot, ...options });
    assert.equal(unavailable, false);
    const exit = await setup({ env, platform, toolsMissing: () => unavailable,
      log: line => lines.push(line), recordRuntime: selected => assert.equal(selected, 'own'),
      glide: args => prepareGlideSetup({ ...args, selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }), prepare: () => ({ status: 'ready' }), consent: () => ({ status: 'ready' }),
        grants: () => ({ accessibility: false, screenRecording: false }) }) });
    assert.equal(exit, 2);
    assert.match(lines.join('\n'), /Accessibility not granted.*Screen Recording not granted/);
    assert.doesNotMatch(lines.join('\n'), notice);
  };
  await check({ tools: present, prebuilt: forbidden, cached: forbidden });
  await check({ tools: absent, prebuilt: () => ({ validate() {} }), cached: forbidden });
  if (process.platform !== 'darwin') return; // Native cache publication is Mac-only.
  const options = { tools: absent, prebuilt: absent };
  assert.equal(await macDriverToolsMissing({ ...options, cacheRoot }), true);
  const built = await prepareMacDriver({ platform, cacheRoot, tools: present, prebuilt: absent,
    prepare: (args, selected) => prepareNativeHelpers({ ...args,
      compile: async ({ binary }) => writeFileSync(binary, 'offline bytes', { mode: 0o700 }) }, selected) });
  assert.equal(built.status, 'ready');
  await check(options);
  writeFileSync(built.binary, 'changed');
  assert.equal(await macDriverToolsMissing({ ...options, cacheRoot }), true);
});

// Exercise the launcher, engine relay, internal turn traffic and wire output against a Node fixture.
for (const override of [false, true]) test('first visible tool reply, engine override ' + override, { timeout: 20000 }, async t => {
  const env = installation(t), root = env.CODEX_HOME;
  const childEnv = { ...process.env, ...env, HOME: root, SLEIGHT_HAND: '0', SLEIGHT_TURBO: '0' };
  if (override) childEnv.SLEIGHT_RUNTIME = 'engine';
  else delete childEnv.SLEIGHT_RUNTIME;
  const source = `
    import { isolateUser } from './tests/fixtures/isolated-user.mjs';
    isolateUser(process.env.HOME);
    const { run } = await import('./plugins/sleight/lib/launch.mjs');
    const { emptyApprovalStorage } = await import('./tests/fixtures/preapproved-storage.mjs');
    let checks = 0;
    await run({ platform: 'darwin', toolsMissing: () => ++checks === 1,
      approvalStorage: emptyApprovalStorage, sweepClipboard() {}, recoverClipboard() {},
      leaseDirectory: process.env.HOME + '/leases', runRetentionOptions: { root: process.env.HOME + '/runs' },
      healthHelperFactory: () => ({ close() {}, keyboardTaps: () => [] }),
      ownRuntimeOptions: { driverOptions: { prepare: async () => { throw Error('unexpected Glide'); } } } });
    process.on('exit', () => console.error('checks=' + checks));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], { env: childEnv });
  const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const request = async (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (;;) {
      const { done, value } = await replies.next();
      assert.ok(!done, stderr);
      const message = JSON.parse(value);
      if (message.id === id) return message;
    }
  };
  try {
    const init = await request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: 'fixture', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'offline fixture');
    assert.doesNotMatch(JSON.stringify(await request(2, 'tools/list', {})), notice);
    assert.doesNotMatch(JSON.stringify(await request(3, 'tools/call', { name: 'turn_ended', arguments: {} })), notice);
    for (const id of [4, 5]) {
      const response = await request(id, 'tools/call', { name: 'js', arguments: { code: 'nodeRepl.write(42)' } });
      const content = response.result.content;
      assert.ok(content.some(item => item.text === '42'));
      assert.equal(content.filter(item => notice.test(item.text)).length, !override && id === 4 ? 1 : 0);
      assert.doesNotMatch(JSON.stringify(content), /## Glide engine/);
    }
  } finally {
    child.stdin.end();
    assert.equal(await closed, 0, stderr);
  }
  assert.match(stderr, override ? /checks=0/ : /checks=1/);
});
