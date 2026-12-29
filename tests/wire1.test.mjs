import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { run } from '../plugins/sleight/lib/launch.mjs';
import { PreapprovedApps } from '../plugins/sleight/lib/preapproved.mjs';
import { createSessionPause, PAUSE_CONTROL_LOST_NOTE } from '../plugins/sleight/lib/session-pause.mjs';
import { parityRuntime, plain, settle } from './fixtures/gpm7-runtime.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

function session(t, options = {}, env = {}) {
  const before = { ...process.env };
  for (const key of Object.keys(process.env)) if (key.startsWith('SLEIGHT_')) delete process.env[key];
  Object.assign(process.env, { HOME: registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-wire-')))),
    SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', SLEIGHT_HAND: '0', ...env });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('SLEIGHT_')) delete process.env[key];
    Object.assign(process.env, before);
  });
  return parityRuntime(t, { launch: run, ...options });
}

const select = { app: 'TextEdit', title: 'Draft' };
function selection(method, params, window) {
  if (method === 'localTool' && params.args[0] === 'select-window.js')
    return { ok: true, target: { app: window.app, appId: window.bundleId, title: window.title },
      identity: { pid: window.pid, processStart: window.processStart, windowNumber: Number(window.windowId) } };
}
const saved = { preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'low' }], enroll: true, answer: 'decline' };
for (const [name, args] of [['select_window', select], ['menu_bar', { app: 'TextEdit', op: 'open' }]]) {
  test(name + ' first use binds a saved running app after fresh inspection', async t => {
    const f = await session(t, { ...saved, nativeRequest: selection });
    const { result } = await f.call(name, args);
    assert.deepEqual(f.enrolls, [['com.apple.TextEdit', 'apple']], plain(result));
    assert.equal(f.cards.length, 0);
    assert.ok(f.calls.filter(c => c.params?.inspectGrant).length >= 3);
    if (name === 'select_window') assert.notEqual(result.isError, true, plain(result));
  });
}
test('drag can be the first use of a newly saved approval', { skip: replWorkerSkip }, async t => {
  // Drag requires a read. Model another session saving the app after that read.
  let list = new PreapprovedApps({ version: 1, apps: [] });
  const enrolled = [];
  const f = await session(t, { approvalStorage: { load: () => list, live: () => ({
    list: () => list.list(), allows: (...args) => list.allows(...args), unbound: id => list.unbound(id),
    launchTeam: id => list.launchTeam(id) }),
    enroll: async (...args) => { enrolled.push(args.slice(0, 2)); return 'enrolled'; } },
    nativeRequest(method, params) {
      if (method === 'localTool' && params.args[0] === 'gxw1-text-move')
        return { ok: true, path: 'accessibility', windowId: '101', textChanged: true, deliveryVerified: true };
    } }, { SLEIGHT_APPROVAL_SCOPE: 'once' });
  const first = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(first.result.isError, false, plain(first.result));
  assert.equal(f.cards.length, 1);
  list = new PreapprovedApps({ version: 1, apps: saved.preapproved });
  const { result } = await f.call('drag', { app: 'TextEdit', from: 'the current text selection', to: 'end of line 2' });
  assert.deepEqual(enrolled, [['com.apple.TextEdit', 'apple']], plain(result));
  assert.equal(f.cards.length, 1);
});
test('a changed process on reinspection still asks and cannot enroll', async t => {
  let inspections = 0;
  const f = await session(t, { ...saved, nativeRequest(method, params, window) {
    if (method === 'resolveApp' && params.inspectGrant && ++inspections === 2)
      return { app: { id: window.bundleId, path: '/System/Applications/TextEdit.app', running: true,
        pid: window.pid + 1, processStart: '2.3', name: window.app }, windows: [] };
    return selection(method, params, window);
  } });
  assert.equal((await f.call('select_window', select)).result.isError, true);
  assert.equal(inspections, 2);
  assert.deepEqual(f.enrolls, []);
  assert.equal(f.cards.length, 1);
  assert.ok(!f.calls.some(c => c.method === 'localTool'));
});

