import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { createMacSafety, loadMacAppPolicy } from '../plugins/sleight/lib/mac-safety.mjs';
import { createMacDriverClient, DRIVER_PROTOCOL } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

// Real client framing, validation, handshake and parent policy; the provider is
// an inert stream peer. This fixture never starts a helper or consults macOS.
async function fixture(t, name, bundleId, { approve = () => true, allowForbidden, window: patch, host = false, pathHost = false, team = '2DC432GLL2' } = {}) {
  const calls = [], cards = [], build = 'a'.repeat(64);
  const path = `/Fixtures/${name}.app`;
  const identity = { bundleId, path, executablePath: path + '/Contents/MacOS/' + name,
    codeIdentifier: bundleId, signingAuthority: 'developer-id', teamIdentifier: team, cdHash: 'a'.repeat(40) };
  const window = { windowId: '42', pid: 321, processStart: '1.25', bundleId, app: name,
    title: 'Draft', identityVerified: true, onScreen: true, minimized: false,
    secureInput: false, focusedSecureField: false, focusedTextInput: true,
    bounds: { x: 0, y: 0, width: 400, height: 300 }, ...patch };
  let readId = 0;
  const driver = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build,
    spawn() {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, encoding, done) {
        const request = JSON.parse(bytes.toString()); calls.push(request); done();
        let result;
        const method = request.method;
        if (method === 'ping') result = { protocol: DRIVER_PROTOCOL, apiVersion: 2, build,
          platform: 'darwin', healthy: true, methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState'] };
        else if (method === 'inputGateState') result = { enabled: true };
        else if (method === 'resolveApp') result = { app: { id: bundleId, name, pid: window.pid,
          processStart: window.processStart, running: true, path, ...request.params.inspectGrant ? { identity } : {} }, windows: [window] };
        else if (method === 'verifyWindowIdentity') result = { window };
        else if (method === 'getAXState') result = { window, readId: ++readId, truncated: false,
          text: `Window: "${window.title}", App: ${name}.\n0 standard window Draft\n\t1 text field (focused) <redacted>` };
        else if (method === 'personState') result = { token: 'fixture', personTookOver: false };
        else {
          assert.equal(method, 'typeText');
          result = { window, delivery: 'sent-unverified', retry: 'read-first' };
        }
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: DRIVER_PROTOCOL, platform: 'darwin',
          nonce: request.nonce, id: request.id, ok: true, result }) + '\n'));
      } });
      child.kill = signal => { queueMicrotask(() => child.emit('close', null, signal)); return true; };
      return child;
    },
  }) });
  t.after(() => driver.close());
  const safety = createMacSafety({ driver, allowForbidden, inputRegistrar: await prepareMacInputRegistrar(driver, build),
    policy: await loadMacAppPolicy({ executable: () => `/Fixtures/${name}.app/Contents/MacOS/${name}` }),
    ancestry: () => [{ pid: 999, path: pathHost ? path + '/Contents/Helpers/Agent.app/Contents/MacOS/Agent' : '/Fixtures/Host', ...pathHost ? { bundleId: 'org.fixture.agent-helper' } : {}, ...host ? { bundleId } : {} }],
    targetParents: () => [1], ownHostPid: () => false, diagnostics() {},
    approve: card => { cards.push(card); return approve(card); },
    lease: { acquire: () => 'fixture', renew() {}, release() {}, close() {} },
    permissions: { app() {}, page() {}, sitesLimited: () => false },
  });
  t.after(() => safety.close());
  safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  return { safety, cards, calls, window,
    acquire: () => safety.request('getApp', { selector: name }),
    type: read => safety.request('typeText', { windowId: window.windowId, processStart: window.processStart,
      readId: read.readId, args: ['fixture text'] }) };
}

for (const [name, bundleId] of [['ChatGPT', 'com.openai.chat'], ['Codex', 'com.openai.codex'],
  ['Claude', 'com.anthropic.claudefordesktop'], ['Cursor', 'com.todesktop.230313mzl4w4u92'],
  ['Antigravity', 'com.google.antigravity'], ['OpenCode', 'ai.opencode.desktop'], ['T3 Code', 'com.t3tools.t3code'],
  ['ZCode', 'dev.zcode.app'], ['Atlas', 'com.openai.atlas'], ['Codex Beta', 'com.openai.codex.beta'], ['ChatGPT Beta', 'com.openai.chat.beta'], ['Atlas Beta', 'com.openai.atlas.beta']]) {
  test(`GTO2 ${name} waits for its Glide card and accepts input after Allow`, async t => {
    let allow, shown;
    const cardShown = new Promise(resolve => { shown = resolve; });
    const answer = new Promise(resolve => { allow = resolve; });
    const f = await fixture(t, name, bundleId, { approve: () => { shown(); return answer; } });
    const pending = f.acquire(); await cardShown;
    assert.equal(f.cards.length, 1); assert.equal(f.cards[0].app, bundleId);
    assert.equal(f.cards[0].name, name); assert.equal(f.cards[0].riskLevel, 'high');
    assert.equal(f.cards[0].warning, undefined);
    assert.equal(f.calls.filter(row => ['getAXState', 'typeText'].includes(row.method)).length, 0);
    allow(true);
    const read = await pending;
    assert.match(read.text, /standard window Draft/);
    assert.equal((await f.type(read)).delivery, 'sent-unverified');
    assert.equal(f.calls.filter(row => row.method === 'typeText').length, 1);
    assert.equal(f.cards.length, 1);
  });
  test(`GTO2 ${name} Decline refuses content and input`, async t => {
    const f = await fixture(t, name, bundleId, { approve: () => false });
    await assert.rejects(f.acquire(), { code: 'APP_DECLINED' });
    await assert.rejects(f.acquire(), { code: 'APP_DECLINED' });
    assert.equal(f.cards.length, 1);
    assert.equal(f.calls.filter(row => ['getAXState', 'typeText'].includes(row.method)).length, 0);
  });
}

