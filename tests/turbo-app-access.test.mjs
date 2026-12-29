// During a Turbo turn the relay stays the one that decides about an app (app-access.mjs): it keeps back the next call after a
// no or a removal, and tells the worker, whose copy stops a call that is under way. The bridge, the worker's protocol and the
// relay are real, and the wire between them is in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createElectronConsent } from '../plugins/sleight/lib/direct-browser/electron-consent.mjs';
import { createV3Context, createV3TurnBinding } from '../plugins/sleight/lib/direct-browser/v3-context.mjs';
import * as turbo from '../plugins/sleight/lib/direct-browser/worker.mjs';
import { session, tick } from './fixtures/approval-session.mjs';
import { turboWire } from './fixtures/approvalcheck-turbo.mjs';
import { instance, recipe } from './fixtures/electron-app.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';

const EDIT = { id: 'com.apple.TextEdit', name: 'TextEdit' };
// saved: TextEdit is on the Always list. take() is another process removing it, which the relay hears when it reads the list again.
async function turn(t, saved) {
  let rows = saved ? [EDIT.id] : [], gone = false, tell;
  const preapproved = { onRemoved(listener) { tell = listener; }, allows: app => rows.includes(app), list() { if (gone) { gone = false; rows = []; tell([EDIT.id]); } return rows; } };
  const reached = [], wire = await turboWire({ turbo }, EDIT, { moved() {}, note() {}, reached });
  const h = session(t, { ...wire.options, preapproved, idleSeconds: 0 }), quiet = async () => { for (let i = 0; i < 4; i++) await tick(); };
  t.after(() => wire.close());
  const mod = async sleight_turbo => { h.send({ id: sleight_turbo.turn ?? 'boot', method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_turbo } } }); await quiet(); };
  await mod({ event: 'bootstrap' });
  const envelope = JSON.parse(h.text('boot')).sleightTurbo;
  const begin = name => mod({ ...envelope, event: 'begin', turn: name, text: 'go on', origin: 'composer', turbo: true });
  await begin('one');
  return { ...h, bridge: wire.options.directHost, access: h.relay.access, take() { gone = true; }, reached, seen: wire.seen, begin, call: async id => { h.tool(id, 'browser_read', { tab: 't1' }); await quiet(); return h.text(id); } };
}

for (const end of ['no', 'removal']) test(`after a ${end} the relay keeps the next Turbo call back, and the worker's own list is without the app`, async t => {
  const h = await turn(t, true);
  assert.equal(await h.call(10), 'Done.'); assert.deepEqual([h.seen.told, h.seen.passed, h.reached.length], [[EDIT.id], 1, 1]);
  if (end === 'no') h.access.no(EDIT.id); else h.take();
  const reply = await h.call(11);
  assert.match(reply, /may not use TextEdit now/); assert.match(reply, /next message/);
  assert.deepEqual([h.seen.told, h.seen.passed, h.reached.length], [[], 1, 1]);
  h.access.yes(EDIT.id, { risk: 'low' }); await h.begin('two');
  assert.equal(await h.call(12), 'Done.', 'a later yes and the next message bring it back');
});

test('a no to an app stops no Turbo turn that works in the browser', async t => {
  const h = await turn(t, false);
  h.access.yes('one.twin', { risk: 'low' }); h.access.no('one.twin');
  await h.call(10); assert.equal(h.seen.passed, 1, 'the call goes on to the worker');
});

test('the worker takes a new list only in its exact form', async () => {
  const heard = [], frames = [], channel = Object.assign(new (await import('node:events')).EventEmitter(), { connected: true, send: frame => frames.push(frame) });
  turbo.serveV3Worker({ channel, browser: 'bfixture', begin: async () => undefined, approvals: apps => heard.push(apps) });
  const send = params => { channel.emit('message', { version: 3, id: 'q' + frames.length, method: 'apps', params }); return frames.at(-1).result; };
  assert.deepEqual([send({ apps: [EDIT.id] }), send({ apps: [] })], [true, true]);
  for (const params of [{}, { apps: 'all' }, { apps: ['*'] }, { apps: [EDIT.id, EDIT.id] }, { apps: [], turn: 'one' }]) assert.equal(send(params), false, JSON.stringify(params));
  assert.deepEqual(heard, [[EDIT.id], []]);
});

