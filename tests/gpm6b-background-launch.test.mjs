import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const mutations = {
  policy: ["const wording = await check(app, first?.title ?? '', undefined, method, first);", 'const wording = {};'],
  approval: ["if (answer !== true || given(app.id).no) fail('APP_DECLINED', declined(app));", ''],
  identity: ['identityKey(launchIdentity(app)) !== signature', 'false'],
  path: ['selector: approvedIdentity.path, launch: true', 'selector: params.selector, launch: true'],
  lease: ["const launchLease = leased('acquire', { appId: approvedIdentity.bundleId }, 'app');", "const launchLease = 'bypassed';"],
  generation: ['launchedThisTurn && driver.helperGeneration !== launchGeneration', 'false'],
  turn: ["if (input && launchStopped) fail('IDENTITY_UNVERIFIED', launchStopNotice, { launchLatched: true });", ''],
  'unrelated-latch': ['error.launchRelated === true', 'launchedThisTurn'],
};
const variant = process.env.GPM6B_MUTANT;
const hook = variant && registerHooks({ load(url, context, next) {
  const result = next(url, context);
  if (!url.endsWith('/mac-safety.mjs')) return result;
  const [before, after] = mutations[variant];
  assert.ok(String(result.source).includes(before), 'mutation anchor ' + variant);
  return { ...result, source: String(result.source).replace(before, after) };
} });
const { createMacSafety, loadMacAppPolicy, MAC_LAUNCH_NOTICE, MAC_LAUNCH_REFUSALS } = await import('../plugins/sleight/lib/mac-safety.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
hook?.deregister();

const identity = { bundleId: 'org.test.Editor', path: '/fixture/Editor.app',
  executablePath: '/fixture/Editor.app/Contents/MacOS/Editor', codeIdentifier: 'org.test.Editor',
  signingAuthority: 'developer-id', teamIdentifier: 'FIXTURE123', cdHash: 'a'.repeat(40) };
const window = { bundleId: identity.bundleId, app: 'Editor', windowId: '42', pid: 50, processStart: '100.25',
  title: 'Draft', bounds: { x: 0, y: 0, width: 400, height: 300 }, identityVerified: true,
  onScreen: true, minimized: false, fullScreen: false, secureInput: false, focusedSecureField: false, focusedTextInput: true };

async function fixture(t, options = {}) {
  const events = [], requests = [], cards = [];
  let started = false, readId = 0, posts = 0, helperGeneration = 1, state = structuredClone(window);
  let stoppedIdentity = { ...identity, ...options.identity };
  const app = () => ({ id: stoppedIdentity.bundleId, path: stoppedIdentity.path, name: options.name ?? 'Editor',
    running: started, pid: started ? 50 : null, processStart: started ? '100.25' : null,
    identity: { ...stoppedIdentity, ...started ? options.runningIdentity : {} } });
  const driver = { get helperGeneration() { return helperGeneration; }, ping: async () => ({ build: 'a'.repeat(64) }), async request(method, params) {
    requests.push({ method, params: structuredClone(params) });
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') {
      if (params.selector === 'Other') {
        if (options.otherError) throw Object.assign(Error('other app failure'), { code: options.otherError, delivery: 'not-sent' });
        return { app: { id: 'org.test.Other', name: 'Other', path: '/fixture/Other.app', running: true,
          pid: 75, processStart: '200.25' }, windows: [] };
      }
      if (params.launch) {
        events.push('launch');
        assert.equal(params.selector, stoppedIdentity.path, 'launch uses the approved path');
        assert.deepEqual(params.approvedIdentity, stoppedIdentity);
        if (options.launchError) throw Object.assign(Error(options.launchError), { code: options.launchError, delivery: 'not-sent', focusChanged: options.launchError === 'KEY_FOCUS_UNAVAILABLE', focusRestored: options.focusRestored === true });
        started = true; state.bundleId = stoppedIdentity.bundleId;
      }
      return { app: app(), windows: started ? [state] : [] };
    }
    if (method === 'verifyWindowIdentity') return { window: state };
    if (method === 'getAXState') { events.push('read'); return { window: state, readId: ++readId, text: 'Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 text field Name' }; }
    if (method === 'personState') return { token: 'test-person', personTookOver: false };
    if (method === 'typeText') { events.push('post'); posts++; return { window: state, delivery: 'sent-unverified' }; }
    assert.fail('unexpected method ' + method);
  } };
  const policy = options.policy ?? await loadMacAppPolicy({ executable: () => stoppedIdentity.executablePath });
  const safety = createMacSafety({ driver, policy: (...args) => { events.push('policy'); return policy(...args); },
    ancestry: () => [{ pid: 900, path: '/fixture/host' }], targetParents: () => [1],
    approve: card => { cards.push(card); events.push('approve'); return options.approved !== false; },
    inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire(_target, scope) { events.push('lease:' + scope); if (options.leaseRefused) throw Error('busy'); return scope; },
      renew() {}, release(keys) { events.push('release:' + (keys?.join(',') ?? 'all')); }, close() {} },
    permissions: { app: () => options.blocked ? 'blocked app' : undefined, page() {}, sitesLimited: () => false },
  });
  t.after(() => safety.close());
  safety.setPolicy({ checkPause() {}, beforeAction: async ({ args }) => ({ args }) });
  return { safety, events, requests, cards, restart: () => helperGeneration++, posts: () => posts, acquire: params => safety.request('getApp', { selector: 'Editor', ...params }),
    type: () => safety.request('typeText', { windowId: '42', processStart: '100.25', readId: Math.max(1, readId), args: ['fixture'] }),
    stopped(patch = {}) { started = false; stoppedIdentity = { ...stoppedIdentity, ...patch }; } };
}

