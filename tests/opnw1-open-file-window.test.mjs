// Real relay, worker, approval and safety paths. Only the native wire is scripted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { fixturePid, parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const options = { skip: replWorkerSkip, timeout: 15000 };
const confirmed = /Window handle: .*__sleightOpenedApp\d+.*, already acquired/;
const app = 'TextEdit', bundleId = 'com.apple.TextEdit', path = '/System/Applications/TextEdit.app';
const identity = { bundleId, path, executablePath: path + '/Contents/MacOS/TextEdit',
  codeIdentifier: bundleId, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) };

const pixels = { data: 'iVBORw0KGgo=', mimeType: 'image/png' };
async function fixture(t, { cold = false, ask, resolveMs, runtimeHandClient, pictures = false, openShotTimeoutMs } = {}) {
  let running = !cold, file, sample, row, state, first, readId = 0;
  const polls = [], verifies = [], trees = [], opens = [];
  const nonces = new Set();
  const oldRow = window => ({ ...window, windowSubrole: 'AXStandardWindow', title: state.oldTitle ?? 'First.txt' });
  const f = await parityRuntime(t, {
    ask, relayOptions: { openShotTimeoutMs, ...!pictures && { openAutoShot: false }, ...runtimeHandClient && { runtimeHandClient } },
    localReply([script, args]) {
      if (script === 'open-file-window.js' && args.op === 'open') {
        opens.push(args.path);
        file = args.path;
      }
      return { ok: true };
    },
    nativeError(method, params) {
      if (method === 'personState' && params.readId === 1 && state?.switched)
        return { code: 'IDENTITY_CHANGED', message: 'IDENTITY_CHANGED step=document', next: DRIVER_CODES.IDENTITY_CHANGED.next, unhealthy: false };
      if (state?.refuse === method) return { code: state.code, message: state.code + ' step=' + state.step,
        next: DRIVER_CODES[state.code].next, unhealthy: false };
      if (method !== 'verifyWindowIdentity') return;
      verifies.push(params.windowId);
      const code = params.windowId === '103' ? state.above.error : state?.error;
      if (code) return { code, message: code, next: DRIVER_CODES[code].next, unhealthy: DRIVER_CODES[code].unhealthy,
        ...state.windowBinding && { windowBinding: state.windowBinding } };
    },
    async nativeRequest(method, params, window, request) {
      nonces.add(request.nonce);
      if (method === 'resolveApp') {
        if (params.launch) running = true;
        const target = { id: bundleId, name: app, path, running, pid: running ? window.pid : null,
          processStart: running ? window.processStart : null, identity };
        if (!file || !params.launchScope || params.launch || params.inspectGrant)
          return { app: target, windows: running ? [window] : [] };
        first ??= performance.now();
        if (resolveMs) await delay(resolveMs);
        const elapsed = performance.now() - first;
        polls.push(elapsed);
        state = sample(polls.length, elapsed);
        row = { ...window, windowSubrole: 'AXStandardWindow', windowId: '102', title: 'Second.txt', ...state.row };
        const windows = state.empty ? [] : state.stillClosing ? [{ ...window, ...closing.row }, row] :
          state.behind ? [oldRow(window), row] : state.front ? [row, oldRow(window)] : [row];
        if (state.above) windows.unshift({ ...window, windowId: '103', ...state.above.row });
        return { app: { ...target, ...state.process }, windows, ...state.signal };
      }
      if (method === 'verifyWindowIdentity' && params.windowId === '103')
        return { window: { ...window, windowId: '103', ...state.above.row } };
      if (method === 'verifyWindowIdentity') return { window: params.windowId === '101' && row.windowId !== '101'
        ? oldRow(window) : row, ...state.verifySignal };
      if (method === 'getScreenshot' || method === 'getAXStateAndScreenshot') {
        state.onShot?.();
        if (state.shotMs) await delay(state.shotMs);
      }
      const dialogs = state?.dialog && trees.length ? { openDialogs: [{ windowId: '555', title: 'Update links' }],
        ...method.includes('Screenshot') && { newWindows: [{ windowId: '666', title: 'Review items' }] } } : {};
      if (method === 'getScreenshot') return { ...dialogs, window: { ...row, ...state.shotWindow }, screenshot: pixels, coordinateReadId: 73 };
      if (method === 'click') return { window: row, delivery: 'sent-unverified' };
      if (method === 'getAXState' || method === 'getAXStateAndScreenshot') {
        const shot = method === 'getAXStateAndScreenshot';
        trees.push(params.windowId);
        const other = params.windowId === '101' && row.windowId !== '101';
        const above = params.windowId === '103' && state.above;
        const old = state.wrong || other || above || shot && state.switched;
        const url = pathToFileURL(old ? join(f.directory, 'other', state.oldTitle ?? 'First.txt') : file).href;
        const seen = above ? { ...window, windowId: '103', ...above.row } : other ? oldRow(window) : row;
        if (state.readMs) await delay(state.readMs);
        return { ...dialogs, window: shot ? { ...seen, ...state.shotWindow } : seen, readId: ++readId, truncated: false, ...state.treeSignal,
          ...shot && { screenshot: pixels, coordinateReadId: 73 },
          ...!shot && state.automatic && { automaticScreenshot: true, screenshot: pixels },
          text: `Window: "${seen.title}", App: TextEdit.\n0 standard window ${seen.title}${(above || state).noURL ? '' : ', URL: ' + url}\n\t1 button Done` + (state.body ?? '') };
      }
    },
  });
  async function open(plan, title = 'Second.txt') {
    file = first = state = undefined;
    polls.length = verifies.length = trees.length = 0;
    sample = plan;
    const path = join(f.directory, title);
    writeFileSync(path, 'fixture');
    const start = performance.now();
    const reply = await f.call('open_file', { app, path });
    return { text: plain(reply.result), ms: performance.now() - start, images: reply.result.content.filter(item => item.type === 'image') };
  }
  return { f, open, polls, verifies, trees, opens, nonces };
}

