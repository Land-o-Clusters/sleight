import { slots } from './fixtures/row-addresses.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
if (process.env.GPM7B_HANDOFF_MUTANT) {
  assert.equal(process.env.GPM7B_HANDOFF_MUTANT, 'lease');
  registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith('/runtime-select.mjs')) return result;
    const source = String(result.source), before = 'inputLease: lease, closeInputLease: false,';
    assert.ok(source.includes(before));
    return { ...result, source: source.replace(before, 'inputLease: undefined, closeInputLease: false,') };
  } });
}
const { parityRuntime, plain, settle } = await import('./fixtures/gpm7-runtime.mjs');
const { localToolDefinitions } = await import('../plugins/sleight/lib/launch.mjs');
const { fixture: cellFixture } = await import('./fixtures/gls2-runtime.mjs');
const { nativeToolsClient, nativeToolsSkip, localInputFixture, prepareNativeToolsFixture } = await import('./fixtures/mac-driver-tools.mjs');

const { prepareOwnRuntimeHost, runOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');

function witnessed(t, tree = {}, name = 'Fixture', options = {}) {
  prepareNativeToolsFixture();
  const { args, fixture } = localInputFixture();
  Object.assign(fixture.apps[0], { name, tree });
  if (options.windows) fixture.spaceInventory.windows = options.windows;
  const client = nativeToolsClient({ ...fixture.spaceInventory, ...options, witness: true,
    localTools: { ...fixture, menuState: { selected: true, open: false }, afterEscape: false } });
  t.after(() => client.close());
  return { args, run: (script, payload) => client.request('localTool', { args: [script, payload] }) };
}

test('the listening helper uses the status window for a choice and returns the app-menu hint without an icon', { skip: nativeToolsSkip }, async t => {
  const menu = { AXRole: 'AXMenu', AXChildren: [{ AXTitle: 'Tally' }] };
  const icon = witnessed(t, { AXExtrasMenuBar: { AXChildren: [{ AXChildren: [menu] }] } });
  const choose = { ...icon.args, caller: 'menu_bar', app: 'Fixture', op: 'choose', path: ['Tally'] };
  assert.deepEqual((await icon.run('menubar.js', choose)).chose, ['Tally']);
  const plain = witnessed(t);
  assert.match((await plain.run('menubar.js', { ...choose, op: 'open' })).error, /use js/);
});

test('a stuck-menu Escape uses its own leased window with the witness listening', { skip: nativeToolsSkip }, async t => {
  const helper = witnessed(t);
  const reply = await helper.run('stuck-escape.js', { ...helper.args, op: 'send',
    quietSeconds: 0.5, waitSeconds: 1, resultAt: Date.now() });
  assert.equal(reply.posted, true, JSON.stringify(reply));
  assert.equal(reply.released, true);
});

async function processRuntime(t, native, app, bundleId, pid, processStart) {
  const stops = [];
  let interrupt = false, click, active, cancelled;
  const runtime = await parityRuntime(t, {
    // Hold the second press on the wire. Stop must cancel that same request before the fixture acts.
    control(frame, child) {
      if (interrupt && frame.method === 'localTool' && !frame.control) {
        active = frame;
        queueMicrotask(click);
        return true;
      }
      if (frame.control !== 'stop' || !active || frame.call !== active.id) return false;
      cancelled = active.params.args[1].op;
      const { protocol, platform, nonce, id } = active;
      queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol, platform, nonce, id, ok: false,
        error: { code: 'USER_STOPPED', message: 'stopped', unhealthy: false, next: 'stop-tell-user',
          delivery: 'not-sent', retry: 'safe' } }) + '\n'));
      return true;
    },
    launch: async ({ ownRuntimeOptions }) => runOwnRuntime({ ...ownRuntimeOptions, ...await prepareOwnRuntimeHost(ownRuntimeOptions) }),
    relayOptions: { runtimeHandClient: { enabled: false,
      beginGlideStop(target, stop) { stops.push(target); click = stop; return () => {}; }, close() {} } },
    nativeRequest(method, params) {
      if (method === 'resolveApp') return { app: { name: app, id: bundleId, running: true,
        path: '/Applications/' + app + '.app', pid, processStart }, windows: [] };
      if (method === 'localTool') return native.run(...params.args);
    },
  });
  return { runtime, stops, async interrupt(name, args, op) {
    interrupt = true;
    const { result } = await runtime.call(name, args);
    assert.equal(result.isError, true);
    assert.equal(cancelled, op);
    assert.equal(stops.length, 2);
    assert.equal(runtime.calls.filter(row => row.params?.args?.[1]?.op === op).length, 1);
  } };
}