test('a browser read cannot open the native handoff panel', { skip: replWorkerSkip }, async t => {
  let panels = 0;
  const f = await session(t, { relayOptions: { handoffUi: async () => { panels++; throw Error('offline'); } },
    nativeRequest(method, params, window) {
      if (method === 'getAXState') return { window, readId: 1, truncated: false,
        text: 'Window: "Draft", App: Safari.\n0 standard window Draft\n\t1 button Done' };
    } });
  f.patch({ bundleId: 'com.apple.Safari', app: 'Safari' });
  const read = await f.call('js', { code: 'var app = await cua.getApp("Safari");' });
  assert.equal(read.result.isError, false, plain(read.result));
  const { result } = await f.call('app_handoff');
  assert.match(plain(result), /Browser and document-scoped surfaces/);
  assert.equal(panels, 0);
});

for (const release of ['posted', 'unconfirmed', undefined]) test('Stop with driver receipt ' + release, async t => {
  let releases = 0;
  const f = await session(t, { control(frame, child) {
    if (frame.control === 'release' || frame.control === 'prompt') return true;
    if (frame.control !== 'cancel-before-input') return false;
    releases++;
    child.stdout.write(JSON.stringify({ protocol: frame.protocol, platform: 'darwin', nonce: frame.nonce,
      id: frame.id, ok: false, error: { code: 'USER_STOPPED', message: 'stopped', next: 'stop-tell-user',
        unhealthy: false, delivery: 'not-sent', retry: 'safe', stopRelease: release } }) + '\n');
    return true;
  } });
  await f.call('select_window', select);
  const { result } = await f.call('turn_ended', { sleight_stop: true }, MOD_META);
  assert.equal(releases, 1);
  assert.equal(result.isError, release !== 'posted', plain(result));
  assert.equal(result._meta['sleight/stop'].resources, release === 'posted' ? 'clear' : 'unconfirmed');
  assert.doesNotMatch(plain(result), /keyboard filter tap|owned helpers exited/);
  if (release !== 'posted') assert.match(plain(result), /Input cleanup unconfirmed/);
});