const noText = '\n\t2 scroll area Description: Document Pane';
const shots = f => f.calls.filter(c => ['getScreenshot', 'getAXStateAndScreenshot'].includes(c.method));
const handleOf = text => text.match(/__sleightOpenedApp\d+/)?.[0];
const openingChecks = (f, start) => f.calls.slice(start).filter(c => c.method === 'personState' && c.params.readId).map(c => c.params.readId);
for (const [name, change] of [['textless', {}], ['visible text', { body: noText + '\n\t\t3 text Value: sample' }],
  ['another document in the same window', { switched: true }], ['a changed window title', { shotWindow: { title: 'Other.txt' } }],
  ['a missing title', { shotWindow: { title: '' } }], ['a blank title', { shotWindow: { title: '   ' } }]])
test('opening check on the first numbered click after ' + name, options, async t => {
  const { f, open } = await fixture(t, { pictures: true });
  const opened = await open(() => ({ body: noText, ...change }));
  assert.match(opened.text, confirmed);
  const at = f.calls.length;
  const click = await f.call('js', { code: `await ${handleOf(opened.text)}.click(1);` });
  assert.deepEqual(openingChecks(f, at), [1], plain(click.result));
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.readId), change.switched ? [] : [1]);
  if (change.switched) assert.match(plain(click.result), /IDENTITY_CHANGED/);
  assert.equal(opened.images.length, name === 'textless' ? 1 : 0);
  if (name === 'textless' || change.switched) assert.deepEqual(shots(f).map(c => c.method), ['getScreenshot']);
  if (change.switched || change.shotWindow) assert.match(opened.text, /document area exposes no text/);
});

test('a hidden capture reports new windows and a dialog exactly once', options, async t => {
  const { f, open } = await fixture(t, { pictures: true });
  const opened = await open(() => ({ body: noText, dialog: true }));
  const next = await f.call('js', { code: `await ${handleOf(opened.text)}.getAXState();` });
  assert.match(opened.text, /Update links/);
  assert.match(opened.text, /Review items/);
  assert.doesNotMatch(plain(next.result), /Update links|Review items/);
  assert.deepEqual(opened.images.map(item => item.data), [pixels.data]);
});