test('notification press binds Stop to the banner process and checks that process at delivery', { skip: nativeToolsSkip }, async t => {
  const app = 'NotificationCenter', bundleId = 'com.apple.notificationcenterui', pid = 42, processStart = 'fixture-start';
  const banner = { actions: ['Name:Close\nTarget:1'], AXChildren: [{ AXRole: 'AXStaticText', AXValue: 'Test' }] };
  const tree = { AXWindows: [{ AXChildren: [banner] }] };
  const native = witnessed(t, tree, app);
  const { runtime, stops, interrupt } = await processRuntime(t, native, app, bundleId, pid, processStart);
  assert.match(plain((await runtime.call('notifications', { op: 'list' })).result), /Close/);
  assert.equal(stops.length, 0);
  const args = { op: 'press', banner: 0, button: 'Close' };
  const { result } = await runtime.call('notifications', args);
  assert.notEqual(result.isError, true, plain(result));
  assert.match(plain(result), /Close/);
  assert.deepEqual(stops, [{ bundleId, pid, processStart }]);
  const [script, payload] = runtime.calls.filter(row => row.method === 'localTool').at(-1).params.args;
  assert.deepEqual(payload.boundProcess, { pid, processStart });
  const changed = await native.run(script, { ...payload, boundProcess: { pid, processStart: 'another' } });
  assert.match(changed.error, /process changed/);
  assert.equal(runtime.calls.find(row => row.method === 'resolveApp').params.selector, bundleId);
  await interrupt('notifications', args, 'notify-press');
});

test('close tells the person how to dismiss a popover when the witness rules out a pointer click', { skip: nativeToolsSkip }, async t => {
  const helper = witnessed(t, { AXExtrasMenuBar: { AXChildren: [{}] }, AXWindows: [{ AXSubrole: 'AXPopover' }] });
  const reply = await helper.run('menubar.js', { ...helper.args, caller: 'menu_bar', app: 'Fixture', op: 'close' });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /may still be open.*click.*icon.*beside/i);
});

test('the listening helper only presses the same listed banner in the same session', { skip: nativeToolsSkip }, async t => {
  const name = 'NotificationCenter', pid = 42, processStart = 'fixture-start';
  const banner = { key: 'mail', actions: ['Name:Close\nTarget:1'], AXChildren: [{ AXRole: 'AXStaticText', AXValue: 'Mail' }] };
  const tree = node => ({ AXWindows: [{ AXChildren: [node] }] });
  const args = { caller: 'notifications', op: 'notify-press', banner: 0, button: 'Close', boundProcess: { pid, processStart } };
  for (const [reason, listed, start] of [
    ['node', { ...banner, key: 'calendar' }], ['texts', { ...banner, AXChildren: [{ AXRole: 'AXStaticText', AXValue: 'Calendar' }] }],
    ['actions', { ...banner, actions: ['Name:Close\nTarget:2'] }], ['process', banner, 'old-start'], ['new session'],
  ]) await t.test(reason, async t => {
    const helper = witnessed(t, tree(banner), name, { listedApp: listed && { name, pid, processStart: start ?? processStart, tree: tree(listed) } });
    const reply = await helper.run('menubar.js', args);
    assert.equal(reply.ok, false, reason + ' ' + JSON.stringify(reply));
    assert.match(reply.error, /nothing was sent.*list/i);
    assert.equal((await helper.run('menubar.js', { caller: 'notifications', op: 'notifications' })).banners.length, 1);
    assert.equal((await helper.run('menubar.js', args)).pressed, 'Close');
  });
});

test('Glide never presses a dialog button by a popover number or says that the dialog is a popover', { skip: nativeToolsSkip }, async t => {
  const dialog = { AXSubrole: 'AXDialog', AXChildren: [{ AXRole: 'AXButton', AXTitle: 'Delete' }] };
  const helper = witnessed(t, { AXExtrasMenuBar: { AXChildren: [{}] }, AXWindows: [dialog] });
  const args = { ...helper.args, caller: 'menu_bar', app: 'Fixture' };
  const press = await helper.run('menubar.js', { ...args, op: 'press', element: 0 });
  assert.equal(press.ok, false, JSON.stringify(press));
  assert.match(press.error, /Glide.*press.*js.*click.*icon/i);
  const close = await helper.run('menubar.js', { ...args, op: 'close' });
  assert.match(JSON.stringify(close), /popover may still be open/i);
  assert.doesNotMatch(JSON.stringify(close), /popover is still open/i);
  const { runtime } = await processRuntime(t, helper, 'Fixture', 'org.test.fixture', 42, 'fixture-start');
  const { result } = await runtime.call('menu_bar', { op: 'press', app: 'Fixture', element: 0 });
  assert.equal(result.isError, true);
  assert.match(plain(result), /Glide.*press.*js.*click.*icon/i);
  assert.equal(runtime.calls.some(row => ['getAXState', 'localTool'].includes(row.method)), false);
});