test('Glide starts browser discovery before the first handoff and refuses a pending or unlisted browser', { skip: replWorkerSkip }, async t => {
  const lookup = Promise.withResolvers();
  let asked = 0, panels = 0;
  const f = await session(t, { browserLookup() { asked++; return lookup.promise; },
    relayOptions: { handoffUi: async () => { panels++; throw Error('offline'); } } });
  const startup = asked;
  f.patch({ bundleId: 'com.example.Web' });
  const read = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(read.result.isError, false, plain(read.result));
  const pending = await f.call('app_handoff');
  lookup.resolve({ ok: true, ids: ['com.example.Web'] });
  await settle();
  const known = await f.call('app_handoff');
  assert.equal(panels, 0);
  assert.match(plain(pending.result), /listed this Mac's browsers\. Try again/);
  assert.match(plain(known.result), /Browser and document-scoped/);
  assert.equal(startup, 1);
});

test('a non-browser still reaches handoff after discovery', { skip: replWorkerSkip }, async t => {
  let panels = 0;
  const f = await session(t, { relayOptions: { handoffUi: async () => { panels++; throw Error('offline'); } } });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  await f.call('app_handoff');
  assert.equal(panels, 1);
});

test('browser discovery cannot exempt a native read from the existing site veto', { skip: replWorkerSkip }, async t => {
  const f = await session(t, { extraTree: '\n\t2 HTML content URL: blocked.example/',
    permissions: { app() {}, sitesLimited: () => true, page: site => site?.host === 'blocked.example' ? 'blocked by site limit' : undefined } });
  const { result } = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.match(plain(result), /blocked by site limit/);
});

async function nextMessage(f) {
  const first = await f.call('turn_ended', { sleight_person_prompt: 'composer' }, MOD_META);
  const ticket = first.result.content.find(item => item.text.startsWith('{"sleightStopRetry":'));
  assert.ok(ticket, plain(first.result));
  const retry = JSON.parse(ticket.text).sleightStopRetry;
  const resumed = await f.call('turn_ended', { sleight_person_prompt: { origin: 'composer', retries: [retry] } }, MOD_META);
  assert.notEqual(resumed.result.isError, true, plain(resumed.result));
}

for (const scenario of ['fresh', 'building', 'unavailable', 'idle after work', 'after reset', 'opening control',
  'mid-action', 'mid-drag', 'crashed', 'crashed and replaced', 'watchdog exit', 'two calls', 'Interrupt then Stop',
  'Esc then Stop later', 'Stop twice', 'Stop, message, Stop', 'missing receipt', 'unconfirmed release', 'helper retires on release'])
test('launcher Stop and next message — ' + scenario, { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const started = Promise.withResolvers(), ready = Promise.withResolvers();
  const watchdog = scenario === 'watchdog exit', crash = scenario.startsWith('crashed') || watchdog, opening = scenario === 'opening control';
  const release = scenario === 'missing receipt' ? undefined :
    ['unconfirmed release', 'helper retires on release'].includes(scenario) ? 'unconfirmed' : 'posted';
  let active, spawns = 0;
  const unavailable = { status: 'unavailable', code: 'NATIVE_HELPERS_UNAVAILABLE' };
  const f = await session(t, {
    extraTree: '\n\t2 button Start',
    ...scenario === 'building' ? { prepare() { started.resolve(); return ready.promise; } } :
      scenario === 'unavailable' ? { prepare: async () => unavailable } : {},
    ...opening ? { relayOptions: { runtimeHandClient: { enabled: false, close() {}, showPersonInput: async () => () => {},
      async beginGlideStop() { started.resolve(); await ready.promise; return () => {}; } } } } : {},
    control(frame, child) {
      if (frame.method === 'ping') spawns++;
      if (['release', 'prompt', 'cancel'].includes(frame.control)) return true;
      if (frame.control === 'stop' || frame.control === 'cancel-before-input') {
        const request = frame.control === 'stop' ? active : frame;
        child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce: request.nonce,
          id: request.id, ok: false, ...request.context ? { context: request.context } : {},
          error: { code: 'USER_STOPPED', message: 'stopped', next: 'stop-tell-user', unhealthy: scenario === 'helper retires on release',
            delivery: request === active ? 'sent-unverified' : 'not-sent', retry: 'read-first', stopRelease: release } }) + '\n');
        return true;
      }
      if (!['pressKey', 'drag'].includes(frame.method)) return false;
      active = frame;
      started.resolve();
      // The helper's own deadline answers the action, then the helper exits.
      if (watchdog) child.stdout.write(JSON.stringify({ protocol: frame.protocol, platform: 'darwin', nonce: frame.nonce,
        id: frame.id, ok: false, ...frame.context ? { context: frame.context } : {},
        error: { code: 'DEADLINE_EXCEEDED', message: 'deadline', next: 'restart-helper', unhealthy: true,
          delivery: 'sent-unverified', retry: 'read-first' } }) + '\n');
      if (crash) queueMicrotask(() => child.emit('close', 1));
      return true;
    },
  });
  const stop = () => f.call('turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }, MOD_META);
  const js = code => f.call('js', { code });
  const read = async () => {
    const reply = await js('var app = await cua.getApp("TextEdit");');
    assert.equal(reply.result.isError, false, plain(reply.result));
  };
  const pending = [];
  if (scenario === 'building') await started.promise;
  if (scenario === 'Stop twice') await f.call('turn_ended', { sleight_person_prompt: 'composer' }, MOD_META);
  if (scenario === 'idle after work' || scenario === 'after reset') await read();
  if (scenario === 'after reset') assert.notEqual((await f.call('js_reset')).result.isError, true);
  if (opening || crash || ['mid-action', 'mid-drag', 'two calls'].includes(scenario)) {
    await read();
    const action = js(scenario === 'mid-drag' ? 'await app.drag(1, 2);' : 'await app.pressKey("Return");');
    await Promise.race([started.promise, action.then(reply => assert.fail(plain(reply.result)))]);
    if (crash) {
      assert.equal((await action).result.isError, true);
      if (scenario === 'crashed and replaced') { await read(); assert.ok(spawns >= 2); }
    } else pending.push(action);
    if (scenario === 'two calls') pending.push(js('await app.pressKey("Tab");'));
  }
  if (scenario === 'Interrupt then Stop') await f.call('turn_ended', { hook_event_name: 'Interrupt' });
  if (scenario === 'Esc then Stop later') { await f.call('turn_ended', { hook_event_name: 'Interrupt' }, MOD_META); await settle(); }
  if (scenario === 'Stop, message, Stop') { await stop(); await nextMessage(f); }
  const stopping = stop();
  if (opening) { await settle(); ready.resolve(); }
  const { result } = await stopping;
  ready.resolve(unavailable);
  await Promise.all(pending);
  if (opening) assert.equal(active, undefined);
  if (scenario === 'Stop twice') {
    // The wire can deliver the report while the relay is still draining
    // late releases. A separate press after that drain gets recovery advice.
    await settle();
    const again = await stop();
    assert.match(plain(again.result), /Stop holds until the person's \/sleight resume/);
    assert.doesNotMatch(plain(again.result), /cleanup unconfirmed/);
  }
  const warning = crash || release !== 'posted';
  assert.equal(result.isError, warning, plain(result));
  assert.match(plain(result), warning ? /Input cleanup unconfirmed/ : /Glide confirmed|nothing held|no held input/i);
  await nextMessage(f);
  if (['building', 'unavailable'].includes(scenario)) {
    const next = await f.call('js_reset');
    assert.notEqual(next.result.isError, true, plain(next.result));
  } else await read();
  if (crash) {
    const later = await stop();
    assert.equal(later.result.isError, false, plain(later.result));
    await nextMessage(f);
  }
});