test('internal open via cua.openFile keeps the hint without a hidden capture', options, async t => {
  const { f, open } = await fixture(t, { pictures: true });
  await open(() => ({ body: noText }), 'Warm.txt');
  const file = join(f.directory, 'Other.txt'), before = shots(f).length;
  writeFileSync(file, 'fixture');
  const reply = await f.call('js', { code: `let app = await cua.openFile(${JSON.stringify(file)}, 'TextEdit'); nodeRepl.write('ran');` });
  assert.equal(shots(f).length, before);
  assert.match(plain(reply.result), /document area exposes no text/);
  assert.doesNotMatch(plain(reply.result), /screenshot added/);
  assert.ok(!reply.result.content.some(c => c.type === 'image'));
});

test('a hidden capture ends on Stop', options, async t => {
  let stop;
  const runtimeHandClient = { enabled: false, beginGlideStop: async () => () => {}, showPersonInput: async () => () => {},
    setGlideSessionStop(callback) { stop = callback; }, close() {} };
  const { f, open } = await fixture(t, { pictures: true, runtimeHandClient });
  const result = await open(() => ({ body: noText, shotMs: 100, onShot: stop }));
  assert.equal(shots(f).length, 1);
  assert.doesNotMatch(result.text, confirmed);
  assert.match(result.text, /stop|cancel|interrupt/i);
  assert.deepEqual(result.images, []);
});

test('a late hidden capture cannot replace the opening check', options, async t => {
  const { f, open } = await fixture(t, { pictures: true, openShotTimeoutMs: 75 });
  const opened = await open(() => ({ body: noText, shotMs: 220 }));
  assert.match(opened.text, /document area exposes no text/);
  assert.deepEqual(opened.images, []);
  await delay(300);
  const at = f.calls.length;
  const click = await f.call('js', { code: `await ${handleOf(opened.text)}.click(1);` });
  assert.deepEqual(openingChecks(f, at), [1], plain(click.result));
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.readId), [1]);
});

for (const wrong of [false, true]) test('textless open with a built-in picture ' +
  (wrong ? 'hides the wrong file' : 'keeps only the original'), options, async t => {
  const { f, open } = await fixture(t, { pictures: true });
  const opened = await open(() => ({ body: noText, automatic: true, wrong }));
  assert.deepEqual(opened.images.map(item => item.data), wrong ? [] : [pixels.data], opened.text);
  assert.equal(shots(f).length, 0);
});

test('a confirmed textless open shows one picture and the next click uses that capture', options, async t => {
  const { f, open } = await fixture(t, { pictures: true });
  const opened = await open(() => ({ body: noText }));
  assert.deepEqual(opened.images.map(item => item.data), [pixels.data], opened.text);
  assert.doesNotMatch(opened.text, /Read the window with|Screenshot without a numbered tree/);
  assert.deepEqual(shots(f).map(c => c.params.windowId), ['102']);
  const at = f.calls.length;
  const click = await f.call('js', { code: `await ${handleOf(opened.text)}.click([60,40]);` });
  assert.deepEqual(openingChecks(f, at), [1]);
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => [c.params.windowId, c.params.coordinateReadId]),
    [['102', 73]], plain(click.result));
});

for (const [name, change] of [['visible text', { body: noText + '\n\t\t3 text Value: sample' }],
  ['another file', { wrong: true }], ['a different document in the same window at capture', { switched: true }],
  ['another capture window', { shotWindow: { windowId: '101' } }],
  ['another process', { shotWindow: { processStart: '200.1' } }]])
test('open_file omits the picture for ' + name, options, async t => {
  const { f, open } = await fixture(t, { pictures: true });
  const opened = await open(() => ({ body: noText, ...change }));
  assert.deepEqual(opened.images, [], opened.text);
  if (!change.shotWindow && !change.switched) assert.equal(shots(f).length, 0);
});