// A call that is under way when the app goes. The consent, the binding and the context are Turbo's own, the page is data.
async function acting(kind) {
  let allowed = [instance.bundleId], shown;
  const consent = createElectronConsent({ ui: { present(card) { shown = card; }, authenticate: () => true, revoke() {} }, store: { get: () => true, put() {}, remove() {} },
    engineApproval: app => allowed.includes(app.bundleId) ? 'approved' : 'unknown' });
  const grant = consent.grantFor(instance, { session: 'session1234567890', turn: 'turn' }); assert.ok(grant, String(shown));
  const app = consent.bindApp({ grant, instance, window: { id: 7, epoch: 1 }, brokerEpoch: 1, recipe });
  const url = 'file:///Applications/Fixture.app/Contents/Resources/app/index.html', document = {}, frame = { url: () => url, parentFrame: () => null }, input = [];
  const element = { tag: 'input', kind: 'text', connected: true, visible: true, enabled: true, hit: true, submit: false, payment: false, form: false, formPayment: false };
  const read = (name, arg) => name === 'samePageDocument' ? arg === document : name === 'inspectTarget' ? { ...element, name: 'Field' } : name === 'inspectElement' ? element
    : name === 'forwardInfo' ? { label: false, areas: [] } : name === 'readPaymentPage' ? { origin: 'null', page: {}, name: 'Field' } : name === 'focusCheckedNode' ? true : name === 'readNativeEditContext' ? { native: false, eligible: false } : name === 'ownDocument' ? document : undefined;
  let point;
  const handle = x => ({ ownerFrame: async () => frame, dispose: async () => {}, hover: async () => { point = { x, y: 7 }; }, boundingBox: async () => ({ x: x - 3, y: 0, width: 10, height: 10 }), evaluateHandle: async () => document,
    fill: async text => input.push(['text', text]),
    _connection: { toImpl: () => ({ _frame: { utilityContext: async () => ({ world: 'utility', evaluateExpression: async (source, _options, args) => read(/function (\w+)/.exec(source)[1], args[1]), evaluateExpressionHandle: async () => document }) } }) } });
  const page = Object.assign(new EventEmitter(), { mouse: { down: async () => input.push(['down']), up: async () => input.push(['up']), move: async (x, y) => { input.push(['move', x, y]); allowed = []; } } });
  page._connection = { toImpl: () => ({ mouse: { _currentPoint: () => ({ ...point }) } }) };
  const ctx = createV3Context({ binding: createV3TurnBinding({ source: 'user', session: 'session1234567890', turn: 'turn', id: 'request', text: 'go on' }, () => true), app });
  const target = { page, state: { snapshotNo: 0, submitUnconfirmed: false }, locator: { elementHandle: async () => handle(3) }, ref: 'e1', do: kind, element: { ...element } };
  assert.equal((await ctx.check(kind, target)).verdict, 'allow');
  return { ctx, target, input, end() { allowed = []; }, destination: { elementHandle: async () => handle(103) } };
}
test('a drag under way when the app goes is put back where it began and let go, never dropped half way', async () => {
  const f = await acting('drag');
  await assert.rejects(f.ctx.dragTo(f.target, f.destination), /TRUSTED_TARGET_REQUIRED/);
  assert.deepEqual([f.input[0], ...f.input.slice(-2)], [['down'], ['move', 3, 7], ['up']]);
  assert.equal(f.input.filter(([kind]) => kind === 'move').length, 2, 'one step, and the way back');
});
test('text goes in as one piece, or not at all once the app is gone', async () => {
  const f = await acting('type'); await f.ctx.typeTarget(f.target, 'the whole text'); assert.deepEqual(f.input, [['text', 'the whole text']]);
  const gone = await acting('type'); gone.end();
  await assert.rejects(gone.ctx.typeTarget(gone.target, 'the whole text'), /TRUSTED_TARGET_REQUIRED/); assert.deepEqual(gone.input, []);
});
test('an update that cannot reach the worker ends it, so it never goes on with an older list', async t => {
  const h = await turn(t, true); assert.equal(await h.call(10), 'Done.');
  h.bridge.setApps(['a'.repeat(140000)]); await tick(); // more than a frame may hold
  assert.notEqual(await h.call(11), 'Done.'); assert.equal(h.seen.passed, 1);
});
