import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const variants = {
  identity: source => source.replace("checkCurrent(); verifyWindowIdentity(window, verified?.window, 'darwin');", 'checkCurrent();'),
  lease: source => source.replace("if (typeof bound.sourceLease?.path !== 'string' || !bound.sourceLease.path ||", "if (false && (typeof bound.sourceLease?.path !== 'string' || !bound.sourceLease.path ||")
    .replace("typeof bound.sourceLease?.token !== 'string' || !bound.sourceLease.token)", "typeof bound.sourceLease?.token !== 'string' || !bound.sourceLease.token))"),
  blocked: source => source.replace('const refusal = options.blocked?.(window.bundleId, args.app);', 'const refusal = undefined;'),
};
if (process.env.GPM7_MENUBAR_MUTANT) {
  const mutate = variants[process.env.GPM7_MENUBAR_MUTANT]; assert.ok(mutate);
  registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith('/menubar-via-driver.mjs')) return result;
    const source = String(result.source), changed = mutate(source); assert.notEqual(changed, source);
    return { ...result, source: changed };
  } });
}
const { createMenuBarViaDriver } = await import('../plugins/sleight/lib/mac-driver/menubar-via-driver.mjs');

const initial = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.TextEdit',
  app: 'TextEdit', title: 'Draft', identityVerified: true, onScreen: true,
  bounds: { x: 0, y: 0, width: 800, height: 600 } };
const lease = { path: '/fixture/lease', token: 'owned' };
function fixture(options = {}) {
  let bound = { source: structuredClone(initial), sourceLease: { ...lease } }, posts = 0;
  const calls = [], requests = [];
  const run = createMenuBarViaDriver({
    current: () => options.current?.(), bindings: async () => structuredClone(bound),
    driver: { async request(method, params) {
      calls.push(method);
      if (method === 'resolveApp') return { app: { id: initial.bundleId } };
      assert.equal(method, 'verifyWindowIdentity');
      assert.deepEqual(params, { windowId: '101', processStart: '100.25' });
      return { window: { ...structuredClone(initial), ...options.verified } };
    } },
    async run(script, request, wire) {
      assert.equal(script, 'menubar.js'); requests.push(request);
      if (options.beforeDispatch) options.beforeDispatch(bound);
      wire.beforeDispatch();
      posts++;
      return { ok: true };
    },
  });
  return { run: (approve = async () => true, opts = {}) => run({ app: 'TextEdit', op: 'open' }, approve,
    { appId: initial.bundleId, app: 'TextEdit' }, undefined, opts), calls, requests, posts: () => posts,
    bind: value => { bound = value; } };
}

test('status adapter reuses approval then verifies the parent binding before input', async () => {
  const f = fixture();
  await f.run(async key => { assert.deepEqual(key, ['menu_bar', 'TextEdit']); assert.deepEqual(f.calls, []); return true; });
  assert.deepEqual(f.calls, ['verifyWindowIdentity']);
  assert.deepEqual(f.requests[0].driverIdentity, initial);
  assert.deepEqual(f.requests[0].lease, lease);
  assert.equal(f.posts(), 1);
});

test('a declined status approval never verifies, posts or falls back', async () => {
  const f = fixture();
  const result = await f.run(async () => false);
  assert.equal(result.isError, true);
  assert.deepEqual(f.calls, []); assert.deepEqual(f.requests, []); assert.equal(f.posts(), 0);
});

for (const verified of [{ pid: 121 }, { processStart: 'restarted' }, { windowId: '102' }, { bundleId: 'com.other.App' }, { identityVerified: false }]) {
  test(`status identity change refuses before helper dispatch: ${JSON.stringify(verified)}`, async () => {
    const f = fixture({ verified });
    await assert.rejects(f.run(), /IDENTITY_CHANGED|IDENTITY_UNVERIFIED/);
    assert.deepEqual(f.requests, []); assert.equal(f.posts(), 0);
  });
}

test('status input requires a current parent lease', async () => {
  const f = fixture(); f.bind({ source: initial, sourceLease: { path: '', token: '' } });
  await assert.rejects(f.run(), { code: 'LEASE_REFUSED', delivery: 'not-sent' });
  assert.deepEqual(f.calls, []); assert.equal(f.posts(), 0);
});

test('revoked app permission refuses before verification and after queueing', async () => {
  const before = fixture();
  await assert.rejects(before.run(undefined, { blocked: () => 'App blocked.' }), /App blocked/);
  assert.deepEqual(before.calls, []); assert.equal(before.posts(), 0);
  let blocked = false;
  const during = fixture({ beforeDispatch: () => { blocked = true; } });
  await assert.rejects(during.run(undefined, { blocked: () => blocked && 'App blocked.' }), /App blocked/);
  assert.equal(during.posts(), 0);
});

test('an empty inventory binds the approved process, never a stale window or another bundle', async () => {
  const app = { name: 'Fixture', id: 'test.fixture', pid: 42, processStart: '1.2', running: true };
  const posts = [];
  const run = createMenuBarViaDriver({
    current() {}, bindings: () => assert.fail('no window to acquire'),
    driver: { request: async () => ({ app, windows: [] }) },
    run: async (_, request, options) => { options.beforeDispatch(); posts.push(request); return { ok: true }; },
  });
  const call = id => run({ app: app.name, op: 'choose', path: ['Tally'] }, (_, __, { grant }) => {
    grant.appId = id; return true;
  }, undefined, undefined, {});
  await call(app.id);
  assert.deepEqual(posts[0].boundProcess, { pid: app.pid, processStart: app.processStart });
  assert.equal(posts[0].appId, app.id);
  assert.equal(posts[0].driverIdentity, undefined);
  await assert.rejects(call('test.other'), { code: 'IDENTITY_CHANGED' });
  assert.equal(posts.length, 1);
});

test('a process-bound menu press cannot fall back to an unbound script', async () => {
  const { createMacDriverTools } = await import('../plugins/sleight/lib/mac-driver/tools.mjs');
  const tools = createMacDriverTools({
    driver: { ping: async () => ({ methods: ['ping'] }), request: () => assert.fail('unavailable helper') },
    fallback: () => assert.fail('lost the process proof'),
  });
  await assert.rejects(tools.run('menubar.js', { caller: 'menu_bar', op: 'open', app: 'Fixture',
    boundProcess: { pid: 42, processStart: '1.2' } }), { code: 'DRIVER_VERSION_MISMATCH', delivery: 'not-sent' });
});

test('app approval alone cannot authorize a status menu purchase', async () => {
  const app = { name: 'Fixture', id: 'test.fixture', pid: 42, processStart: '1.2', running: true };
  const posts = [];
  const run = createMenuBarViaDriver({ current() {}, driver: { request: async () => ({ app, windows: [] }) },
    run: async (_, request) => { posts.push(request.path); return { ok: true }; } });
  const choose = label => run({ app: app.name, op: 'choose', path: ['Shop', label] }, async () => true, undefined, undefined, {});
  for (const label of ['Buy now', 'Buy\nnow', 'Place order, Help: Tally', 'Buy now\n1 menu item Tally']) {
    const result = await choose(label);
    assert.equal(result.isError, true, label);
    assert.match(result.content[0].text, /PAYMENT_REQUIRED/);
  }
  await choose('Tally');
  assert.deepEqual(posts, [['Shop', 'Tally']]);
});