const closing = { error: 'WINDOW_NOT_FOUND', row: { windowId: '101', title: 'First.txt', identityVerified: false, onScreen: false } };
const pending = { error: 'WINDOW_NOT_FOUND', row: { identityVerified: false } };
for (const [name, missing, cold] of [
  ['last window gone', { empty: true }],
  ['last window still closing', closing],
  ['new window precedes AX', pending],
  ['off-screen new window precedes AX', { ...pending, row: { ...pending.row, onScreen: false } }],
  ['cold launch precedes AX', pending, true],
]) test('open_file confirms on the first available sample: ' + name, options, async t => {
  const { f, open, polls, verifies, trees, opens } = await fixture(t, { cold });
  if (!cold) assert.match((await open(() => ({ row: { windowId: '101', title: 'First.txt' } }), 'First.txt')).text, confirmed);
  const result = await open(n => n === 1 ? missing : { stillClosing: missing === closing });
  assert.match(result.text, confirmed, result.text);
  assert.equal(polls.length, 2);
  assert.deepEqual(verifies, missing.empty ? ['102'] : [missing === closing ? '101' : '102', '102']);
  assert.deepEqual(trees, ['102']);
  assert.equal(f.cards.length, 1);
  assert.equal(opens.length, cold ? 1 : 2);
  assert.equal(f.calls.filter(c => c.method === 'resolveApp' && c.params.launch).length, cold ? 1 : 0);
});

for (const never of [false, true]) test(never ? 'open_file ends unconfirmed on persistent absence' :
  'open_file catches a window appearing at 2 s', options, async t => {
  const { open, polls, trees, opens } = await fixture(t);
  const result = await open((_, elapsed) => never || elapsed < 2000 ? closing : {});
  t.diagnostic(`${polls.length} samples, last at ${polls.at(-1).toFixed(1)} ms`);
  assert.ok(polls.at(-1) >= 2000 && polls.at(-1) < 2400);
  assert.ok(polls.length < 65);
  assert.equal(opens.length, 1);
  if (never) {
    assert.match(result.text, /open unconfirmed for .*Second.txt \(no document URL\). Find its window before acting\./);
    assert.match(result.text, /WINDOW_NOT_FOUND/);
    assert.doesNotMatch(result.text, confirmed);
    assert.deepEqual(trees, []);
  } else {
    assert.match(result.text, confirmed);
    assert.deepEqual(trees, ['102']);
  }
});

const previous = { wrong: true, row: { windowId: '101', title: 'First.txt' } };
for (const [name, first, next] of [
  ['old front', previous, {}],
  ['old front still above target', previous, { behind: true }],
  ['no URL yet', { noURL: true }, {}],
  ['same title but wrong URL', { wrong: true }, {}],
]) test('open_file waits for the requested document after ' + name, options, async t => {
  const { f, open, trees, opens } = await fixture(t);
  const result = await open(n => n === 1 ? first : next);
  assert.match(result.text, confirmed, result.text);
  assert.doesNotMatch(result.text, /First\.txt/);
  assert.deepEqual(trees, [first.row?.windowId ?? '102', '102']);
  assert.equal(opens.length, 1);
  assert.equal(f.cards.length, 1);
  assert.deepEqual(f.owner.runtime.safety.acquiredIdentities().map(w => w.windowId), ['102']);
  await f.owner.runtime.safety.revoke([bundleId]);
  assert.equal(f.calls.filter(c => c.method === 'rendererRestore').length, new Set(trees).size);
});

test('opens21 four slow passes leave time to see the document URL', options, async t => {
  const { open, polls, opens } = await fixture(t);
  const result = await open(n => n <= 4 ? { noURL: true, readMs: 70 } : {});
  t.diagnostic(polls.map(Math.round).join(', '));
  assert.match(result.text, confirmed, result.text);
  assert.equal(polls.length, 5);
  assert.equal(opens.length, 1);
});