test('a recent touch pauses a listening status call and resumes on its verified window', { skip: nativeToolsSkip }, async t => {
  const menu = { AXRole: 'AXMenu', AXChildren: [{ AXTitle: 'Tally' }] };
  const helper = witnessed(t, { AXExtrasMenuBar: { AXChildren: [{ AXChildren: [menu] }] } }, 'Fixture', { recentTouch: true });
  const at = performance.now();
  const reply = await helper.run('menubar.js', { ...helper.args, caller: 'menu_bar', app: 'Fixture', op: 'choose', path: ['Tally'] });
  assert.deepEqual(reply.chose, ['Tally']);
  assert.ok(performance.now() - at >= 350, 'waited for the half-second quiet interval');
});

test('a clipboard refusal keeps its own explanation when choosing a menu item', async t => {
  const f = await parityRuntime(t);
  for (const label of ['Copy', 'Paste']) {
    const { result } = await f.call('menu_bar', { op: 'choose', app: 'TextEdit', path: [label] });
    assert.equal(result.isError, true);
    assert.match(plain(result), /clipboard/i);
    assert.doesNotMatch(plain(result), /Glide can't open|use js/i);
  }
  assert.equal(f.calls.some(row => row.method === 'localTool'), false);
});

test('Glide advertises only the drag forms its planner accepts', async t => {
  const { glideNumberDragInvocation } = await import('../plugins/sleight/lib/mac-driver/number-drag.mjs');
  const f = await parityRuntime(t);
  const drag = (await f.request('tools/list')).result.tools.find(tool => tool.name === 'drag');
  const engine = localToolDefinitions({}).find(tool => tool.name === 'drag');
  const size = tool => Buffer.byteLength(JSON.stringify(tool));
  t.diagnostic(`Drag schema and description, bytes: engine ${size(engine)}, Glide ${size(drag)}`);
  assert.deepEqual(Object.keys(drag.inputSchema.properties).sort(), ['app', 'from', 'reorder', 'to', 'toWindowId', 'windowId']);
  assert.equal(drag.inputSchema.properties.reorder.type, 'boolean');
  assert.ok(!('reorder' in engine.inputSchema.properties));
  assert.match(drag.description, /web list.*reorder:true.*Chromium/);
  assert.doesNotMatch(drag.inputSchema.properties.app.description, /path/i);
  assert.doesNotMatch(drag.description, /foreground|fallback/i);
  assert.match(drag.description, /app\.drag/);
  const app = 'Fixture', windows = ['1', '2'].map(windowId => ({ app, bundleId: 'org.test.Fixture', windowId, pid: 42, processStart: '1.2' }));
  for (const [from, to] of [[1, 2], [[1, 2], [3, 4]]])
    assert.match(glideNumberDragInvocation({ app, windowId: 1, from, to }, windows), /\.drag\(/);
  for (const toWindowId of [undefined, 2])
    assert.equal(glideNumberDragInvocation({ app, windowId: 1, toWindowId, from: 'the current text selection', to: 'end of line 2' }, windows), null);
});

test('a menu that Glide cannot open explains what may have happened and what to do next', { skip: nativeToolsSkip }, async t => {
  const helper = witnessed(t, { AXExtrasMenuBar: { AXChildren: [{}] } });
  const f = await parityRuntime(t, { async nativeError(method, params) {
    if (method !== 'localTool') return;
    const [script, args] = params.args;
    // A real listening helper rules out the pointer fallback. The menu case replays the cloud Mac's gate reply.
    try { await helper.run(script, { ...args, ...helper.args, app: 'Fixture' }); }
    catch (error) {
      const code = args.op === 'choose' ? 'TARGET_CHANGED' : error.code;
      const { DRIVER_CODES } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
      return { code, message: code, unhealthy: false, delivery: 'unknown', retry: 'read-first', next: DRIVER_CODES[code].next };
    }
  } });
  for (const args of [{ op: 'open' }, { op: 'choose', path: ['Tally'] }]) {
    const { result } = await f.call('menu_bar', { app: 'TextEdit', ...args });
    assert.equal(result.isError, true);
    assert.match(plain(result), args.op === 'open' ? /Glide can't open.*menu.*may have opened.*js.*click.*icon/i
      : /choice.*unconfirmed.*do not repeat/i);
    assert.match(plain(result), args.op === 'open' ? /ACTION_UNSUPPORTED/ : /TARGET_CHANGED/);
  }
});

test('windowless status input binds Stop to the process and rechecks inventory at delivery', { skip: nativeToolsSkip }, async t => {
  const app = 'Fixture', bundleId = 'org.test.fixture', pid = 42, processStart = 'fixture-start';
  const menu = { AXRole: 'AXMenu', AXChildren: [{ AXTitle: 'Tally' }] };
  const tree = { AXExtrasMenuBar: { AXChildren: [{ AXChildren: [menu] }] } };
  const helper = witnessed(t, tree, app, { windows: [] });
  const { runtime, stops, interrupt } = await processRuntime(t, helper, app, bundleId, pid, processStart);
  const args = { op: 'open', app };
  const { result } = await runtime.call('menu_bar', args);
  assert.notEqual(result.isError, true, plain(result));
  assert.match(plain(result), /Tally/);
  assert.deepEqual(stops, [{ bundleId, pid, processStart }]);
  const [script, payload] = runtime.calls.find(row => row.method === 'localTool').params.args;
  assert.deepEqual(payload.boundProcess, { pid, processStart });
  const stale = await helper.run(script, { ...payload, boundProcess: { pid, processStart: 'previous' } });
  assert.match(stale.error, /process changed/);
  const appeared = await witnessed(t, tree).run(script, payload);
  assert.match(appeared.error, /window changed/);
  await interrupt('menu_bar', args, 'open');
});

test('Glide advertises the existing status and notifications schemas', async t => {
  const f = await parityRuntime(t);
  const tools = (await f.request('tools/list')).result.tools;
  for (const name of ['menu_bar', 'notifications']) {
    const expected = localToolDefinitions({}).find(tool => tool.name === name);
    const actual = tools.find(tool => tool.name === name);
    assert.ok(actual, name);
    if (name === 'menu_bar') {
      t.diagnostic(`Menu schema and description, bytes: ${Buffer.byteLength(JSON.stringify(actual))}`);
      assert.match(actual.description, /open.*menu.*choose.*path.*close.*popover/i);
    } else assert.equal(actual.description, expected.description);
    assert.deepEqual(actual.inputSchema, expected.inputSchema);
  }
  assert.equal(tools.some(tool => tool.name === 'app_handoff'), true, 'production shares the runtime input lease');
  assert.equal(tools.some(tool => tool.name === 'hover'), false, 'legacy hover activates the app');
  const added = tools.filter(tool => ['menu_bar', 'notifications', 'app_handoff'].includes(tool.name));
  t.diagnostic(`Added catalog bytes=${Buffer.byteLength(JSON.stringify(added))}; description bytes=${added.reduce((sum, tool) => sum + Buffer.byteLength(tool.description), 0)}`);
});

test('advertised status and notifications reads reach the shared native adapter through the real client', async t => {
  const f = await parityRuntime(t);
  f.patch({ app: 'NotificationCenter', bundleId: 'com.apple.notificationcenterui' });
  for (const [name, op, nativeOp] of [['menu_bar', 'apps', 'apps'], ['notifications', 'list', 'notifications']]) {
    const result = await f.call(name, { op });
    assert.notEqual(result.result.isError, true, plain(result.result));
    const last = f.calls.filter(row => row.method === 'localTool').at(-1);
    assert.equal(last.params.args[0], 'menubar.js');
    assert.equal(last.params.args[1].caller, name);
    assert.equal(last.params.args[1].op, nativeOp);
  }
});

test('status input carries the acquired parent identity and lease through the real client', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t);
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const result = await f.call('menu_bar', { op: 'open', app: 'TextEdit' });
  assert.notEqual(result.result.isError, true, plain(result.result));
  const request = f.calls.filter(row => row.method === 'localTool').at(-1);
  assert.equal(request.params.args[0], 'menubar.js');
  const payload = request.params.args[1];
  assert.equal(payload.driverIdentity.bundleId, 'com.apple.TextEdit');
  assert.equal(payload.driverIdentity.windowId, '101');
  assert.equal(payload.driverIdentity.processStart, '100.25');
  assert.ok(payload.lease.token);
  assert.ok(payload.lease.path);
});

