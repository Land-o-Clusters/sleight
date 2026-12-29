import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DRIVER_ACTION_METHODS, DRIVER_API_VERSION, DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { sources } from '../scripts/lib/lane-source.mjs';
import { requestFields, uncoveredFields } from './helpers/mac-driver-request-fields.mjs';

const mutations = {
  'allow-client-mixed-census': ["        if (method === 'appModals' && Object.hasOwn(params, 'readId')) throw fault('INVALID_PARAMS');\n", ''],
  allowlist: ["        ...ownSheetMethod ? ['ownSheet'] : [],\n", ''],
  method: ['(!ownSheetMethod ||', '('],
  integer: ['!Number.isSafeInteger(params.ownSheet) || ', ''],
  positive: ['params.ownSheet < 1 ||\n', '\n'],
  route: ['ownSheetConflicts.some(field => Object.hasOwn(params, field))', 'false'],
  replyIds: ['sheet.created = sheet.created.map(id => g.readBase + id);', ''],
  replyKeyboard: ['sheet.keyboardReadId += g.readBase;', ''],
  replyShape: ['!sheet.created.every(id => Number.isSafeInteger(id) && id > 0 && id <= nativeRead) ||\n', '\n'],
  requestId: ["'afterReadId', 'keyboardReadId', 'ownSheet'", "'afterReadId', 'keyboardReadId'"],
};
const mutant = process.env.GSFX1_MUTANT ?? process.env.GSHEET1_MUTANT;
const hook = mutant && registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (url !== new URL('../plugins/sleight/lib/driver-client.mjs', import.meta.url).href) return loaded;
  const [before, after] = mutations[mutant];
  const source = String(loaded.source);
  assert.equal(source.split(before).length, 2, `one anchor for ${mutant}`);
  return { ...loaded, source: source.replace(before, after) };
} });
const { createMacDriverClient, DRIVER_PROTOCOL } = await import('../plugins/sleight/lib/mac-driver/client.mjs');
hook?.deregister();

const root = fileURLToPath(new URL('..', import.meta.url));
const window = { windowId: '7', processStart: '1.2' };
const target = { ...window, readId: 1 };
const key = '00000001-0000-4000-8000-000000000001';
const methods = [...new Set([...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS,
  'personState', 'waitForChange', 'localTool', 'rendererRestore', 'rendererHold', 'appModals'])];
const sheet = { ...target, readId: 3, ownSheet: 2, personToken: 'fixture' };
const nameField = { id: 'saveAsNameTextField' };
const firefoxLease = { pid: 42, processStart: window.processStart, bundleId: 'org.mozilla.firefox', token: key };