test('lost pause control tells the person how to resume', async t => {
  const pause = createSessionPause();
  const f = await session(t, { relayOptions: { pause, runtimeHandClient: { enabled: false, controlLost: true, close() {} } } });
  pause.set(true);
  assert.ok(plain((await f.call('select_window', select)).result).includes(PAUSE_CONTROL_LOST_NOTE));
});

for (const option of ['RECEIPTS', 'STATE_REVIEW']) test(option + ' works independently at turn end', async t => {
  const f = await session(t, { nativeRequest: selection }, { ['SLEIGHT_' + option]: '1' });
  await f.call('select_window', select);
  const { result } = await f.call('turn_ended', { hook_event_name: 'Stop' }, MOD_META);
  const receipt = result._meta?.['sleight/receipt'];
  assert.ok(receipt, plain(result));
  if (option === 'RECEIPTS') {
    assert.ok(receipt.path.startsWith(process.env.HOME + '/'));
    assert.equal(JSON.parse(readFileSync(receipt.path)).calls[0].tool, 'select_window');
    assert.equal(receipt.review, undefined);
  } else {
    assert.ok(receipt.review);
    assert.equal(receipt.path, undefined);
  }
});

for (const enabled of [false, true]) test('trace code enabled=' + enabled, { skip: replWorkerSkip }, async t => {
  const f = await session(t, {}, { SLEIGHT_TRACE: '1', SLEIGHT_TRACE_CODE: enabled ? '1' : '0' });
  await f.call('js', { code: 'nodeRepl.write(42)' });
  const file = join(process.env.HOME, 'Library/Logs/sleight', 'trace-' + process.pid + '.jsonl');
  const call = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse)
    .find(row => row.direction === 'call-received' && row.msg.params.name === 'js').msg.params;
  if (enabled) assert.match(call.code, /nodeRepl\.write\("<redacted>"\)/);
  else assert.equal(call.code, undefined);
  await f.owner.close();
});