test('status input reads and binds a window first, and refuses before the helper when it can get none', async t => {
  const open = f => f.call('menu_bar', { op: 'open', app: 'TextEdit' }), helper = f => f.calls.filter(row => row.method === 'localTool');
  const f = await parityRuntime(t);
  await open(f);
  assert.equal(helper(f).length, 1);
  const { driverIdentity, lease } = helper(f)[0].params.args[1];
  assert.equal(driverIdentity.bundleId, 'com.apple.TextEdit'); assert.ok(driverIdentity.windowId && driverIdentity.processStart && lease.token);
  // An app that lives only in the menu bar has no window to bind.
  const none = await parityRuntime(t, { nativeRequest(method) {
    if (method === 'getAXState') throw Object.assign(Error('NO_WINDOWS_AVAILABLE'), { code: 'NO_WINDOWS_AVAILABLE' });
  } });
  const result = await open(none);
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(helper(none).length, 0);
});

test('production shared-lease handoff waits for authenticated Continue and rereads a replacement window', { skip: replWorkerSkip }, async t => {
  const cards = [], authenticated = new WeakSet();
  const ui = { authenticate: event => authenticated.delete(event), dismiss() {}, close() {},
    present(id, data, choices, deliver) { cards.push({ id, data, choices, deliver }); } };
  const f = await parityRuntime(t, { relayOptions: { handoffUi: async () => ui } });
  const first = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(first.result.isError, false, plain(first.result));
  let early;
  const pending = f.call('app_handoff'); pending.then(value => { early = value; });
  for (let i = 0; !cards.length && i < 100; i++) await settle();
  assert.equal(cards.length, 1, JSON.stringify(early));
  const before = f.calls.length;
  const blocked = await f.call('js', { code: 'await app.getAXState();' });
  assert.equal(blocked.result.isError, true);
  assert.match(plain(blocked.result), /handoff.*pending/i);
  assert.equal(f.calls.length, before);
  const card = cards[0];
  card.deliver({ id: card.id, choice: 'continue' }); await settle();
  assert.equal(f.calls.length, before, 'posted Continue grants nothing');
  f.patch({ windowId: '102', title: 'Signed in' });
  const event = { id: card.id, choice: 'continue' }; authenticated.add(event); card.deliver(event);
  const resumed = await pending;
  assert.equal(resumed.result.isError, false, plain(resumed.result));
  assert.match(plain(resumed.result), /Signed in/);
  assert.match(plain(resumed.result), /Sign-in is unverified/);
  const reads = f.calls.filter(row => row.method === 'getAXState');
  assert.equal(reads.length, 2);
  assert.equal(reads[0].params.windowId, '101');
  assert.equal(reads[1].params.windowId, '102');
  assert.equal(reads[1].params.args[0].lease.bundleId, 'com.apple.TextEdit');
  assert.ok(reads[1].params.args[0].lease.token);
});