// Values are authored independently of the client allowlist. Only observed request frames count.
const scenarios = [
  ['resolveApp', { selector: 'Fixture', appsOnly: true }],
  ['resolveApp', { selector: 'Fixture', launch: false, inspectLaunch: true, inspectGrant: true, launchScope: 'a'.repeat(32) }],
  ['resolveApp', { selector: 'Fixture', launch: true, approvedIdentity: { path: '/fixture/App.app' }, launchScope: 'a'.repeat(32),
    openDocument: '/fixture/note.txt' }],
  ['getAXState', { ...window, depth: 3, budgetMs: 700, read: 'full', reuseIfUnchanged: 0,
    menuRequests: ['File'], bindWitness: true, incrementalFrom: 1, menuReadId: 1, launchReread: true,
    settlePriorEffect: true, settleCapMs: 100, includeScroll: true, waitForWindow: true, desktopObservation: true }],
  ['getAXState', { ...window, desktopObservation: true }],
  ['getAXState', { ...window, desktopObservation: false }],
  ['getAXStateAndScreenshot', { ...window, format: 'png', scale: 1, menuRequests: ['File'] }],
  ['getAXStateAndScreenshot', { ...window, desktopObservation: true }],
  ['resolveElement', { ...target, target: 1 }],
  ['verifyWindowIdentity', { ...window, args: [{ ...window, pid: 42 }] }],
  ['verifyWindowIdentity', { ...window, args: [{ ...window, pid: 42 }], ownClose: { token: 'fixture', touchEpoch: 1 } }],
  ['verifyWindowIdentity', { ...window, navigationProbeMs: 100 }],
  ['verifyWindowIdentity', { ...window, pages: true }],
  ['getAXState', { ...window, navigationProbeMs: 100 }],
  ['getAXState', { ...window, addressFocusProbe: true }],
  ['getAXState', { ...window, depth: 7, arrivalProbe: true }],
  // live1: waitFor's bounded wait on live AX events.
  ['getAXState', { ...window, liveWaitMs: 100 }],
  // rows21c: a verb's read and an admission read walk a long list in its ordinary order.
  ['getAXState', { ...window, ordinaryRows: true }],
  ['appModals', target],
  ['appModals', { ...window, ownTab: { token: 'fixture', touchEpoch: 1 } }],
  ['appModals', { ...window, openEnvelope: { phase: 'publish', verb: 2 } }],
  // gsaf1 (Q6): the favorites-dropdown census.
  ['appModals', { ...target, addressSurface: 'favorites' }],
  ['localTool', { args: ['keyboard-taps.js', {}] }],
  ['rendererRestore', { args: [{ lease: { pid: 42, token: key } }] }],
  ['rendererHold', { ...window, args: [{ lease: firefoxLease, hold: 'begin' }] }],
  ['rendererHold', { ...window, args: [{ lease: firefoxLease, hold: 'end' }] }],
  ['personState', { ...window, readId: 1 }],
  ['personState', { ...window, navigationProbeMs: 100 }],
  ['waitForChange', { ...window, afterReadId: 1, quietMs: 10, capMs: 500, extendForBusy: true, busyCapMs: 600 }],
  ['click', { ...target, args: [1], personToken: 'fixture', bound: 1, settleCapMs: 0 }],
  ['click', { ...target, args: [1], revealPress: 1 }],
  ['click', { ...target, args: [1], checkoutURL: 'https://fixture.invalid/' }],
  // gsafe10 G8.3: the parent's admission read showed no sheet; the helper refuses the post if one attached since.
  ['click', { ...target, args: [1], noSheet: true }],
  ['click', { ...target, args: [1], deferObservation: true }],
  ['click', { ...target, args: [1], selectOption: 'Fixture option' }],
  ['click', { ...target, args: [1], selectOption: 'Fixture option', selectSequence: true }],
  ['hover', { ...target, args: [12, 13], coordinateReadId: 1, handPid: 0 }],
  ['setValue', { ...target, args: [1, 'fixture'], rowFill: true }],
  ['setValue', { ...target, args: [1, 'fixture'], focusClick: 1 }],
  ['setValue', { ...target, args: [1, 'fixture'], fillReadback: true, openAddress: true, checkFieldReceiver: true }],
  ['setValue', { ...target, args: [1, 'fixture'], checkFieldReceiver: true, keptRead: true }],
  ['pressKey', { ...target, args: ['super+t'], openLocation: key }],
  ['pressKey', { ...target, args: ['Return'], keyboardReadId: 1, keyboardCompletion: key }],
  ['pressKey', { ...target, args: ['Return'], openStep: { stage: 'submit', token: key, verb: 2 } }],
  ['typeText', { ...target, args: ['fixture'], keyboardReadId: 1,
    keyboardCommand: key, textCell: 1 }],
  ['setValue', { ...sheet, args: [nameField, 'fixture.txt'] }],
  ['selectText', { ...sheet, args: [nameField, 'fixture'] }],
  ['click', { ...sheet, args: [{ id: 'OKButton' }] }],
  ['typeText', { ...sheet, keyboardReadId: 2, args: ['fixture'] }],
  ['pressKey', { ...sheet, keyboardReadId: 2, args: ['Return'] }],
];

function wireClient(t, read = { text: 'Fixture window', window, readId: 1 }) {
  const frames = [];
  const client = createMacDriverClient({
    platform: 'darwin', requiredMethods: methods, timeoutMs: 1000,
    stopControl: { async begin() { return () => {}; } },
    prepare: async () => ({ status: 'ready', build: 'b'.repeat(64), spawn({ nonce }) {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _encoding, done) {
        const frame = JSON.parse(bytes.toString());
        frames.push(frame);
        const result = frame.method === 'ping'
          ? { protocol: DRIVER_PROTOCOL, apiVersion: DRIVER_API_VERSION, build: 'b'.repeat(64), methods }
          : frame.method === 'getAXState' ? read
          : DRIVER_ACTION_METHODS.includes(frame.method) ? { delivery: 'sent-verified', retry: 'safe' } : {};
        done();
        queueMicrotask(() => child.stdout.write(JSON.stringify({
          protocol: DRIVER_PROTOCOL, platform: 'darwin', nonce, id: frame.id, ok: true, result,
        }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0, null)); return true; };
      return child;
    } }),
  });
  t.after(() => client.close());
  return { client, frames };
}