for (const [name, bundleId] of [['Terminal', 'com.apple.Terminal'], ['iTerm2', 'com.googlecode.iterm2'],
  ['Ghostty', 'com.mitchellh.ghostty'], ['Warp', 'dev.warp.Warp-Stable'], ['WezTerm', 'com.github.wez.wezterm'],
  ['kitty', 'net.kovidgoyal.kitty'], ['Alacritty', 'org.alacritty'], ['Hyper', 'co.zeit.hyper'], ['Tabby', 'org.tabby'],
  ['kitty', 'test.renamed']]) {
  test(`Glide requires opt-in and one card for ${bundleId} even as the launching host`, async t => {
    for (const enabled of [false, true]) {
      const f = await fixture(t, name, bundleId, { window: { title: 'Profiles' }, host: true,
        allowForbidden: terminal => terminal && enabled });
      if (enabled) {
        await f.acquire();
        assert.equal(f.cards.length, 1);
        assert.match(f.cards[0].warning, /run commands/);
      } else {
        await assert.rejects(f.acquire(), { code: 'FORBIDDEN_TARGET' });
        assert.equal(f.cards.length, 0);
        assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
      }
    }
  });
}

test('GTO2 Glide refuses Terminal before approval', async t => {
  const f = await fixture(t, 'Terminal', 'com.apple.Terminal');
  await assert.rejects(f.acquire(), { code: 'FORBIDDEN_TARGET' });
  assert.equal(f.cards.length, 0);
  assert.equal(f.calls.filter(row => ['getAXState', 'typeText'].includes(row.method)).length, 0);
});

for (const options of [{ window: { title: 'Settings' } }, { host: true }, { pathHost: true }])
  test(`GTO2 ordinary host approval ${JSON.stringify(options)}`, async t => {
    const f = await fixture(t, 'ChatGPT', 'com.openai.chat', options);
    await f.acquire();
    assert.equal(f.cards.length, 1);
    assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 1);
  });

for (const [label, patch, code] of [['secure input', { secureInput: true }, 'SECURE_INPUT_ACTIVE'],
  ['secure field', { focusedSecureField: true }, 'SECURE_FIELD']]) {
  test(`GTO2 OpenAI ${label} refuses input after Allow`, async t => {
    const f = await fixture(t, 'Codex', 'com.openai.codex', { window: patch });
    const read = await f.acquire();
    await assert.rejects(f.type(read), { code });
    assert.equal(f.cards.length, 1);
    assert.equal(f.calls.filter(row => row.method === 'typeText').length, 0);
  });
}

test('GTO2 detects a broken variant that also admits terminals', () => {
  const hook = `import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      const loaded = next(url, context);
      const changes = [
        ['mac-safety.mjs', 'if (terminalSelector(params.selector))', 'if (false)'],
        ['app-policy.mjs', 'const category = classify(id, executableName);', 'const category = null;'],
        ['mac-safety.mjs', 'if (forbidden && !lifted)', 'if (false)'],
      ];
      let source;
      for (const [file, from, to] of changes) if (url.endsWith('/plugins/sleight/lib/' + file)) {
        source ??= String(loaded.source);
        if (source.split(from).length !== 2) throw Error('GTO2_MUTATION_NOT_APPLIED');
        source = source.replace(from, to);
      }
      return source === undefined ? loaded : { ...loaded, source };
    } });`;
  const target = 'GTO2 Glide refuses Terminal before approval';
  const child = spawnSync(process.execPath, ['--import', 'data:text/javascript;base64,' + Buffer.from(hook).toString('base64'),
    '--test', '--test-reporter=tap', '--test-name-pattern=^' + target + '$', 'tests/glide-openai-apps.test.mjs'],
  { timeout: 20000, killSignal: 'SIGKILL', encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  const output = child.stdout + child.stderr;
  assert.equal(child.status, 1, output);
  assert.doesNotMatch(output, /GTO2_MUTATION_NOT_APPLIED|SyntaxError|ERR_MODULE_NOT_FOUND/);
  assert.ok(output.includes('not ok 1 - ' + target), output);
  assert.match(output, /Missing expected rejection/);
});