test('handoff without a confirmed native read refuses before opening a card', async t => {
  let cards = 0;
  const f = await parityRuntime(t, { relayOptions: { handoffUi: async () => { cards++; assert.fail('no read'); } } });
  const result = await f.call('app_handoff');
  assert.equal(result.result.isError, true);
  assert.match(plain(result.result), /needs a confirmed native app read with an input lease/);
  assert.equal(cards, 0);
});

test('Glide reads reuse the engine open-menu note without another read', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { extraTree: '\n2 menu (expanded), Secondary Actions: Cancel' });
  const result = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.match(plain(result.result), /a menu is open \(element 2\)/);
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 1);
});

test('Glide post-action reads reuse the engine open-menu note', { skip: replWorkerSkip }, async t => {
  const initial = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 button Menu';
  const f = await cellFixture(t, { initial, wireClient: true, rowKeys: text => slots(text).map(i => i + 1),
    afterClick: text => text + '\n2 menu (expanded), Secondary Actions: Cancel' });
  await f.js('var app = await cua.getApp("Calculator");');
  const result = await f.js('await app.click(1); void 0;');
  assert.equal(result.isError, false, plain(result));
  assert.match(plain(result), /a menu is open \(element 2\)/);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

for (const change of ['bundle', 'policy']) {
  test(`production handoff rechecks ${change} after authenticated Continue`, { skip: replWorkerSkip }, async t => {
    const cards = [], authenticated = new WeakSet();
    let allowed = true;
    const ui = { authenticate: event => authenticated.delete(event), dismiss() {}, close() {},
      present(id, data, choices, deliver) { cards.push({ id, data, choices, deliver }); } };
    const f = await parityRuntime(t, { policy: () => ({ allow: allowed, code: 'APP_POLICY_REFUSED' }),
      relayOptions: { handoffUi: async () => ui } });
    await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
    const pending = f.call('app_handoff');
    for (let i = 0; !cards.length && i < 100; i++) await settle();
    assert.equal(cards.length, 1);
    if (change === 'bundle') f.patch({ windowId: '102', bundleId: 'org.example.Other', title: 'Wrong app' });
    else { allowed = false; f.patch({ windowId: '102', title: 'Policy changed' }); }
    const event = { id: cards[0].id, choice: 'continue' }; authenticated.add(event); cards[0].deliver(event);
    const result = await pending;
    assert.equal(result.result.isError, true, plain(result.result));
    assert.doesNotMatch(plain(result.result), /Continue received; fresh/);
    if (change === 'policy') assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 1);
  });
}

test('the production handoff lease keeps Glide cell and per-window admission intact', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t);
  const first = await f.call('js', { code: 'var a = await cua.getApp("TextEdit"); nodeRepl.write("ready");' });
  assert.equal(first.result.isError, false, plain(first.result));
  const second = await f.call('js', { code: 'var b = await cua.getApp("TextEdit"); await a.getAXState(); await b.getAXState();' });
  assert.equal(second.result.isError, false, plain(second.result));
  assert.equal(f.cards.length, 1);
  assert.ok(f.calls.filter(row => row.method === 'getAXState').every(row => row.params.args[0].lease.token));
});