test('the real Mac client exercises all allowlisted and inventoried runtime request fields', async t => {
  const { client, frames } = wireClient(t);
  for (const [method, params] of scenarios) {
    await client.request(method, params);
    assert.equal(frames.at(-1).method, method);
    assert.deepEqual(frames.at(-1).params, method === 'hover' ? { ...params, hoverStopReady: true } : params, method);
  }
  const fields = requestFields(sources(root, file => file.endsWith('.mjs'), ['plugins/sleight/lib']));
  // runtime-select moves the scheduler's hold field under args[0] beside the lease before it reaches the wire.
  const observed = frames.map(frame => frame.method === 'rendererHold' && Object.hasOwn(frame.params.args[0], 'hold')
    ? { ...frame, params: { ...frame.params, hold: frame.params.args[0].hold } } : frame);
  const missing = uncoveredFields(fields, observed);
  assert.deepEqual(missing, []);
});

test('the Mac client rejects a malformed desktop observation and a scheduler-only hold outside the renderer lease envelope', async t => {
  const { client, frames } = wireClient(t);
  await assert.rejects(client.request('getAXState', { ...window, desktopObservation: 'true' }), { code: 'INVALID_PARAMS' });
  await assert.rejects(client.request('rendererHold', { ...window, hold: 'begin' }), { code: 'INVALID_PARAMS' });
  assert.deepEqual(frames, []);
});

test('detects a new runtime field omitted from the wire exercise, even outside the allowlist', () => {
  const fields = requestFields(new Map([
    ['plugins/sleight/lib/driver-client.mjs', "function requestNative() { const allowed = ['readId']; }"],
    ['plugins/sleight/lib/mac-safety.mjs', `const p = 3;
      let admitted = { ...p, readId: 1 };
      admitted = { ...admitted, ...p ? { newField: true } : {} };
      admitted['otherField'] = true;
      driver.request('getAXState', admitted);
      driver.request('resolveApp', { inspectExtra: true });
    `],
  ]));
  const recorded = [{ method: 'getAXState', params: { readId: 1, otherField: true } }];
  assert.deepEqual([...new Set(uncoveredFields(fields, recorded).map(field => field.name))].sort(), ['inspectExtra', 'newField']);
});

test('the client refuses an unregistered runtime parameter before any fixture frame is written', async t => {
  const { client, frames } = wireClient(t);
  await assert.rejects(client.request('getAXState', { ...window, unregisteredFixtureField: true }),
    { code: 'INVALID_PARAMS' });
  assert.deepEqual(frames, []);
});

test('the Mac client refuses an invalid or conflicting reveal press grant before writing a frame', async t => {
  const { client, frames } = wireClient(t);
  const click = { ...target, args: [1], revealPress: 1 };
  for (const params of [
    { ...click, revealPress: 0 }, { ...click, revealPress: '1' }, { ...click, args: [1, { clickCount: 2 }] },
    { ...click, ownSheet: 1 }, { ...click, bound: 1 }, { ...click, coordinateReadId: 1 },
    { ...click, checkoutURL: 'https://fixture.invalid/' }, { ...click, selectOption: 'Fixture option' },
  ]) await assert.rejects(client.request('click', params), { code: 'INVALID_PARAMS' });
  await assert.rejects(client.request('doubleClick', click), { code: 'INVALID_PARAMS' });
  assert.deepEqual(frames, []);
});