test('a missing window and a persistent old document share one wait', options, async t => {
  const { f, open, polls, opens } = await fixture(t);
  const result = await open((_, elapsed) => elapsed < 900 ? pending : previous);
  assert.match(result.text, /open unconfirmed .*different document URL/);
  assert.doesNotMatch(result.text, confirmed);
  assert.ok(polls.at(-1) >= 2000 && polls.at(-1) < 2500);
  assert.equal(opens.length, 1);
  assert.deepEqual(f.owner.runtime.safety.acquiredIdentities(), []);
  await f.owner.runtime.safety.revoke([bundleId]);
  assert.equal(f.calls.filter(c => c.method === 'rendererRestore').length, 1);
});

for (const [name, stop, reason] of [
  ['replacement', { process: { pid: 121 }, row: { pid: 121 } }, /IDENTITY_CHANGED/],
  ['PID reuse', { process: { processStart: '101.25' }, row: { processStart: '101.25' } }, /IDENTITY_CHANGED/],
  ['Stop', { error: 'USER_STOPPED' }, /USER_STOPPED|Glide input stopped/],
  ['takeover', { error: 'PERSON_TOOK_OVER' }, /PERSON_TOOK_OVER|person changed/],
  ['deadline', { error: 'DEADLINE_EXCEEDED' }, /DEADLINE_EXCEEDED/],
]) test('open_file stops waiting immediately on ' + name, options, async t => {
  const { f, open, polls, trees, opens } = await fixture(t);
  const result = await open(n => n === 1 ? pending : n === 2 ? stop : {});
  assert.match(result.text, reason, result.text);
  assert.doesNotMatch(result.text, confirmed);
  assert.equal(polls.length, 2);
  assert.equal(opens.length, 1);
  assert.equal(f.cards.length, 1);
  assert.deepEqual(trees, []);
});