test('a refusal before the first status press allows a retry after the menu closes', async t => {
  const { DRIVER_CODES } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
  const code = 'TARGET_CHANGED';
  const f = await parityRuntime(t, { nativeError: method => method === 'localTool' ? {
    code, message: code, unhealthy: false, delivery: 'not-sent', retry: 'safe', next: DRIVER_CODES[code].next,
  } : undefined });
  for (const action of [{ op: 'open' }, { op: 'choose', path: ['Tally'] }]) {
    const { result } = await f.call('menu_bar', { app: 'TextEdit', ...action });
    assert.equal(result.isError, true);
    assert.match(plain(result), /nothing was sent.*try again/i);
    assert.doesNotMatch(plain(result), /can't open|unconfirmed|do not repeat|may have been sent/i);
  }
  assert.equal(f.calls.filter(row => row.method === 'localTool').length, 2);
});

test('a timed out menu choice warns against a second press', async t => {
  const { DRIVER_CODES } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
  const code = 'ACTION_UNCONFIRMED';
  const f = await parityRuntime(t, { nativeError: method => method === 'localTool' ? {
    code, message: code, unhealthy: false, delivery: 'sent-unverified', retry: 'read-first', next: DRIVER_CODES[code].next,
  } : undefined });
  const { result } = await f.call('menu_bar', { op: 'choose', app: 'TextEdit', path: ['Tally'] });
  assert.equal(result.isError, true);
  assert.match(plain(result), /choice.*unconfirmed.*do not repeat/i);
  assert.doesNotMatch(plain(result), /can't open|try again|before repeating|click the icon/i);
  assert.equal(f.calls.filter(row => row.method === 'localTool').length, 1);
});

test('status choices apply the same purchase rule as native menu item clicks', async t => {
  const { unpricedPurchase } = await import('../plugins/sleight/lib/glide-purchase-refusal.mjs');
  const { enginePayment } = await import('../plugins/sleight/lib/payment-gate.mjs');
  const f = await parityRuntime(t);
  for (const label of ['Buy now', 'Place order', 'Submit payment', 'Buy now $15', 'Pay $15', 'Tally']) {
    const tree = 'Window: "Fixture", App: TextEdit.\n1 menu item ' + label;
    const gated = !!(enginePayment('click', [1], tree, {}) || unpricedPurchase('click', [1], tree));
    const posts = () => f.calls.filter(row => row.method === 'localTool').length;
    const before = posts();
    const { result } = await f.call('menu_bar', { op: 'choose', app: 'TextEdit', path: ['Shop', label] });
    assert.equal(!!result.isError, gated, label);
    if (gated) assert.match(plain(result), /PAYMENT_REQUIRED/);
    assert.equal(posts() - before, gated ? 0 : 1);
  }
});