test('the Mac client refuses invalid own-sheet record IDs before writing a frame', async t => {
  const { client, frames } = wireClient(t);
  for (const ownSheet of [undefined, null, true, '2', [], {}, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(client.request('setValue', { ...sheet, ownSheet, args: [nameField, 'fixture'] }),
      { code: 'INVALID_PARAMS', field: 'params' });
  }
  assert.deepEqual(frames, []);
});

test('the Mac client refuses a noSheet that is not true, sits beside an own-sheet grant, or rides a read', async t => {
  const { client, frames } = wireClient(t);
  for (const noSheet of [undefined, null, false, 1, 'true', {}])
    await assert.rejects(client.request('click', { ...target, args: [1], noSheet }), { code: 'INVALID_PARAMS' }, String(noSheet));
  await assert.rejects(client.request('click', { ...sheet, args: [{ id: 'OKButton' }], noSheet: true }), { code: 'INVALID_PARAMS' });
  await assert.rejects(client.request('getAXState', { ...target, noSheet: true }), { code: 'INVALID_PARAMS' });
  assert.deepEqual(frames, []);
});

test('the Mac client refuses own-sheet IDs on unrelated actions, reads and session-exempt calls', async t => {
  const { client, frames } = wireClient(t);
  for (const [method, params] of [
    ['rightClick', { ...sheet, args: [{ id: 'OKButton' }] }],
    ['getAXState', { ...target, ownSheet: 2 }],
    ['ping', { ownSheet: 2 }],
  ]) await assert.rejects(client.request(method, params), { code: 'INVALID_PARAMS', field: 'params' }, method);
  assert.deepEqual(frames, []);
});

test('the Mac client refuses an own-tab census with a completion read ID before writing a frame', async t => {
  const { client, frames } = wireClient(t);
  await assert.rejects(client.request('appModals', { ...target, ownTab: { token: 'fixture', touchEpoch: 1 } }),
    { code: 'INVALID_PARAMS' });
  assert.deepEqual(frames, []);
});

test('the Mac client takes addressSurface only as "favorites" with a read ID and no own-tab witness (gsaf1 Q6)', async t => {
  const { client, frames } = wireClient(t);
  for (const params of [{ ...target, addressSurface: 'completion' }, { ...window, addressSurface: 'favorites' },
    { ...window, addressSurface: 'favorites', ownTab: { token: 'fixture', touchEpoch: 1 } }])
    await assert.rejects(client.request('appModals', params), { code: 'INVALID_PARAMS' }, JSON.stringify(params));
  assert.deepEqual(frames, []);
});

test('the Mac client refuses combining an own-sheet ID with another input route', async t => {
  const { client, frames } = wireClient(t);
  for (const [method, args, extra] of [
    ['click', [{ id: 'OKButton' }], { selectOption: 'fixture' }],
    ['click', [{ id: 'OKButton' }], { checkoutURL: 'https://fixture.invalid/' }],
    ['click', [{ id: 'OKButton' }], { bound: 1 }],
    ['click', [{ id: 'OKButton' }], { coordinateReadId: 1 }],
    ['setValue', [nameField, 'fixture'], { rowFill: true }],
    ['setValue', [nameField, 'fixture'], { openAddress: true }],
    ['pressKey', ['Return'], { keyboardCommand: key }],
  ]) await assert.rejects(client.request(method, { ...sheet, args, ...extra }), { code: 'INVALID_PARAMS', field: 'params' });
  assert.deepEqual(frames, []);
});

test('sheet read IDs cross a restarted helper in the same namespace as the ordinary read ID', async t => {
  const ownSheet = { rows: [4, 10], created: [1, 2], keyboardReadId: 2, defaultButton: 13, defaultSafe: false };
  const { client, frames } = wireClient(t, { window, text: 'Fixture window', readId: 3, ownSheet });
  const first = await client.request('getAXState', window);
  await client.restart();
  const read = await client.request('getAXState', window);
  assert.equal(read.readId, 6);
  assert.deepEqual(read.ownSheet, { ...ownSheet, created: [4, 5], keyboardReadId: 5 });
  const admission = { ...window, readId: read.readId, keyboardReadId: read.ownSheet.keyboardReadId, args: ['Delete'] };
  const sent = frames.length;
  await assert.rejects(client.request('pressKey', { ...admission, ownSheet: first.ownSheet.created[0] }), { code: 'STALE_READ' });
  assert.equal(frames.length, sent);
  await client.request('pressKey', { ...admission, ownSheet: read.ownSheet.created[0] });
  assert.deepEqual(frames.at(-1).params, { ...admission, readId: 3, keyboardReadId: 2, ownSheet: 1 });
});

test('the Mac client rejects a sheet report that names a future creation read', async t => {
  const { client } = wireClient(t, { window, text: 'Fixture window', readId: 3,
    ownSheet: { rows: [4, 10], created: [4, 2], keyboardReadId: 2, defaultSafe: false } });
  await assert.rejects(client.request('getAXState', window), { code: 'DRIVER_PROTOCOL' });
});