test('stopped app policy and identity approval precede app lease, exact-path launch, PID policy, window lease and content', async t => {
  const h = await fixture(t);
  assert.equal((await h.acquire()).window.pid, 50);
  assert.deepEqual(h.cards[0].identity, identity); assert.equal(h.cards[0].path, identity.path);
  const order = h.events;
  for (const [a, b] of [['policy', 'approve'], ['approve', 'lease:app'], ['lease:app', 'launch'],
    ['launch', 'lease:window'], ['lease:window', 'read']]) assert.ok(order.indexOf(a) < order.indexOf(b), a + ' precedes ' + b);
  assert.ok(order.slice(order.indexOf('launch') + 1).includes('policy'));
  await h.type(); assert.equal(h.posts(), 1);
});
for (const code of ['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'DRIVER_PROTOCOL', 'NO_WINDOWS_AVAILABLE'])
test('unrelated app ' + code + ' does not latch or rename a launch failure', async t => {
  const h = await fixture(t, { otherError: code }); await h.acquire();
  await assert.rejects(h.safety.request('getApp', { selector: 'Other' }), error =>
    error.code === code && !Object.values(MAC_LAUNCH_REFUSALS).includes(error.message));
  await h.type(); assert.equal(h.posts(), 1);
});

for (const [name, options, code] of [
  ['terminal bundle', { identity: { bundleId: 'com.apple.Terminal' }, name: 'Terminal' }, 'FORBIDDEN_TARGET'],
  ['renamed terminal executable', { identity: { executablePath: '/fixture/Editor.app/Contents/MacOS/Terminal' } }, 'FORBIDDEN_TARGET'],
  ['renamed signed terminal', { identity: { codeIdentifier: 'com.apple.Terminal' } }, 'FORBIDDEN_TARGET'],
  ['password manager', { identity: { bundleId: 'com.apple.Passwords' } }, 'FORBIDDEN_TARGET'],
  ['declined app', { approved: false }, 'APP_DECLINED'],
  ['blocked app', { blocked: true }, 'APP_BLOCKED'],
  ['policy unavailable', { policy: () => undefined }, 'APP_POLICY_UNAVAILABLE'],
  ['lease owned elsewhere', { leaseRefused: true }, 'LEASE_REFUSED'],
  ['missing signature', { identity: { cdHash: '' } }, 'APP_POLICY_INVALID_METADATA'],
]) test(name + ' refuses before launch and content', async t => {
  const h = await fixture(t, options);
  await assert.rejects(h.acquire(), { code });
  assert.ok(!h.events.includes('launch')); assert.ok(!h.events.includes('read')); assert.equal(h.posts(), 0);
  if (['FORBIDDEN_TARGET', 'APP_BLOCKED', 'APP_POLICY_UNAVAILABLE', 'APP_POLICY_INVALID_METADATA'].includes(code)) assert.equal(h.cards.length, 0);
});

test('launch:false checks stopped policy without approval or launch', async t => {
  const h = await fixture(t);
  await assert.rejects(h.acquire({ launch: false }), { code: 'NO_WINDOWS_AVAILABLE' });
  assert.equal(h.cards.length, 0); assert.ok(!h.events.includes('launch'));
});

for (const [name, patch] of [
  ['bundle id', { bundleId: 'org.test.Other' }], ['same name elsewhere', { path: '/elsewhere/Editor.app' }],
  ['executable', { executablePath: '/fixture/Editor.app/Contents/MacOS/Replacement' }],
  ['code identifier', { codeIdentifier: 'org.test.Other' }], ['team', { teamIdentifier: 'OTHERTEAM1' }],
  ['cdhash', { cdHash: 'b'.repeat(40) }],
]) test('running ' + name + ' mismatch prevents acquisition', async t => {
  const h = await fixture(t, { runningIdentity: patch });
  // An inconsistent bundle or path fails launchIdentity before the signature comparison.
  const inconsistent = patch.bundleId !== undefined || patch.path !== undefined;
  await assert.rejects(h.acquire(), { delivery: 'not-sent',
    code: inconsistent ? 'IDENTITY_UNVERIFIED' : 'IDENTITY_CHANGED',
    message: inconsistent ? MAC_LAUNCH_NOTICE : MAC_LAUNCH_NOTICE + ' step=native-identity;' });
  assert.ok(!h.events.includes('read')); assert.equal(h.posts(), 0);
  await h.safety.reset();
  await assert.rejects(h.type(), { code: 'APP_NOT_ACQUIRED' });
});

for (const code of ['KEY_FOCUS_UNAVAILABLE', 'IDENTITY_CHANGED']) test(code + ' during launch leaves no acquired process', async t => {
  const h = await fixture(t, { launchError: code });
  await assert.rejects(h.acquire(), error => error.message === (code === 'KEY_FOCUS_UNAVAILABLE'
    ? MAC_LAUNCH_REFUSALS.activation : MAC_LAUNCH_NOTICE + ' step=native-identity;'));
  await h.safety.reset(); await assert.rejects(h.type(), { code: 'APP_NOT_ACQUIRED' });
  assert.equal(h.posts(), 0); assert.ok(!h.events.includes('read'));
});

test('session approval is bound to the stopped signature and path', async t => {
  const h = await fixture(t);
  await h.acquire(); h.stopped(); await h.acquire(); assert.equal(h.cards.length, 1);
  h.stopped({ cdHash: 'b'.repeat(40) }); await h.acquire(); assert.equal(h.cards.length, 2);
  h.stopped({ path: '/other/Editor.app', executablePath: '/other/Editor.app/Contents/MacOS/Editor' });
  await h.acquire(); assert.equal(h.cards.length, 3);
});

test('a failed launch does not block the next approved launch', async t => {
  const options = { launchError: 'IDENTITY_UNVERIFIED' }, h = await fixture(t, options);
  await assert.rejects(h.acquire(), { code: 'IDENTITY_UNVERIFIED' });
  delete options.launchError;
  await h.safety.reset();
  assert.equal((await h.acquire()).window.pid, 50);
  assert.equal(h.events.filter(event => event === 'launch').length, 2);
});
for (const code of ['NO_WINDOWS_AVAILABLE', 'LAUNCH_FAILED', 'DEADLINE_EXCEEDED'])
test('launch refusal names its real cause without latching unrelated input: ' + code, async t => {
  const h = await fixture(t, { launchError: code });
  await assert.rejects(h.acquire(), error => error.message === MAC_LAUNCH_REFUSALS[code]);
  await h.safety.reset();
  await assert.rejects(h.type(), { code: 'APP_NOT_ACQUIRED' });
  assert.equal(h.posts(), 0);
});

for (const focusRestored of [true, false]) test('launch reports the native restoration result: ' + focusRestored, async t => {
  const h = await fixture(t, { launchError: 'KEY_FOCUS_UNAVAILABLE', focusRestored });
  const notice = focusRestored ? MAC_LAUNCH_REFUSALS.restored : MAC_LAUNCH_REFUSALS.activation;
  await assert.rejects(h.acquire(), error => error.message === notice && error.focusRestored === focusRestored);
  await assert.rejects(h.type(), { code: 'APP_NOT_ACQUIRED' });
  assert.equal(h.posts(), 0);
});

test('OpenAI stopped apps reach the normal identity card and exact-path launch', async t => {
  const h = await fixture(t, { identity: { bundleId: 'com.openai.chat', codeIdentifier: 'com.openai.chat', teamIdentifier: '2DC432GLL2' }, name: 'ChatGPT' });
  const read = await h.acquire();
  assert.equal(read.window.bundleId, 'com.openai.chat');
  assert.equal(h.cards.length, 1);
  assert.ok(h.events.includes('launch'));
  await h.type(); assert.equal(h.posts(), 1);
});