test('a recovered open does not override a subsequent decline', options, async t => {
  let answer = 'accept';
  const { f, open, polls, opens } = await fixture(t, { ask: () => answer });
  assert.match((await open(n => n === 1 ? pending : {})).text, confirmed);
  await f.owner.runtime.safety.revoke([bundleId]);
  answer = 'decline';
  assert.match((await open(() => pending)).text, /didn't allow|declined/);
  assert.deepEqual([f.cards.length, opens.length, polls.length], [2, 1, 0]);
});

test('session closure during the wait prevents another request', options, async t => {
  const { f, open, polls, trees } = await fixture(t);
  const result = await open(n => {
    if (n === 2) setImmediate(() => f.owner.runtime.safety.prepareClose());
    return n <= 2 ? pending : {};
  });
  assert.equal(polls.length, 2);
  assert.doesNotMatch(result.text, confirmed);
  assert.deepEqual(trees, []);
});

test('a standalone getApp after a recovered open still reads only once', options, async t => {
  const { f, open, polls, trees } = await fixture(t);
  const result = await open(n => n === 2 ? {} : pending);
  assert.match(result.text, confirmed);
  const direct = await f.call('js', { code: 'var other = await cua.getApp("com.apple.TextEdit");' });
  assert.match(plain(direct.result), /WINDOW_NOT_FOUND/);
  assert.equal(polls.length, 3);
  assert.deepEqual(trees, ['102']);
});

test('an immediately available document takes one acquisition and one tree', options, async t => {
  const { open, polls, verifies, trees } = await fixture(t);
  const times = [];
  for (let i = 0; i < 11; i++) {
    const result = await open(() => ({}));
    assert.match(result.text, confirmed, result.text);
    assert.deepEqual([polls.length, verifies.length, trees.length], [1, 1, 1]);
    if (i) times.push(result.ms);
  }
  times.sort((a, b) => a - b);
  t.diagnostic(`10 warm open_file calls, median ${((times[4] + times[5]) / 2).toFixed(2)} ms`);
});

// Same fixture and diagnostics on int4, the first fix and the final tree.
const dialog = { noURL: true, front: true, row: { title: 'Convert file', windowSubrole: 'AXDialog' } };
for (const [name, plan, expected, limit, resolveMs] of [
  ['ready', () => ({}), confirmed, 1],
  ['late 600 / read 2000', (_, ms) => ms < 600 ? previous : { readMs: 2000 }, confirmed, 6],
  ['late 1900 / read 700', (_, ms) => ms < 1900 ? previous : { readMs: 700 }, confirmed, 10],
  ['no URL', () => ({ noURL: true }), /no document URL/, 5],
  ['no URL / read 300', () => ({ noURL: true, readMs: 300 }), /no document URL/, 3],
  // The fourth lookup starts after 600 ms of pauses and two 250 ms lookups.
  ['no URL / resolve 250', () => ({ noURL: true }), /no document URL/, 4, 250],
  ['wrong URL', () => previous, /different document URL/, 10],
  ['dialog', () => dialog, /Convert file/, 1],
  ['new sheet', () => ({ ...dialog, row: { title: 'Convert file', windowSubrole: 'AXSheet' } }), /Convert file/, 1],
  ['never', () => ({ empty: true }), /NO_WINDOWS_AVAILABLE/, 0],
]) test('open_file cost: ' + name, options, async t => {
  const { open, polls, trees, nonces, opens, f } = await fixture(t, { resolveMs });
  const result = await open(plan);
  const outcome = confirmed.test(result.text) ? 'handle' : /restart-helper/.test(result.text) ? 'restart' :
    /button Done/.test(result.text) ? 'unconfirmed tree' : 'no tree';
  t.diagnostic(`${name} ${result.ms.toFixed(1)} ms, ${polls.length} passes, ${trees.length} trees, ${outcome}`);
  assert.doesNotMatch(result.text, /DEADLINE_EXCEEDED|restart-helper/);
  assert.match(result.text, expected);
  if (expected !== confirmed) {
    assert.doesNotMatch(result.text, confirmed);
    if (limit) assert.match(result.text, /button Done/);
  }
  assert.ok(trees.length <= limit && polls.length <= 10);
  if (name === 'never' || name === 'wrong URL') assert.ok(polls.at(-1) >= 2000);
  if (name.startsWith('no URL')) assert.ok(result.ms >= 800 && trees.length >= 2);
  assert.equal(nonces.size, 1);
  assert.equal(opens.length, 1);
  assert.ok(!f.calls.some(c => c.method === 'personState'));
  const reads = f.calls.slice(f.calls.findIndex(c => c.method === 'resolveApp' && c.params.launchScope))
    .filter(c => ['resolveApp', 'verifyWindowIdentity', 'getAXState'].includes(c.method));
  const marker = reads[0].params.openRead;
  assert.equal(marker?.[0], fixturePid);
  assert.ok(Number.isSafeInteger(marker[1]));
  let pass = 0;
  for (const read of reads) {
    if (read.method === 'resolveApp' && read.params.launchScope) pass++;
    assert.deepEqual(read.params.openRead, pass === 1 ? [fixturePid, marker[1], 1] : [fixturePid, marker[1]]);
  }
});

for (const appear of [0, 600]) for (const late of appear ? [150, 800] : [150, 400, 800, 1500])
for (const readMs of [20, 300]) test(`window at ${appear}, URL +${late}, read ${readMs}`, options, async t => {
  const { open, trees, opens } = await fixture(t);
  const result = await open((_, ms) => ms < appear ? { ...previous, readMs } :
    { front: true, noURL: ms < appear + late, readMs });
  t.diagnostic(`url ${appear} ${late} ${readMs}: ${Math.round(result.ms)} ms, ${trees.join(',')}, ${confirmed.test(result.text) ? 'handle' : 'unconfirmed'}`);
  assert.match(result.text, late <= 800 ? confirmed : /open unconfirmed .*no document URL/, result.text);
  assert.match(result.text, /button Done/);
  assert.equal(opens.length, 1);
});

for (const [name, above] of [
  ['CG helper', { row: { title: '', identityVerified: false, windowSubrole: undefined }, error: 'WINDOW_NOT_FOUND' }],
  ['panel', { row: { title: 'Fonts', windowSubrole: 'AXFloatingWindow' }, noURL: true }],
  ['restored document', { row: { title: 'Notes.txt', windowSubrole: 'AXStandardWindow' } }],
  ['dialog', dialog],
  ['sheet', { ...dialog, row: { ...dialog.row, windowSubrole: 'AXSheet' } }],
]) test('ready file behind a new ' + name, options, async t => {
  const { open, verifies, trees } = await fixture(t);
  const result = await open(() => ({ above, front: true }));
  t.diagnostic(`front ${name}: ${Math.round(result.ms)} ms, ${trees.join(',')}, ${confirmed.test(result.text) ? 'handle' : 'unconfirmed'}`);
  assert.match(result.text, confirmed, result.text);
  assert.deepEqual(verifies, ['102']);
  assert.deepEqual(trees, ['102']);
});

test('a previously open named document beats a new front dialog', options, async t => {
  const { open, trees } = await fixture(t);
  const result = await open(() => ({ above: dialog, row: { windowId: '101' } }));
  assert.match(result.text, confirmed, result.text);
  assert.deepEqual(trees, ['101']);
});

for (const title of ['', 'Untitled', 'Second.txt — Edited'])
test('a temporary title waits for the document: ' + JSON.stringify(title), options, async t => {
  const { open, trees } = await fixture(t);
  const result = await open((_, ms) => ms < 300 ? { front: true, noURL: true, row: { title } } : { front: true });
  t.diagnostic(`title "${title}": ${Math.round(result.ms)} ms, ${trees.join(',')}, ${confirmed.test(result.text) ? 'handle' : 'unconfirmed'}`);
  assert.match(result.text, confirmed, result.text);
  assert.ok(trees.length > 1);
});

test('missing subrole alone does not end the URL wait', options, async t => {
  const { open, trees } = await fixture(t);
  const result = await open(n => n === 1 ? { noURL: true, row: { title: '', windowSubrole: undefined } } : {});
  assert.match(result.text, confirmed, result.text);
  assert.deepEqual(trees, ['102', '102']);
});

for (const when of ['ready', 'no URL', 'between passes'])
test('target touch keeps the last open_file tree: ' + when, options, async t => {
  const { open, trees, verifies, polls } = await fixture(t);
  const result = await open(n => when === 'between passes'
    ? n === 1 ? { noURL: true } : { signal: { personTookOver: true } }
    : { noURL: when !== 'ready', treeSignal: { personTookOver: true } });
  assert.match(result.text, when === 'ready' ? confirmed : /open unconfirmed .*no document URL/, result.text);
  assert.match(result.text, /button Done/);
  assert.doesNotMatch(result.text, /PERSON_TOOK_OVER/);
  assert.deepEqual(trees, ['102']);
  assert.deepEqual(verifies, ['102']);
  assert.equal(polls.length, when === 'between passes' ? 2 : 1);
});

test('a slow unconfirmed read leaves the earlier file handle usable', options, async t => {
  const { f, open, nonces } = await fixture(t);
  const first = await open(() => ({ row: previous.row }), 'First.txt');
  const handle = first.text.match(/__sleightOpenedApp\d+/)?.[0];
  assert.ok(handle);
  const second = await open(() => ({ noURL: true, readMs: 600 }));
  const read = await f.call('js', { code: `await ${handle}.getAXState({disableDiffing:true})` });
  assert.match(plain(read.result), /First\.txt/, plain(read.result));
  assert.equal(nonces.size, 1);
  assert.match(second.text, /button Done/);
});

test('a new extensionless window beats an old exact title from another folder', options, async t => {
  const { open, trees, f } = await fixture(t);
  f.patch({ title: 'Second.txt', windowSubrole: 'AXStandardWindow' });
  const result = await open(() => ({ behind: true, oldTitle: 'Second.txt', row: { title: 'Second' } }));
  assert.match(result.text, confirmed, result.text);
  assert.deepEqual(trees, ['102']);
});

for (const error of ['AX_UNAVAILABLE', 'IDENTITY_UNVERIFIED'])
test('a half-built window must pass fresh verification after ' + error, options, async t => {
  const { open, trees, verifies } = await fixture(t);
  const result = await open(n => n === 1 ? { ...pending, error } : {});
  assert.match(result.text, confirmed, result.text);
  assert.deepEqual(verifies, ['102', '102']);
  assert.deepEqual(trees, ['102']);
});

// The helper refuses with this when the frame it was given is out of date.
const growing = when => ({ refuse: when, code: 'IDENTITY_CHANGED', step: 'bounds' });
for (const when of ['verifyWindowIdentity', 'getAXState'])
test('a window still growing at ' + when + ' is looked at again', options, async t => {
  const { open, opens, polls } = await fixture(t);
  const result = await open(n => n < 3 ? growing(when) : {});
  assert.match(result.text, confirmed, result.text);
  assert.equal(polls.length, 3);
  assert.equal(opens.length, 1);
});
test('a window that never stops moving gets no handle', options, async t => {
  const { open } = await fixture(t);
  const result = await open(() => growing('verifyWindowIdentity'));
  assert.match(result.text, /IDENTITY_CHANGED.*step=bounds/, result.text);
  assert.doesNotMatch(result.text, confirmed);
});
for (const step of ['pid', 'process-start', 'window-id', 'title'])
test('a changed ' + step + ' still ends the open at once', options, async t => {
  const { open, polls, trees } = await fixture(t);
  const result = await open(() => ({ ...growing('verifyWindowIdentity'), step }));
  assert.match(result.text, /IDENTITY_CHANGED/, result.text);
  assert.doesNotMatch(result.text, confirmed);
  assert.equal(polls.length, 1);
  assert.deepEqual(trees, []);
});

test('a rejected AX owner cannot be treated as a half-built window', options, async t => {
  const { open, polls, trees } = await fixture(t);
  const result = await open(n => n === 1 ? { ...pending, error: 'IDENTITY_UNVERIFIED',
    windowBinding: { windowId: 102, bounds: [0, 0, 800, 600], onScreen: true, axMatch: 'none', step: 'candidates' } } : {});
  assert.match(result.text, /IDENTITY_UNVERIFIED/);
  assert.equal(polls.length, 1);
  assert.deepEqual(trees, []);
});

for (const signal of ['Stop', 'host Escape', 'takeover during inventory', 'takeover during verification'])
test('mid-wait ' + signal + ' stops before the next driver request', options, async t => {
  let stop;
  const runtimeHandClient = { enabled: false, beginGlideStop: async () => () => {}, showPersonInput: async () => () => {},
    setGlideSessionStop(callback) { stop = callback; }, close() {} };
  const { open, f, polls, verifies, trees } = await fixture(t, { runtimeHandClient });
  const result = await open(n => {
    if (n === 1) return pending;
    if (signal === 'Stop') stop();
    if (signal === 'host Escape') f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } });
    if (signal === 'takeover during inventory') return { signal: { personTookOver: true } };
    if (signal === 'takeover during verification') return { verifySignal: { personTookOver: true } };
    return {};
  });
  assert.doesNotMatch(result.text, confirmed);
  assert.equal(polls.length, 2);
  assert.equal(verifies.length, signal === 'takeover during verification' ? 2 : 1);
  assert.deepEqual(trees, []);
  if (signal.startsWith('takeover')) assert.match(result.text, /PERSON_TOOK_OVER|person changed/);
});

test('host Escape during a hidden picture ends the outer open and ignores a late reply', options, async t => {
  const { f, open } = await fixture(t, { pictures: true });
  const result = await open(() => ({ body: noText, shotMs: 100, onShot: () =>
    f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }) }));
  await delay(150);
  assert.equal(shots(f).length, 1);
  assert.doesNotMatch(result.text, confirmed);
  assert.match(result.text, /stop|cancel|interrupt/i);
  assert.deepEqual(result.images, []);
});
