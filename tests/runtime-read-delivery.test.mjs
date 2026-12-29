import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fork } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createOwnRuntime, MAC_RENDERER_RETAINED_NOTICE } from '../plugins/sleight/lib/runtime-select.mjs';
import { REPL_NODE_UNSUPPORTED } from '../plugins/sleight/lib/repl/client.mjs';
import { createReplClient } from '../plugins/sleight/lib/repl/client.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { replayBridge } from '../plugins/sleight/lib/replay.mjs';
import { formFixture } from './fixtures/runtime-helpers.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { MAC_DRIVER_READ_NOTICES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { numberedTree } from '../plugins/sleight/lib/tree-fields.mjs';
import { createResultBudget } from '../plugins/sleight/lib/result-budget.mjs';

const worker = { skip: !process.allowedNodeEnvironmentFlags.has('--allow-net') && REPL_NODE_UNSUPPORTED, timeout: 10000 };
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.example.Editor',
  app: 'Editor', title: 'Draft', identityVerified: true, bounds: { x: 0, y: 0, width: 800, height: 600 } };
const before = 'Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 button Add\n\t2 text Ready\n\t3 button Cancel, ID: cancel';
const banner = before.replace('3 button Cancel, ID: cancel', '3 button Undo Banner $500, ID: banner\n\t4 button Cancel, ID: cancel');
const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
const staleTarget = /not done \(STALE_READ\)/;
const screenshotNumberNotice = /prior element numbers.*fresh AX read.*getAXStateAndScreenshot/i;

// The stub retains the same objects through typing, focus and appended content.
// Undo inserts a new object above Cancel. Navigation replaces the web subtree.
function addresses(text) {
  const ids = text === banner ? [1,2,3,5,4] : text.includes('button Confirm arrival, ID: confirm')
    ? [1,2,3,11,12,13,14,15,16,17,10] : [...text.matchAll(/^\t*\d+ /gm)].map((_,i) => i+1);
  return { [Symbol.for('sleight.rowKeys')]: () => [ids] };
}

async function outcomeFixture(t, options = {}) {
  let readId = 0, captureId = 0;
  let tree=options.tree ?? before;
  const requests = [], observed = { ...window, ...options.window, onScreen: options.onScreen ?? true, minimized: false };
  const image = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', mimeType: 'image/png' };
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }), async restart() {}, async close() {}, async request(method, params) {
    requests.push([method, structuredClone(params)]);
    options.onRequest?.(method, params, observed);
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') return { app: { id: observed.bundleId, name: observed.app, pid: observed.pid, processStart: observed.processStart }, windows: [observed] };
    if (method === 'verifyWindowIdentity') return { window: observed };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    if (method === 'personState') return { token: 'fixture', personTookOver: false };
    if (method === 'getAXState') return { window: observed, ...addresses(tree), text: tree, readId: ++readId, truncated: false,
      ...options.root ? { rootGeneration: options.root() } : {} };
    if (options.mobile && ['getScreenshot', 'getAXStateAndScreenshot'].includes(method))
      return { window: observed, ...mobilePicture(params.scale), coordinateReadId: ++captureId,
        ...method === 'getAXStateAndScreenshot' ? { text: tree, readId: ++readId, truncated: false } : {} };
    if (method === 'getScreenshot') return { window: observed, screenshot: options.image?.(params.scale) ?? image, coordinateReadId: ++captureId };
    if (method === 'getAXStateAndScreenshot') return { window: observed, screenshot: image,
      ...addresses(tree), text: tree, readId: ++readId, coordinateReadId: options.image ? ++captureId : readId, truncated: false };
    if (options.image && ['scroll', 'drag'].includes(method)) return { window: observed, delivery: 'sent-unverified' };
    if (options.nativeCaptureRequired && method === 'click' && Array.isArray(params.args[0]) && params.coordinateReadId === undefined)
      throw Object.assign(Error('TARGET_CHANGED step=coordinate-map-missing'), { code: 'TARGET_CHANGED', delivery: 'not-sent', retry: 'read-first' });
    if (method === 'click' && options.afterClick) tree=options.afterClick(tree,params);
    if (method === 'setValue' && options.afterSetValue) tree=options.afterSetValue(tree,params);
    if (method === 'click') return { window: observed, ...options.delivery === 'sent-unverified' ? {...addresses(tree), text: tree, readId: ++readId, truncated:false} : {}, delivery: options.delivery ?? 'unknown', retry: 'read-first' };
    if (method === 'setValue' && options.reflectWrites) {
      const [n,value]=params.args;
      tree=tree.split('\n').map(line=>Number(/^\t*(\d+) /.exec(line)?.[1])===n
        ? line.replace(/, Value:.*$/,'')+', Value: '+value : line).join('\n');
    }
    if (method === 'typeText' && options.deferTyping) return { window: observed, delivery: 'sent-unverified' };
    if (['typeText', 'setValue', 'pressKey'].includes(method)) return { window: observed, ...addresses(tree), text: tree, readId: ++readId, truncated:false, delivery: 'sent-unverified' };
    assert.fail(method);
  } };
  const inputRegistrar = await prepareMacInputRegistrar(driver, 'a'.repeat(64));
  const f = fixture(t, { ...options, realSafety: true, driver, inputRegistrar });
  f.runtime.safety.setPolicy({ checkPause() {}, inspectHelperStep:()=>true, beforeAction: ({ args }) => ({ args }) });
  const acquired = await f.js('let app = await cua.getApp(' + JSON.stringify(observed.app) + ');');
  assert.equal(acquired.isError, false, text(acquired));
  return { ...f, driverRequests: requests, changeTree: value => { tree = value; } };
}


for (const saved of [true, false]) test('opens21 review shows the ' + (saved ? 'saved' : 'second identical') + ' point capture', worker, async t => {
  const image = scale => ({ mimeType: 'image/png', data: scale === 'point' ? 'iVBORw0KGgo=' : 'iVBORw0KGgoAAA==' });
  const f = await outcomeFixture(t, { transport: true, delivery: 'sent-unverified', image });
  const first = await f.js('await app.getScreenshot({scale:"pixel"});');
  assert.ok(first.content.some(item => item.type === 'image' && item.data === image('pixel').data), text(first));
  const keep = 'let p = await app.getScreenshot({scale:"point",emit:false});';
  if (saved) await f.js(keep);
  const shown = await f.js(saved ? 'await nodeRepl.emitImage(p);' : keep + 'await app.getScreenshot({scale:"point"});');
  assert.ok(shown.content.some(item => item.type === 'image' && item.data === image('point').data), text(shown));
  await f.js('await app.click([600,400]); void 0;');
  assert.equal(f.driverRequests.find(([name]) => name === 'click')?.[1].coordinateReadId, saved ? 2 : 3);
});

const pointImage = 'iVBORw0KGgo=', pixelImage = 'iVBORw0KGgoAAA==';
const shot = (scale = 'point', emit = true) => 'await app.getScreenshot({scale:"' + scale + '",emit:' + emit + '});';
const clickPoint = 'await app.click([600,400]); void 0;';
const clickFrames = f => f.driverRequests.filter(([method]) => method === 'click').map(([, p]) => p.coordinateReadId);
const shotFixture = (t, options) => outcomeFixture(t, { transport: true, delivery: 'sent-unverified',
  image: scale => ({ mimeType: 'image/png', data: scale === 'pixel' ? pixelImage : pointImage }), ...options });
function checkImage(reply, data) {
  assert.equal(reply.isError, false, text(reply));
  assert.deepEqual(reply.content.filter(item => item.type === 'image'), [{ type: 'image', data, mimeType: 'image/png' }]);
}

test('shot21 replay images stay internal and hand back without a shown picture', worker, async t => {
  const internal = [];
  const f = await shotFixture(t, { replay: { onReply: msg => {
    if (String(msg.id).startsWith('sleight-replay-') && msg.result?.content)
      internal.push(...msg.result.content.filter(item => item.type === 'image').map(item => item.data));
  } } });
  async function run(ok, ...steps) {
    const reply = await f.call('replay', { allowPositions: true, script: { sleightReplay: 1,
      steps: steps.map(code => ({ tool: 'js', args: { code } })) } });
    assert.deepEqual(reply.content.map(item => item.type), ['text']);
    assert.equal(JSON.parse(text(reply)).ok, ok, text(reply));
    await new Promise(resolve => setImmediate(resolve)); // Let replay release its busy guard.
  }
  const emit = 'await nodeRepl.emitImage(earlier);';
  await f.js('let earlier = ' + shot('pixel', false));
  checkImage(await f.js(shot()), pointImage);
  await run(true, emit);
  await f.js(clickPoint);
  f.delivery('held');
  await f.js(emit);
  f.delivery('success');
  await run(true, shot('pixel'), shot('point', false) + 'void 0;', clickPoint);
  f.completeDelivery();
  await f.js(clickPoint);
  checkImage(await f.js(emit), pixelImage);
  await f.js(shot('point', false) + 'void 0;');
  await f.js(clickPoint);
  await run(false, 'throw Error("fixture stop");');
  await f.js(clickPoint);
  assert.deepEqual(internal, [pixelImage, pixelImage]);
  assert.deepEqual(clickFrames(f), [2, 4, 4, 1, 5]);
});

for (const equal of [false, true]) test('shot21 saved image wins over a newer private capture, equal bytes=' + equal, worker, async t => {
  const f = await shotFixture(t, equal ? { image: () => ({ mimeType: 'image/png', data: pointImage }) } : {});
  await f.js(shot('pixel'));
  await f.js('let p = ' + shot('point', false));
  await f.js(shot('pixel'));
  checkImage(await f.js('await nodeRepl.emitImage(p);'), pointImage);
  await f.js(clickPoint);
  await f.js(shot('point', false) + 'void 0;');
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [2, 2]);
});

for (const emitFirst of [true, false]) test('shot21 identical captures at two scales, emit first=' + emitFirst, worker, async t => {
  const f = await shotFixture(t, { image: () => ({ mimeType: 'image/png', data: pointImage }) });
  await f.js(shot());
  const code = 'let a = ' + shot('pixel', false) + 'let b = ' + shot('point', false);
  checkImage(await f.js(code + 'await nodeRepl.emitImage(' + (emitFirst ? 'a' : 'b') + ');'), pointImage);
  await f.js(clickPoint);
  await f.js(shot('pixel', false) + 'void 0;');
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), emitFirst ? [2, 2] : [3, 3]);
});

test('shot21 the last of two identical emissions owns the coalesced picture', worker, async t => {
  const f = await shotFixture(t, { image: () => ({ mimeType: 'image/png', data: pointImage }) });
  const code = 'let a = ' + shot('pixel', false) + 'let b = ' + shot('point', false);
  checkImage(await f.js(code + 'await nodeRepl.emitImage(b); await nodeRepl.emitImage(a);'), pointImage);
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [1]);
});

test('shot21 a changed object cannot displace the original in a coalesced picture', worker, async t => {
  const f = await shotFixture(t);
  checkImage(await f.js(shot('pixel')), pixelImage);
  await f.js('let p = ' + shot('pixel', false));
  checkImage(await f.js(shot() + 'p.data = "' + pointImage + '"; await nodeRepl.emitImage(p);'), pointImage);
  await f.js(shot('pixel', false) + 'void 0;');
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [3]);
});

for (const privateScale of ['point', 'pixel']) test('shot21 private ' + privateScale + ' coordinates stay in that cell', worker, async t => {
  const f = await shotFixture(t);
  await f.js(shot(privateScale === 'pixel' ? 'point' : 'pixel'));
  await f.js(shot(privateScale, false) + clickPoint);
  await f.js(clickPoint);
  await f.js(shot(privateScale));
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [2, 1, 3]);
});

test('shot21 a private combined read after reacquisition keeps the shown scale', worker, async t => {
  const f = await shotFixture(t);
  await f.js(shot('pixel'));
  await f.js('app = await cua.getApp("Editor"); let pair = await app.getAXStateAndScreenshot({scale:"point",emit:false});');
  await f.js(clickPoint);
  await f.js(shot('pixel'));
  await f.js('pair.screenshot');
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [1, 2]);
});

test('shot21 a failed write leaves the previous picture in force', worker, async t => {
  const f = await shotFixture(t);
  checkImage(await f.js(shot()), pointImage);
  f.delivery('failed');
  checkImage(await f.js(shot('pixel')), pixelImage);
  f.delivery('success');
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [1]);
});

test('shot21 two saved images in one write follow displayed order', worker, async t => {
  const f = await shotFixture(t);
  await f.js('let a = ' + shot('point', false) + 'let b = ' + shot('pixel', false));
  const reply = await f.js('await nodeRepl.emitImage(b); await nodeRepl.emitImage(a);');
  assert.deepEqual(reply.content.filter(i => i.type === 'image').map(i => i.data), [pixelImage, pointImage]);
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [1]);
});

test('shot21 a late callback cannot undo a newer write of an older picture', worker, async t => {
  const f = await shotFixture(t);
  await f.js('let p = ' + shot('point', false));
  f.delivery('held');
  await f.js(shot('pixel'));
  f.delivery('success');
  checkImage(await f.js('p'), pointImage);
  f.completeDelivery();
  await f.js(clickPoint);
  f.delivery('failed');
  await f.js(shot('pixel'));
  f.delivery('success');
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [1, 1]);
});

for (const code of ['await nodeRepl.emitImage({...p});', 'p.data = "' + pointImage + '"; await nodeRepl.emitImage(p);'])
test('shot21 only the unchanged original can identify its frame, ' + code, worker, async t => {
  const f = await shotFixture(t);
  await f.js(shot());
  await f.js('let p = ' + shot('pixel', false));
  assert.ok((await f.js(code)).content.some(item => item.type === 'image'));
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [1]);
});

for (const [method, args] of [['click', '[600,400]'], ['scroll', '[40,30],"down",1'], ['drag', '[10,20],[30,40]']])
test('shot21 evicted frame is still named for ' + method, worker, async t => {
  const f = await shotFixture(t, { onRequest(name, params) {
    if (name === method && params.coordinateReadId === 1)
      throw Object.assign(Error('CAPTURE_GEOMETRY_REQUIRED'), { code: 'CAPTURE_GEOMETRY_REQUIRED', delivery: 'not-sent' });
  } });
  await f.js('let p = ' + shot('point'));
  await f.js('for (let n=0;n<17;n++) {' + shot('pixel', false) + '} void 0;');
  const action = 'await app.' + method + '(' + args + '); void 0;';
  const result = await f.js(action);
  assert.deepEqual(f.driverRequests.filter(([name]) => name === method).map(([,p]) => p.coordinateReadId), [1]);
  assert.equal(result.isError, true, text(result));
  assert.match(text(result), /CAPTURE_GEOMETRY_REQUIRED|No usable screenshot|Call getScreenshot/);
  await f.js(shot('pixel'));
  await f.js('await nodeRepl.emitImage(p);');
  await f.js(action);
  assert.equal(f.driverRequests.findLast(([name]) => name === method)[1].coordinateReadId, 1);
});

for (const change of ['root', 'helper']) test('shot21 delayed and saved images stay with their ' + change, worker, async t => {
  let root = 1;
  const f = await shotFixture(t, { root: () => root });
  checkImage(await f.js(shot()), pointImage);
  f.delivery('held');
  await f.js('let p = ' + shot('pixel'));
  f.delivery('success');
  if (change === 'helper') f.runtime.safety.helperRestarted();
  else root++;
  await f.js('app = await cua.getApp("Editor");');
  checkImage(await f.js(shot()), pointImage);
  f.completeDelivery();
  await f.js('p');
  await f.js(shot('pixel', false) + 'void 0;');
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [3]);
});

function mobilePicture(scale) {
  const ratio = scale === 'pixel' ? 2 : 1, width = 800 * ratio, height = 600 * ratio;
  const bytes = Buffer.alloc(40);
  bytes.writeUInt32BE(0x89504e47, 0); bytes.writeUInt32BE(0x0d0a1a0a, 4);
  bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  return { screenshot: { data: bytes.toString('base64'), mimeType: 'image/png' },
    capture: { note: `Screenshot frame: click positions in this ${width}x${height} window picture as they are, top left 0,0. Not for clicks: window on screen 0,0 800x600, scale ${ratio}x${ratio}.` } };
}
function mobileFixture(t, app = 'Simulator') {
  return shotFixture(t, { mobile: true, window: { app, bundleId: app === 'Simulator' ? 'com.apple.iphonesimulator' : 'com.apple.ScreenContinuity' },
    tree: 'Window: "Draft", App: ' + app + '.\n0 standard window Draft\n1 menu bar\n\t2 File' });
}
const settle = 'await app.click([600,400]); await app.getAXStateAndScreenshot({scale:"pixel"});';
for (const write of ['success', 'failed', 'held']) test('shot21 mobile settled image follows the outer write, ' + write, worker, async t => {
  const f = await mobileFixture(t);
  await f.js(shot('pixel'));
  f.delivery(write);
  const reply = await f.js(settle);
  f.delivery('success');
  checkImage(reply, mobilePicture('point').screenshot.data);
  await f.js(clickPoint);
  if (write === 'held') {
    await f.js(shot('pixel'));
    f.completeDelivery();
    await f.js(clickPoint);
  }
  assert.deepEqual(clickFrames(f), write === 'held' ? [1, 1, 5] : [1, write === 'failed' ? 1 : 4]);
  assert.ok(text(reply).includes(mobilePicture('point').capture.note), text(reply));
  assert.doesNotMatch(text(reply), /1600x1200/);
});

test('shot21 mobile identical settled capture keeps the final ID', worker, async t => {
  const f = await mobileFixture(t);
  await f.js(shot('pixel'));
  checkImage(await f.js(settle.replace('pixel', 'point')), mobilePicture('point').screenshot.data);
  await f.js(clickPoint);
  assert.deepEqual(clickFrames(f), [1, 3]);
});

for (const first of ['point', 'pixel']) test('shot21 mobile swipe uses shown ' + first + ' dimensions and ID', worker, async t => {
  const f = await mobileFixture(t, first === 'pixel' ? 'Simulator' : 'iPhone Mirroring');
  const second = first === 'pixel' ? 'point' : 'pixel';
  const swipe = 'await app.scroll([400,300],"down",0.5); void 0;';
  await f.js(shot(first));
  await f.js('let saved = ' + shot(second, false));
  await f.js(swipe);
  await f.js('await nodeRepl.emitImage(saved);');
  await f.js(shot(first, false) + swipe);
  await f.js(swipe);
  const endpoints = scale => scale === 'pixel' ? [[800,825],[800,435]] : [[400,412.5],[400,217.5]];
  assert.deepEqual(f.driverRequests.filter(([name]) => name === 'drag').map(([,p]) => [p.coordinateReadId, p.args]),
    [[1, endpoints(first)], [3, endpoints(first)], [2, endpoints(second)]]);
});

test('GLR1A a fresh delivered diff clears unknown input with its retained row grants', worker, async t => {
  const tree = before + '\n' + Array.from({ length: 70 }, (_, i) => '\t' + (i + 4) + ' text Stable row ' + i).join('\n');
  const f = await outcomeFixture(t, { compactReads: true, tree });
  assert.equal((await f.js('await app.click(1); void 0;')).isError, false);
  const compact = await f.js('await app.getAXState();');
  assert.match(text(compact), /no change since/);
  assert.equal((await f.js('await app.click(1); void 0;')).isError, false);
  await f.js('await app.getAXState({disableDiffing:true});');
  assert.equal((await f.js('await app.click(1); void 0;')).isError, false);
  assert.equal(f.driverRequests.filter(([method]) => method === 'click').length, 3);
});

test('UC2D2 ordinary input replies permit two inputs inside one real worker cell', worker, async t => {
  const f = await outcomeFixture(t, {delivery: 'sent-unverified'});
  const result = await f.js('await app.click(1); await app.typeText("x"); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(f.driverRequests.filter(([method]) => ['click', 'typeText'].includes(method)).map(([method]) => method), ['click', 'typeText']);
});

test('GNAVR1 the parent projects only the delivered navigation reply and keeps its next-click binding', worker, async t => {
  const departure = [
    'Window: "Draft", App: Editor.',
    '0 standard window Draft',
    '\t1 toolbar',
    '\t\t2 button Go back, ID: back, Help: Show the previous page in the current tab without closing the current window',
    '\t3 web area Departure, URL: https://example.test/departure',
    '\t\t4 link Visit arrival, ID: arrival',
    '\t\t5 text Departure note',
    '\t\t6 text Itinerary',
    '\t\t7 text Details',
    '\t\t8 text Schedule',
    '\t9 close button',
  ].join('\n');
  const arrival = departure.replace('Departure, URL: https://example.test/departure', 'Arrival, URL: https://example.test/arrival')
    .replace('link Visit arrival, ID: arrival', 'button Confirm arrival, ID: confirm')
    .replace('\t9 close button', '\t\t9 text Arrival detail\n\t10 close button');
  const replay = async (leanNavigationReplies, grantedValues = []) => {
    const f = await outcomeFixture(t, {
      tree: departure, delivery: 'sent-verified', compactReads: false, directMode: false,
      afterClick: () => arrival,
      runtimeFactory: options => createOwnRuntime({ ...options, leanNavigationReplies }),
    });
    f.runtime.safety.grantedSensitiveValues = () => new Set(grantedValues);
    const result = await f.js('await app.click(4); await app.getAXState(); void 0;');
    assert.equal(result.isError, false, text(result));
    assert.match(text(result), /11 button Confirm arrival/);
    const next = await f.js('await app.click(11); void 0;');
    assert.equal(next.isError, false, text(next));
    const stale = await f.js('await app.click(4); void 0;');
    assert.match(text(stale), /STALE_ELEMENT|read again/i);
    assert.equal(f.driverRequests.filter(([method]) => method === 'click').length, 2);
    return { result: text(result), inputs: f.driverRequests.filter(([method]) => method === 'click').map(([, params]) => params.args) };
  };
  const full = await replay(false), lean = await replay(true);
  assert.match(full.result, /2 button Go back/);
  assert.doesNotMatch(lean.result, /2 button Go back/);
  assert.match(lean.result, /unchanged chrome rows: 2, 9\./);
  assert.doesNotMatch(lean.result, /<-/);
  assert.match(lean.result, /11 button Confirm arrival/);
  assert.deepEqual(lean.inputs, full.inputs);
  assert.deepEqual(lean.inputs, [[4], [4]]);
  assert.deepEqual(await replay(true, ['842']), lean);
  // A value retained from an earlier grant can collide with generated row references.
  const guarded = await replay(true, ['2, 9']);
  assert.equal(guarded.result, full.result, 'a matching row reference keeps the full, privacy-checked tree');
  assert.deepEqual(guarded.inputs, full.inputs);
});



const surveyTree = [before, ...Array.from({ length: 15 }, (_, i) => `\t${i + 4} text Survey item ${i + 1}`),
  '\t19 text field (collapsed, settable) Reference code'].join('\n');


test('D194: combined read after a key stops the next input even when the target became visible', worker, async t => {
  let keys = 0, combined = 0, published = 0;
  const f = await outcomeFixture(t, { onScreen: false, onRequest(method, params, observed) {
    if (method === 'pressKey' && ++keys === 1) observed.onScreen = true;
    if (method === 'getAXStateAndScreenshot') {
      combined++;
      if (params.desktopObservation === true) throw Object.assign(Error('ACTION_UNSUPPORTED'), {
        code: 'ACTION_UNSUPPORTED', reason: 'desktop-changed', delivery: 'sent-unverified', retry: 'read-first' });
      published++;
    }
  } });
  const result = await f.js('await app.pressKey("Return"); try { await app.getAXStateAndScreenshot(); } catch {} await app.pressKey("Return");');
  assert.deepEqual([keys, combined, published], [1, 1, 0], text(result));
  assert.equal(result.isError, true);
  assert.match(text(result), /desktop changed.*next=stop-tell-user/i);
});

test('GSS1 a displayed combined read supplies current numbers for the pictured window', worker, async t => {
  const f = await outcomeFixture(t);
  f.changeTree(surveyTree);
  const result = await f.js('await app.getAXStateAndScreenshot();');
  assert.equal(result.isError, false, text(result));
  assert.ok(result.content.some(item => item.type === 'image'));
  assert.match(text(result), /19 text field .*Reference code/);
  assert.doesNotMatch(text(result), screenshotNumberNotice);
  assert.equal((await f.js('await app.click(19); void 0;')).isError, false);
  assert.deepEqual(f.driverRequests.filter(([method]) => method === 'click').map(([, params]) => params.args), [[19]]);
});

function fixture(t, { admissionRead = false, realSafety = false, project = result => result, transport = false, runtimeFactory = createOwnRuntime, replay,
  afterAction = () => banner, readPatch = () => ({}), localToolOptions, initial = before, driver: fixtureDriver, inputRegistrar, compactReads, driverMessage, actionTiming, directMode, deferActionRead = false } = {}) {
  let next = 0, readId = 0, current = initial, failRead = false, replyPatch = {}, buffer = '';
  let delivery = 'success', actionFault;
  const requests = [], children = [], pending = new Map(), workerReplies = [], unwritten = [];
  const runtime = runtimeFactory({
    inputRegistrar, compactReads, direct: directMode,
    driver: fixtureDriver ?? { async request(method, params) {
      requests.push([method, params]);
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart, running: true }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'getAXState') return { window, ...addresses(current), text: current, readId: ++readId, truncated: false };
      assert.fail('unregistered input reached real driver: ' + method);
    }, async restart() {}, async close() {} },
    lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture-token' }), renewGrant() {}, renew() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false },
    localToolOptions,
    replOptions: { environment: () => ({}), spawn: (...args) => {
      const child = fork(...args); children.push(child);
      child.on('message', message => { driverMessage?.(message); if (message?.type === 'result') workerReplies.push(message.result); });
      return child;
    } },
  });
  t.after(async () => { await runtime.close(); for (const child of children) assert.notEqual(child.exitCode ?? child.signalCode, null); });
  // Production preview refuses input. Replace only that external admission seam
  // to exercise future input through the real parent's dispatcher and worker.
  if (!realSafety) runtime.safety.request = async (method, params, context) => {
    if (admissionRead && !['getApp', 'getAXState', 'getAXStateAndScreenshot', 'getScreenshot'].includes(method)) {
      context.observe({ window, ...addresses(current), text: current, readId: ++readId, truncated: false });
      params.readId = readId;
    }
    if (actionFault && !['getApp', 'getAXState', 'getAXStateAndScreenshot', 'getScreenshot'].includes(method)) throw actionFault;
    context.beforeRequest();
    requests.push([method, structuredClone(params)]);
    if (failRead && method === 'getAXState') throw Object.assign(Error('fixture read failure'), { code: 'AX_UNAVAILABLE' });
    if (['getApp', 'getAXState', 'getAXStateAndScreenshot'].includes(method))
      return { window, ...addresses(current), text: current, readId: ++readId, truncated: false, ...replyPatch, ...readPatch(readId, context) };
    current = afterAction(current, method, params);
    return { window, ...deferActionRead ? {} : { ...addresses(current), text: current }, readId: ++readId, truncated: false,
      delivery: 'sent-unverified', retry: 'read-first', ...actionTiming ? { timing: actionTiming } : {}, ...replyPatch };
  };
  const input = transport ? new PassThrough() : runtime.serverIn;
  const output = transport ? new PassThrough() : runtime.serverOut;
  if (transport) {
    // Hold only the final destination's acknowledgment. The real relay and own
    // transport still build, serialize and write their actual result objects.
    const write = output.write.bind(output);
    output.write = (bytes, callback) => {
      if (!callback) return write(bytes);
      const outcome = delivery;
      return write(bytes, error => {
        if (outcome === 'held') unwritten.push(failure => callback(failure ?? error));
        else callback(outcome === 'failed' ? Error('fixture write failed') : error);
      });
    };
    const route = replay && replayBridge({ input, output, acknowledgeOutput: true, ...replay });
    const bridge = runtime.createTransport(route?.clientOut ?? output);
    const relay = createRelay({ clientIn: route?.clientIn ?? input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
      nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
      permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
      changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
    t.after(async () => { await relay.close(); bridge.close(); route?.clientOut.destroy(); input.destroy(); output.destroy(); });
  }
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
      if (!transport) runtime.safety.guardResult(message);
      const result = transport ? message.result : runtime.safety.displayResult(message.id, project(message.result));
      // Module-only tests acknowledge here. Transport tests use the real final
      // output callback above, through the facade's delivery adapter.
      if (!transport) {
        if (delivery === 'held') unwritten.push(result);
        else runtime.safety.recordDelivery(result, delivery === 'failed' ? Error('fixture write failed') : undefined);
      }
      pending.get(message.id)?.(result); pending.delete(message.id);
    }
  });
  const call = (name, args = {}) => new Promise(resolve => {
    const id = ++next; pending.set(id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  return { runtime, requests, workerReplies, js: code => call('js', { code }), call,
    actionFault: value => { actionFault = value; },
    change: value => { current = value; }, failRead: value => { failRead = value; }, patchReply: value => { replyPatch = value; },
    delivery: value => { delivery = value; },
    completeDelivery: (error, index) => { for (const result of index === undefined ? unwritten.splice(0) : unwritten.splice(index, 1)) {
      if (transport) result(error); else runtime.safety.recordDelivery(result, error);
    } } };
}

test('D194: a switch on the second typing walk reaches the real parent and ends the call', worker, async t => {
  let sent = 0;
  const walks = [];
  const f = await outcomeFixture(t, { tree: before + '\n\t4 text field Search, Value: Old', deferTyping: true,
    onRequest(method, params) {
      if (method === 'typeText') sent++;
      if (sent && method === 'getAXState') {
        walks.push(params);
        if (walks.length === 2 && params.desktopObservation === true)
          throw Object.assign(Error('ACTION_UNSUPPORTED'), { code: 'ACTION_UNSUPPORTED', reason: 'desktop-changed',
            delivery: 'sent-unverified', retry: 'read-first' });
      }
    } });
  const result = await f.js('await app.typeText("Updated");');
  assert.equal(sent, 1);
  assert.equal(walks.length, 2, JSON.stringify([walks, text(result)]));
  assert.equal(walks[0].read, 'full');
  assert.equal(walks[1].read, undefined);
  assert.ok(walks.every(row => row.desktopObservation === true && row.settlePriorEffect === undefined));
  assert.equal(result.isError, true, text(result));
  assert.match(text(result), /desktop changed.*next=stop-tell-user/i);
  assert.equal(f.driverRequests.filter(([method]) => ['click', 'typeText', 'pressKey'].includes(method)).length, 1);
});

test('post-input loading and typing polls have separate clocks and deliver the reread', worker, async t => {
  // Loading follows the progress indicator row recognized in the X5 loading
  // receipts. Typing uses the ordinary focused text field from the AX reads.
  const field = before + '\n\t4 text field Search, Value: Old';
  for (const kind of ['loading', 'typing']) await t.test(kind, async child => {
    let first = false;
    const final = field.replace('Value: Old', 'Value: Updated');
    const f = fixture(child, { initial: field, admissionRead: true, afterAction: value => value, deferActionRead: true, actionTiming: { totalMs: 0, settleMs: 0 },
      readPatch(_id, context) {
        if (context.postRead) {
          first = true;
          return { text: kind === 'loading' ? field + '\n\t5 progress indicator Working' : field, settleMs: 0 };
        }
        return first ? { text: final } : {};
      } });
    await f.js('var app = await cua.getApp("Editor");');
    const result = await f.js(kind === 'loading' ? 'await app.click(1);' : 'await app.typeText("Updated");');
    assert.equal(result.isError, false, text(result));
    assert.match(text(result), /Value: Updated/);
    const [row] = result.timing.actions;
    const [read] = row.postReads;
    assert.ok(read[kind + 'PollMs'] >= (kind === 'loading' ? 290 : 690));
    assert.ok(read[kind === 'loading' ? 'typingPollMs' : 'loadingPollMs'] < 100);
    assert.ok(read.finalReadMs > 0 && read.finalReadMs <= read.fullReadMs);
    assert.ok(Math.abs(read.elapsedMs - read.nativeSettleMs - read.fullReadMs -
      read.loadingPollMs - read.typingPollMs - read.overheadMs) < 0.01);
  });
});

const compactTree = value => before.replace('text Ready', `text Value: ${value}`) +
  Array.from({ length: 30 }, (_, i) => `\n\t${i + 4} button Row ${i}, ID: row-${i}`).join('');

// GCK-C (D3): a read returned to the cell grants no number until a tree is shown.

test('GLR1A capped relay delivery retains its shown rows', worker, async t => {
  const projected = before.split('\n').slice(0, 4).join('\n') + '\nsleight: 1 tree lines omitted.';
  const f = fixture(t, { afterAction: value => value, project: result => ({ ...result, content: result.content.map(item =>
    item.type === 'text' && item.text === before ? { ...item, text: projected } : item) }) });
  const read = await f.js('let app = await cua.getApp("Editor");');
  assert.ok(text(read).includes(projected), text(read));
  assert.equal((await f.js('await app.click(1); void 0;')).isError, false);
});

test('GLR1A the real result budget displays the kept prefix and omits the tail', worker, async t => {
  const budget = createResultBudget({ platform: 'darwin', limit: 800 });
  let capped = false;
  // This budget fixes the legacy envelope. The delivery projection above also runs with the direct envelope.
  const f = fixture(t, { directMode: false, initial: compactTree('Ready'), compactReads: false, afterAction: value => value,
    project: result => capped ? { ...result, content: budget.apply(result.content) } : result });
  await f.js('let app = await cua.getApp("Editor");'); capped = true;
  const read = await f.js('await app.getAXState({disableDiffing:true}); void 0;');
  assert.match(text(read), /tree lines omitted/);
  assert.match(text(read), /1 button Add/);
  assert.doesNotMatch(text(read), /33 button Row 29/);
  assert.equal((await f.js('await app.click(1); void 0;')).isError, false);
  assert.deepEqual(f.requests.filter(([method]) => method === 'click').map(([, params]) => params.args), [[1]]);
});

test('GLR1A no-input helper refusal retains the last delivered read', worker, async t => {
  const f = await outcomeFixture(t, { delivery: 'sent-unverified' });
  const request = f.runtime.safety.request;
  let refuse = true;
  f.runtime.safety.request = async (method, ...args) => {
    if (method === 'hover' && refuse) {
      refuse = false;
      throw Object.assign(Error('fixture unsupported hover'), { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent' });
    }
    return request(method, ...args);
  };
  assert.equal((await f.js('await app.hover(1); void 0;')).isError, true);
  const result = await f.js('await app.click(1); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.equal(f.driverRequests.filter(([method]) => method === 'click').length, 1);
});


async function mutatedModule(relative, replacements) {
  const url = new URL(relative, import.meta.url);
  let source = readFileSync(url, 'utf8')
    .replace(/(from\s+)(['"])(\.[^'"]+)\2/g, (_, prefix, quote, path) => prefix + quote + new URL(path, url).href + quote)
    .replace(/new URL\((['"])(\.[^'"]+)\1, import.meta.url\)/g, (_, quote, path) => `new URL(${JSON.stringify(new URL(path, url).href)})`);
  for (const [from, to] of replacements) {
    assert.equal(source.split(from).length, 2, 'exactly one boundary mutation site');
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, 'boundary mutation must change the module');
    source = mutated;
  }
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}

test('UC2E2 error-result exclusion detects a broken boundary', worker, async t => {
  async function check(factory) {
    let error = false;
    const f = fixture(t, { runtimeFactory: factory, compactReads: true, initial: compactTree('Ready'),
      project: result => ({ ...result, isError: error }) });
    await f.js('let app = await cua.getApp("Editor");');
    error = true;
    const failed = await f.js('await app.getAXState(); void 0;');
    assert.equal(text(failed), compactTree('Ready'));
    error = false;
    assert.equal(text(await f.js('await app.getAXState(); void 0;')), compactTree('Ready'));
    assert.match(text(await f.js('await app.getAXState(); void 0;')), /no change since/);
  }
  await check(createOwnRuntime);
  const mutant = await mutatedModule('../plugins/sleight/lib/runtime-select.mjs', [
    ['allowDelivery: !result.isError || view.recovery &&\n        snapshots.every(row => !row.truncated && !projections.has(row)),', 'allowDelivery: true,'],
  ]);
  await assert.rejects(() => check(mutant.createOwnRuntime), { name: 'AssertionError' });
  t.diagnostic('production PASS; error delivery exclusion removed: FAIL (detected)');
});

for (const dispatch of [false, true]) test(`UC2E2 client strip detects a broken boundary, dispatch=${dispatch}`, worker, async t => {
  async function check(factory) {
    const requests = [];
    let readId = 0;
    const request = async (method, params) => {
      requests.push([method, params]);
      return { window, text: compactTree('Ready'), readId: ++readId, truncated: false,
        ...(method === 'getAXStateAndScreenshot' ? { screenshot: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } } : {}) };
    };
    const repl = factory({ platform: 'darwin', environment: () => ({}),
      driver: { request, async restart() {}, async close() {} }, admit: async () => true,
      ...(dispatch ? { dispatch: request } : {}) });
    t.after(() => repl.close());
    assert.equal((await repl.execute({ code: 'let app = await cua.getApp("Editor");' })).isError, false);
    for (const method of ['getAXState', 'getAXStateAndScreenshot']) {
      const result = await repl.execute({ code: `await app.${method}({disableDiffing:true}); void 0;` });
      assert.equal(result.isError, false, text(result));
      assert.equal(Object.hasOwn(requests.at(-1)[1], 'disableDiffing'), false);
    }
  }
  await check(createReplClient);
  const mutant = await mutatedModule('../plugins/sleight/lib/repl/client.mjs', [
    ["if (displayRead && requestParams && Object.hasOwn(requestParams, 'disableDiffing'))", 'if (false)'],
  ]);
  await assert.rejects(() => check(mutant.createReplClient), { name: 'AssertionError' });
  t.diagnostic('production PASS; client option strip removed: FAIL (detected)');
});

for (const transport of [false, true]) test(`UC2E compacts parent display, keeps worker reads whole, transport=${transport}`, worker, async t => {
  const f = fixture(t, { compactReads: true, transport, initial: compactTree('Ready'), afterAction: value => value });
  assert.equal((await f.js('let app = await cua.getApp("Editor");')).isError, false);
  f.change(compactTree('Changed'));
  const changed = await f.js('await app.getAXState(); void 0;');
  assert.match(text(changed), /^\+ \t2 text Value: Changed$/m);
  assert.doesNotMatch(text(changed), /button Row 0,/);
  assert.ok(text(f.workerReplies.at(-1)).includes(compactTree('Changed')), 'worker retains the full read');
  const unchanged = await f.js('const value = await app.getAXState(); nodeRepl.write(value.includes("button Row 29"));');
  assert.match(text(unchanged), /no change since/); assert.match(text(unchanged), /true/);
  assert.equal((await f.js('await app.click(2); void 0;')).isError, false, 'parent commits full current map from its diff');
  assert.ok(text(await f.js('await app.getAXState({disableDiffing:true}); void 0;')).includes(compactTree('Changed')));
  assert.ok(text(await f.js('await app.getAXStateAndScreenshot({disableDiffing:true}); void 0;')).includes(compactTree('Changed')));
  assert.equal(f.requests.some(([, p]) => Object.hasOwn(p, 'disableDiffing')), false, 'display option never reaches native protocol');
});

test('UC2E defaults to changed lines through the real transport', worker, async t => {
  const f = fixture(t, { transport: true, initial: compactTree('Ready') });
  await f.js('let app = await cua.getApp("Editor");');
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /no change since/);
});

test('UC2E runtime samples lean notice wording at startup', worker, async t => {
  const previous = process.env.SLEIGHT_PROMPT;
  let f;
  try {
    process.env.SLEIGHT_PROMPT = 'lean';
    f = fixture(t, { compactReads: true, initial: compactTree('Ready') });
  } finally {
    if (previous === undefined) delete process.env.SLEIGHT_PROMPT;
    else process.env.SLEIGHT_PROMPT = previous;
  }
  await f.js('let app = await cua.getApp("Editor");'); f.change(compactTree('Changed'));
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /sleight: lines changed since your last full tree/);
});

test('UC2E opted-in failed delivery, slices, caps and turn end do not advance compact baselines', worker, async t => {
  let cap = false;
  const f = fixture(t, { compactReads: true, initial: compactTree('Ready'), project: result => cap ?
    { ...result, content: result.content.map(item => item.type === 'text' && item.text.startsWith('Window:') ?
      { ...item, text: item.text.slice(0, 80) } : item) } : result });
  await f.js('let app = await cua.getApp("Editor");'); f.change(compactTree('Changed'));
  await f.js('let saved = await app.getAXState({emit:false}); nodeRepl.write(saved.slice(0,80));');
  cap = true; await f.js('await app.getAXState(); void 0;'); cap = false;
  f.delivery('failed'); await f.js('await app.getAXState(); void 0;'); f.delivery('success');
  const retry = await f.js('await app.getAXState(); void 0;');
  assert.equal(text(retry), compactTree('Changed'));
  await f.call('turn_ended');
  assert.equal(text(await f.js('await app.getAXState(); void 0;')), compactTree('Changed'));
});



test('retained renderer notes survive the worker and final delivery as result text', worker, async t => {
  const f = fixture(t, { transport: true });
  f.patchReply({ rendererAttributeChanged: true, rendererNotes: [
    'activation-cleanup-retained:assistive-technology-running',
    'activation-cleanup-retained:assistive-technology-running',
    'activation-cleanup-retained:PRIVATE APP CONTENT',
  ] });
  const result = await f.js('let app = await cua.getApp("Editor");');
  assert.equal(result.isError, false);
  assert.ok(text(result).includes(MAC_RENDERER_RETAINED_NOTICE));
  assert.equal(text(result).match(/activation-cleanup-retained:assistive-technology-running/g)?.length, 1);
  assert.doesNotMatch(text(result), /PRIVATE APP CONTENT/);
  assert.ok(text(result).includes(before));
});

test('a read without retained renderer notes adds no cleanup notice', worker, async t => {
  const f = fixture(t);
  f.patchReply({ rendererAttributeChanged: true, rendererNotes: ['tree-still-thin'] });
  const result = await f.js('let app = await cua.getApp("Editor");');
  assert.equal(result.isError, false);
  assert.equal(text(result).includes(MAC_RENDERER_RETAINED_NOTICE), false);
});





test('only a full intermediate read printed by code becomes the delivered map', worker, async t => {
  const f = fixture(t); await f.js('let app = await cua.getApp("Editor");');
  const result = await f.js('await app.getAXState(); await app.click(1);');
  assert.equal(result.isError, false, text(result));
  assert.match(text(result), /button Cancel/); assert.match(text(result), /Undo Banner \$500/);
});


const documentPayload = { version: 1, sections: [{ element: 2, text: 'element 2 cursor offset 4' }], needsPixels: false, protected: false };
const documentAt = offset => ({ ...documentPayload, sections: [{ element: 2, text: `element 2 cursor offset ${offset}` }] });

for (const reverse of [false, true]) test(`DT1G overlapping held cells preserve both window baselines, reverse=${reverse}`, worker, async t => {
  const f = fixture(t, { transport: true });
  const request = f.runtime.safety.request;
  let changed = false;
  f.runtime.safety.request = async (method, params, context) => {
    const result = await request(method, params, context);
    const other = params.selector === 'Other' || params.windowId === '202';
    return { ...result, text: other ? before.replaceAll('Draft', 'Other') : before,
      window: { ...window, windowId: other ? '202' : '101', title: other ? 'Other' : 'Draft' },
      document: documentAt(changed ? other ? 6 : 5 : 4) };
  };
  assert.equal((await f.js('let app = await cua.getApp("Editor"); let other = await cua.getApp("Other");')).isError, false);
  changed = true; f.delivery('held');
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 5/);
  assert.match(text(await f.js('await other.getAXState(); void 0;')), /cursor offset 6/);
  // Both actual final-write callbacks are pending before either is acknowledged.
  await new Promise(resolve => setImmediate(resolve));
  f.completeDelivery(undefined, reverse ? 1 : 0); f.completeDelivery(); f.delivery('success');
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 5/);
  assert.match(text(await f.js('await other.getAXState(); void 0;')), /cursor offset 6/);
  changed = false;
  for (const name of ['app', 'other']) {
    const result = text(await f.js(`await ${name}.getAXState(); void 0;`));
    assert.match(result, /cursor offset 4/); assert.doesNotMatch(result, /struct =/);
  }
});

test('DT1G js_reset clears document suppression and rejects old callbacks', worker, async t => {
  const f = fixture(t, { transport: true }); f.patchReply({ document: documentAt(4) });
  await f.js('let app = await cua.getApp("Editor");');
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 4/);
  f.patchReply({ document: documentAt(5) }); f.delivery('held');
  await f.js('await app.getAXState(); void 0;'); f.delivery('success');
  assert.notEqual((await f.call('js_reset')).isError, true);
  f.completeDelivery();
  assert.match(text(await f.js('let app = await cua.getApp("Editor");')), /cursor offset 5/);
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 5/);
});

test('DT1G equal-title windows with different blocks have distinct labels', worker, async t => {
  const f = fixture(t, { transport: true }), request = f.runtime.safety.request;
  let changed = false;
  f.runtime.safety.request = async (method, params, context) => {
    const result = await request(method, params, context);
    const other = params.selector === 'Other' || params.windowId === '202';
    return { ...result, window: { ...window, windowId: other ? '202' : '101' }, document: documentAt(other ? changed ? 7 : 5 : changed ? 6 : 4) };
  };
  await f.js('let app = await cua.getApp("Editor"); let other = await cua.getApp("Other");');
  const result = await f.js('await app.getAXState(); await other.getAXState(); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.match(text(result), /"Draft" \[101\]:[\s\S]*cursor offset 4/);
  assert.match(text(result), /"Draft" \[202\]:[\s\S]*cursor offset 5/);
  changed = true;
  const full = await f.js('await app.getAXState(); await other.getAXState(); void 0;');
  assert.match(text(full), /"Draft" \[101\]:\n\tdocument element 2\n\telement 2 cursor offset 6/);
  assert.match(text(full), /"Draft" \[202\]:\n\tdocument element 2\n\telement 2 cursor offset 7/);
});

test('DT1F S0, S1, S0 in display order resends the return to S0', worker, async t => {
  const f = fixture(t, { transport: true }); f.patchReply({ document: documentAt(4) });
  await f.js('let app = await cua.getApp("Editor");');
  const request = f.runtime.safety.request, offsets = [5, 4];
  f.runtime.safety.request = async (...args) => ({ ...await request(...args), document: documentAt(offsets.shift() ?? 4) });
  const result = await f.js('await app.getAXState(); await app.getAXState(); void 0;');
  assert.equal(result.isError, false, text(result));
  const blocks = result.content.filter(item => /cursor offset|struct =/.test(item.text ?? '')).map(item => item.text);
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /cursor offset 5/);
  assert.match(blocks[1], /cursor offset 4/);
  assert.doesNotMatch(text(result), /struct =/);
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 4/);
});

for (const outcome of ['held', 'failed']) test(`DT1F ${outcome} cell discards its scratch baseline`, worker, async t => {
  const f = fixture(t, { transport: true }); f.patchReply({ document: documentAt(4) });
  await f.js('let app = await cua.getApp("Editor");');
  f.patchReply({ document: documentAt(5) }); f.delivery(outcome);
  const result = await f.js('await app.getAXState(); await app.getAXState(); void 0;');
  const blocks = result.content.filter(item => /cursor offset|struct =/.test(item.text ?? '')).map(item => item.text);
  assert.match(blocks[0], /cursor offset 5/); assert.equal(blocks[1], 'struct =');
  f.delivery('success');
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 5/);
  f.completeDelivery(Error('fixture write failed'));
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 5/);
});

test('DT1F hidden reads never update the parent document baseline', worker, async t => {
  const f = fixture(t, { transport: true }); f.patchReply({ document: documentAt(4) });
  await f.js('let app = await cua.getApp("Editor");');
  f.patchReply({ document: documentAt(5) });
  assert.doesNotMatch(text(await f.js('await app.getAXState({emit:false}); void 0;')), /cursor offset|struct =/);
  f.patchReply({ document: documentAt(4) });
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 4/);
  f.patchReply({ document: documentAt(5) });
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 5/);
});

test('DT1F an unhealthy helper clears the parent document cache and invalidates pending delivery', worker, async t => {
  const f = fixture(t, { transport: true }); f.patchReply({ document: documentPayload });
  await f.js('let app = await cua.getApp("Editor");');
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /cursor offset 4/);
  f.patchReply({ document: documentAt(5) }); f.delivery('held'); await f.js('await app.getAXState(); void 0;');
  f.delivery('success'); f.patchReply({ unhealthy: true });
  const unhealthy = await f.js('await app.getAXState(); void 0;');
  assert.equal(unhealthy.isError, true); assert.match(text(unhealthy), /DRIVER_UNHEALTHY/);
  f.completeDelivery(); f.patchReply({ document: documentAt(5) });
  assert.match(text(await f.js('app = await cua.getApp("Editor"); void 0;')), /cursor offset 5/);
});

for (const changed of [false, true]) test(`DT1F two windows attribute every document item, changed=${changed}`, worker, async t => {
  const f = fixture(t, { transport: true });
  const request = f.runtime.safety.request;
  let changeOther = false;
  f.runtime.safety.request = async (method, params, context) => {
    const result = await request(method, params, context);
    const other = params.selector === 'Other' || params.windowId === '202';
    return { ...result, text: other ? before.replaceAll('Draft', 'Other') : before,
      window: { ...window, windowId: other ? '202' : '101', title: other ? 'Other' : 'Draft' },
      document: documentAt(other ? changeOther ? 6 : 5 : 4) };
  };
  const acquired = await f.js('let app = await cua.getApp("Editor"); let other = await cua.getApp("Other"); void 0;');
  assert.equal(acquired.isError, false, text(acquired));
  changeOther = changed;
  const result = await f.js('await app.getAXState(); await other.getAXState(); void 0;');
  assert.equal(result.isError, false, text(result));
  const blocks = result.content.filter(item => /cursor offset|struct =/.test(item.text ?? '')).map(item => item.text);
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /"Draft":[\s\S]*cursor offset 4/);
  assert.match(blocks[1], changed ? /"Other":[\s\S]*cursor offset 6/ : /"Other":[\s\S]*cursor offset 5/);
  t.diagnostic(`document items: ${blocks.map(block => Buffer.byteLength(block)).join(', ')} UTF-8 bytes`);
});

test('DT1F attribution that clips structure never establishes a parent baseline', worker, async t => {
  const f = fixture(t, { transport: true });
  const document = { ...documentPayload, sections: [{ element: 2, text: 'para P "😀"\n'.repeat(330).trimEnd() }] };
  const request = f.runtime.safety.request;
  f.runtime.safety.request = async (method, params, context) => {
    const result = await request(method, params, context);
    const other = params.selector === 'Other' || params.windowId === '202';
    const title = other ? 'Other document' : 'Draft document';
    return { ...result, text: before.replaceAll('Draft', title),
      window: { ...window, title, windowId: other ? '202' : '101' },
      document: other ? documentAt(6) : document };
  };
  const result = await f.js('let app = await cua.getApp("Editor"); let other = await cua.getApp("Other"); void 0;');
  assert.equal(result.isError, false, text(result));
  const block = result.content.find(item => item.text?.startsWith('"Draft document":'))?.text;
  assert.ok(block); assert.ok(block.length <= 4000); assert.match(block, /more\)/);
  assert.doesNotMatch(text(await f.js('await app.getAXState(); void 0;')), /struct =/);
});

for (const mode of ['guard-suppressed', 'capped']) test(`DT1E ${mode} structure is sent in full on the next delivered read`, worker, async t => {
  let suppress = true;
  const f = fixture(t, { project: result => !suppress ? result : { ...result, content: mode === 'guard-suppressed'
    ? [{ type: 'text', text: 'guard refused this read' }]
    : result.content.map(item => item.type === 'text' ? { ...item, text: item.text.slice(0, 80) } : item) } });
  f.patchReply({ document: documentPayload });
  const first = await f.js('let app = await cua.getApp("Editor");');
  assert.doesNotMatch(text(first), /cursor offset|struct =/);
  suppress = false;
  const delivered = await f.js('await app.getAXState(); void 0;');
  assert.match(text(delivered), /element 2 cursor offset 4/);
  const repeated = await f.js('await app.getAXState(); void 0;');
  assert.match(text(repeated), /cursor offset 4/);
});

for (const outcome of ['held', 'failed']) test(`DT1E ${outcome} final transport callback never consumes an unseen document block`, worker, async t => {
  const f = fixture(t, { transport: true }); f.patchReply({ document: documentPayload });
  f.delivery(outcome);
  await f.js('let app = await cua.getApp("Editor");');
  f.delivery('success');
  const delivered = await f.js('await app.getAXState(); void 0;');
  assert.match(text(delivered), /element 2 cursor offset 4/);
  f.completeDelivery(Error('fixture write failed'));
  const repeated = await f.js('await app.getAXState(); void 0;');
  assert.match(text(repeated), /cursor offset 4/);
});

test('DT1E a late callback from an ended turn cannot restore document suppression', worker, async t => {
  const f = fixture(t); f.patchReply({ document: documentPayload }); f.delivery('held');
  await f.js('let app = await cua.getApp("Editor");');
  f.runtime.safety.endTurn(); f.completeDelivery(); f.delivery('success');
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /element 2 cursor offset 4/);
});

test('DT1E identical blocks in same-title windows in one cell cannot inherit another window baseline', worker, async t => {
  const f = fixture(t); f.patchReply({ document: documentPayload });
  const request = f.runtime.safety.request;
  f.runtime.safety.request = async (method, params, context) => {
    const result = await request(method, params, context);
    return { ...result, window: { ...result.window, windowId: params.selector === 'Other' || params.windowId === '202' ? '202' : '101' } };
  };
  await f.js('let app = await cua.getApp("Editor");');
  const result = await f.js('await app.getAXState(); let other = await cua.getApp("Other"); void 0;');
  assert.equal(result.isError, false, text(result));
  assert.match(text(result), /element 2 cursor offset 4/);
  assert.match(text(await f.js('await other.getAXState(); void 0;')), /element 2 cursor offset 4/);
  assert.match(text(await f.js('await other.getAXState(); void 0;')), /cursor offset 4/);
});

for (const boundary of ['reset', 'revoke']) test(`DT1E ${boundary} clears document suppression and rejects old callbacks`, worker, async t => {
  const f = fixture(t); f.patchReply({ document: documentPayload });
  await f.js('let app = await cua.getApp("Editor");');
  f.delivery('held'); await f.js('await app.getAXState(); void 0;');
  await f.runtime.safety[boundary]([window.bundleId]); f.completeDelivery(); f.delivery('success');
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /element 2 cursor offset 4/);
});

for (const patch of [{ document: undefined }, { document: { ...documentPayload, sections: [] } }, { truncated: true }])
  test(`DT1E delivered ${JSON.stringify(patch)} resets the document baseline`, worker, async t => {
    const f = fixture(t); f.patchReply({ document: documentPayload });
    await f.js('let app = await cua.getApp("Editor");');
    f.patchReply({ document: documentPayload, ...patch });
    const changed = await f.js('await app.getAXState(); void 0;');
    assert.doesNotMatch(text(changed), /struct =/);
    f.patchReply({ document: documentPayload });
    assert.match(text(await f.js('await app.getAXState(); void 0;')), /element 2 cursor offset 4/);
  });

test('notices after a capped tree survive', worker, async t => {
  let cap = false;
  const notice = 'sleight: 4 tree lines omitted.\nsleight: guard requires a new read.';
  const f = fixture(t, { project: result => cap ? { ...result, content: result.content.map(item =>
    item.type === 'text' && item.text.startsWith('Window:') ? { ...item,
      text: 'sleight: preceding notice.\n' + item.text.slice(0, 80) + '\n' + notice } : item) } : result });
  await f.js('let app = await cua.getApp("Editor");'); f.change(banner); cap = true;
  const result = await f.js('await app.getAXState();');
  assert.match(text(result), /preceding notice/); assert.ok(text(result).includes(notice));
  assert.doesNotMatch(text(result), /Window:|standard window|button Add|Undo Banner \$500/);
});




test('focus then setValue in one cell allows the focus flag to change', worker, async t => {
  const f = fixture(t, { afterAction: current => current.replace('(settable)', '(focused, settable)') });
  f.change(before.split('\n').slice(0, 2).join('\n') + '\n\t1 text field (settable) Name');
  await f.js('let app = await cua.getApp("Editor");');
  const result = await f.js('await app.click(1); await app.setValue(1, "Alice");');
  assert.equal(result.isError, false, text(result));
  assert.equal(f.requests.filter(([method]) => method === 'click').length, 1);
  assert.equal(f.requests.some(([method]) => method === 'setValue'), true);
  assert.equal((await f.js('await app.setValue(1, "Alice"); void 0;')).isError, false);
});

test('unchanged trees and changes strictly after the target subtree allow batched actions', worker, async t => {
  for (const afterAction of [current => current, current => current.replace('text Ready', 'text Later')]) {
    const f = fixture(t, { afterAction }); await f.js('let app = await cua.getApp("Editor");');
    const result = await f.js('await app.click(1); await app.click(1);');
    assert.equal(result.isError, false, text(result));
    assert.equal(f.requests.filter(([method]) => method === 'click').length, 2);
  }
});





test('secure-field full-tree fallback stays redacted in model output and code return values', worker, async t => {
  const f = fixture(t); f.change(before + '\n\t4 secure text field <redacted>');
  await f.js('let app = await cua.getApp("Editor");');
  const result = await f.js('const full = await app.getAXState({emit:false}); nodeRepl.write(full);');
  assert.match(text(result), /4 secure text field <redacted>/);
  assert.doesNotMatch(text(result), /Password|Value:/);
  assert.equal(text(result), f.workerReplies.at(-1).content[0].text);
  assert.equal((await f.js('await app.click(4); void 0;')).isError, false);
});

test('production safety still refuses every input after a delivered read', worker, async t => {
  const f = fixture(t, { realSafety: true });
  assert.equal((await f.js('let app = await cua.getApp("Editor");')).isError, false);
  const result = await f.js('await app.click(1);');
  assert.equal(result.isError, true); assert.match(text(result), /METHOD_NOT_FOUND/);
  assert.equal(f.requests.some(([method]) => method === 'click'), false);
  const again = await f.js('await app.doubleClick(1);');
  assert.match(text(again), /METHOD_NOT_FOUND/);
});

test('the local Glide drag facade refuses before and after turn end', worker, async t => {
  const calls = [], driverRequests = [];
  let readId = 0;
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }), async close() {}, async request(method, params) {
    driverRequests.push(method);
    if (method === 'health') return { inputWitness: { state: 'listening' } };
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app,
      pid: window.pid, processStart: window.processStart, running: true }, windows: [window] };
    if (method === 'verifyWindowIdentity') return { window };
    if (method === 'getAXState') return { window, text: before, readId: ++readId, truncated: false };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    assert.fail('unexpected fixture method: ' + method);
  } };
  const inputRegistrar = await prepareMacInputRegistrar(driver, 'a'.repeat(64));
  const f = fixture(t, { realSafety: true, driver, inputRegistrar, localToolOptions: { runLocal: async (script, request, options) => {
    calls.push(script);
    if (script === 'drag-focus.js') return { ok: true };
    assert.equal(typeof options.run, 'function');
    return { ok: true, path: 'background', windowId: 101, deliveryVerified: false };
  } } });
  await f.js('let app = await cua.getApp("Editor");');
  const args = { app: 'Editor', windowId: 101, from: [1, 2], to: [3, 4] };
  const call = () => f.runtime.localServices.localTools.call('drag', args, async () => true);
  await assert.rejects(call(), { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent', retry: 'safe' });
  assert.deepEqual(calls, []);
  const verified = driverRequests.filter(method => method === 'verifyWindowIdentity').length;
  f.runtime.safety.endTurn();
  await assert.rejects(call(), { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent', retry: 'safe' });
  assert.deepEqual(calls, []);
  assert.equal(driverRequests.filter(method => method === 'verifyWindowIdentity').length, verified);

});




const { noPage, noFocus } = MAC_DRIVER_READ_NOTICES;
const rows = 'Window: "Draft", App: Editor.\n0 standard window Draft' + Array.from({ length: 30 }, (_, i) => `\n\t${i + 1} button Action ${i + 1}`).join('');
const pageless = `${rows}\n${noPage}\n${noFocus}`, times = (result, line) => text(result).split(line).length - 1;

test('a read without a web page says so in its own text, shown or hidden with it', worker, async t => {
  assert.deepEqual(numberedTree(pageless).lines, numberedTree(rows).lines, 'the line is no row');
  const f = fixture(t, { transport: true, initial: pageless });
  f.patchReply({ truncated: true });
  const hidden = await f.js('var app = await cua.getApp("Editor", { emit: false }); var kept = await app.getAXState({ emit: false }); void 0;');
  assert.equal(hidden.isError, false, text(hidden)); assert.equal(times(hidden, noPage), 0);
  const later = await f.js('kept;');
  assert.equal(times(later, noPage), 1, 'the hidden read keeps it');
  const shown = await f.js('await app.getAXState(); void 0;');
  assert.equal(times(shown, noPage), 1);
  for (const result of [hidden, later, shown]) assert.doesNotMatch(text(result), /this read is truncated/);
  f.change(`${rows}\n\t31 web area Page\n${noFocus}`); f.patchReply({});
  const arrived = await f.js('await app.getAXState(); void 0;');
  assert.match(text(arrived), /31 web area Page/); assert.equal(times(arrived, noPage), 0, 'a whole tree replaces the cut one');
  f.patchReply({ truncated: true });
  assert.match(text(await f.js('await app.getAXState(); void 0;')), /this read is truncated/, 'any other cut keeps its notice');
});

test('changed lines after the page arrives take the no-page line out', worker, async t => {
  const f = fixture(t, { compactReads: true, initial: pageless });
  await f.js('var app = await cua.getApp("Editor");');
  f.change(`${rows}\n\t31 web area Page\n${noFocus}`);
  const changed = await f.js('await app.getAXState(); void 0;');
  assert.match(text(changed), /lines changed/); assert.match(text(changed), /^\+ \t31 web area Page$/m);
  assert.equal(times(changed, noPage), 1); assert.ok(text(changed).split('\n').includes('- ' + noPage));
  assert.equal(times(await f.js('await app.getAXState(); void 0;'), noPage), 0);
});

test('a tree that was altered on its way is removed whole, its no-page line and focus line too', worker, async t => {
  const focus = 'The focused UI element is 1 button Action 1', row = '\n\t7 button Action 7';
  const f = fixture(t, { initial: `${rows}\n${noPage}\n${focus}`, project: result => ({ ...result,
    content: result.content.map(item => item.type === 'text' ? { ...item, text: item.text.replace(row, '') } : item) }) });
  const result = await f.js('var app = await cua.getApp("Editor");');
  assert.equal(result.isError, false, text(result)); assert.match(text(result), /^Handle: /m, 'the lines around the tree stay');
  for (const part of ['Action 1', noPage, focus]) assert.equal(times(result, part), 0, part);
});

test('an emit:false read returned as the cell value counts because the model received it', worker, async t => {
  const f = fixture(t); await f.js('let app = await cua.getApp("Editor");'); f.change(banner);
  assert.equal(text(await f.js('await app.getAXState({emit:false});')),
    banner.replace('3 button Undo', '4 button Undo').replace('4 button Cancel', '3 button Cancel'));
  assert.equal((await f.js('await app.click(3); void 0;')).isError, false);
  assert.deepEqual(f.requests.filter(([m]) => m === 'click').map(([,p]) => p.args), [[4]]);
});


test('an unhealthy successful reply cannot leave parent numbers usable through forged IPC', worker, async t => {
  const f = fixture(t); await f.js('let app = await cua.getApp("Editor");'); f.patchReply({ unhealthy: true });
  const result = await f.js(`try { await app.getAXState({emit:false}); } catch {}
    const escaped = nodeRepl.write.constructor('return process')();
    const reply = await new Promise(resolve => {
      const receive = message => {
        if (message.type === 'driver-result' && message.id === 700) {
          escaped.off('message', receive); resolve(message);
        }
      };
      escaped.on('message', receive);
      escaped.send({ type: 'driver', cell: 2, id: 700, method: 'click',
        params: { windowId: '101', processStart: '100.25', readId: 2, args: [3] } });
    }); nodeRepl.write(reply);`);
  assert.equal(result.isError, true, text(result));
  assert.equal(f.requests.some(([method]) => method === 'click'), false);
  assert.equal(JSON.parse(f.workerReplies.at(-1).content.at(-1).text).error.code, 'APP_NOT_ACQUIRED');
});

test('malformed post-input text preserves delivery uncertainty and cannot authorize another input', worker, async t => {
  const f = fixture(t); await f.js('let app = await cua.getApp("Editor");'); f.patchReply({ text: 'malformed tree' });
  const result = await f.js('await app.click(1);');
  assert.equal(result.isError, true); assert.match(text(result), /delivery=sent-unverified; retry=read-first/);
  assert.equal((await f.js('await app.click(1);')).isError, true);
  assert.equal(f.requests.filter(([method]) => method === 'click').length, 1);
});


const root = before.split('\n').slice(0, 2).join('\n');
test('two inputs dispatch when only a Value above the target changes', worker, async t => {
  const f = fixture(t, { afterAction: current => current.replace('Value: 0', 'Value: 7') });
  f.change(root + '\n\t1 scroll area ID: display\n\t\t2 text Description: Display, Value: 0\n\t3 button Seven\n\t4 button Multiply');
  await f.js('let app = await cua.getApp("Editor");');
  const result = await f.js('await app.click(3); await app.click(4);');
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(f.requests.filter(([method]) => method === 'click').map(([, p]) => p.args), [[3], [4]]);
});

test('recorded setValue(18) then click(21) dispatches both requests', worker, async t => {
  const pair = JSON.parse(readFileSync(new URL('./fixtures/rt11d-notes-own-write.json', import.meta.url), 'utf8'));
  const asEditor = tree => root + '\n' + tree.split('\n').slice(2).join('\n');
  const f = fixture(t, { afterAction: () => asEditor(pair.current) });
  f.change(asEditor(pair.delivered)); await f.js('let app = await cua.getApp("Editor");');
  const result = await f.js('await app.setValue(18, "violet"); await app.click(21);');
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(f.requests.filter(([method]) => ['setValue', 'click'].includes(method)).map(([method, p]) =>
    [method, p.args]), [['setValue', [18, 'violet']], ['click', [21]]]);
});

for (const prior of ['', 'old']) {
  test(`click(18), typeText, click(21) sends after prior content length ${prior.length}`, worker, async t => {
    const prefix = root + Array.from({ length: 17 }, (_, i) => `\n\t${i + 1} button Earlier ${i}`).join('');
    const field = value => prefix + `\n\t18 text field (settable) ${value}\n\t19 container\n\t\t20 button Replace\n\t\t21 button All`;
    const f = fixture(t, { afterAction: (current, method) => method === 'typeText' ?
      field(`Value: ${prior}x, Placeholder: Replace`) : current });
    f.change(field(prior ? `Value: ${prior}, Placeholder: Replace` : 'Replace'));
    await f.js('let app = await cua.getApp("Editor");');
    const result = await f.js('await app.click(18); await app.typeText("x"); await app.click(21);');
    assert.equal(result.isError, false, text(result));
    assert.deepEqual(f.requests.filter(([method]) => ['click', 'typeText'].includes(method)).map(([method, p]) =>
      [method, p.args]), [['click', [18]], ['typeText', ['x']], ['click', [21]]]);
  });
}



test('forged numeric-string target needs a matching unique ID in the parent', worker, async t => {
  const f = fixture(t); await f.js('let app = await cua.getApp("Editor");');
  const result = await f.js(`const escaped = nodeRepl.write.constructor('return process')();
    const reply = await new Promise(resolve => {
      const receive = message => {
        if (message.type === 'driver-result' && message.id === 700) {
          escaped.off('message', receive); resolve(message);
        }
      };
      escaped.on('message', receive);
      escaped.send({ type: 'driver', cell: 2, id: 700, method: 'click',
        params: { windowId: '101', processStart: '100.25', readId: 1, args: ['3'] } });
    }); nodeRepl.write(reply);`);
  assert.equal(result.isError, true, text(result));
  const refusal = JSON.parse(f.workerReplies.at(-1).content.at(-1).text).error;
  assert.equal(refusal.code, 'ELEMENT_NOT_FOUND');
  assert.equal(f.requests.filter(([method]) => method === 'click').length, 0);
});






for (const method of ['click', 'performSecondaryAction']) test(`runtime worker refuses menu clipboard writes via ${method}`, worker, async t => {
  const initial = 'Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 menu item C\u200boρy Link, ID: copy-link\n\t2 menu item Paste';
  const f = fixture(t, { initial, afterAction: () => initial });
  assert.equal((await f.js('let app = await cua.getApp("Editor");')).isError, false);
  const extra = method === 'performSecondaryAction' ? ', "Activate"' : '';
  for (const target of ['1', '{id:"copy-link"}', '{label:"C\u200boρy Link"}']) {
    const result = await f.js(`await app.${method}(${target}${extra});`);
    assert.equal(result.isError, true, text(result));
    assert.match(text(result), /would overwrite the clipboard/i);
  }
  assert.equal(f.requests.filter(([name]) => name === method).length, 0);
  assert.equal((await f.js(`await app.${method}(2${extra});`)).isError, false);
  assert.equal(f.requests.filter(([name]) => name === method).length, 1);
});


test('UC2D2 fillForm completes two fields through real worker and parent admission', worker, async t=>{
  const tree='Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 text field (settable) Description: Name, Value: , Placeholder: Name\n\t2 text field (settable) Description: Email, Value: , Placeholder: Email';
  const f=await outcomeFixture(t,{delivery:'sent-unverified',tree,afterSetValue:(current,params)=>{
    const [number,value]=params.args, label=number===1?'Name':'Email';
    return current.replace(new RegExp('(\\t'+number+' text field[^\\n]*Value: )[^\\n]*'),
      (_row,prefix)=>prefix+value+', Placeholder: '+label);
  }});
  const result=await f.js(`const h=(${formFixture.toString()})({Name:{},Email:{}},app);
    nodeRepl.write(await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"},{label:"Email",value:"a@b"}]));`);
  assert.equal(result.isError,false,text(result)); assert.match(text(result),/Filled 2 of 2 fields/);
  assert.match(text(result),/Value: Ada, Placeholder: Name/);
  assert.match(text(result),/Value: a@b, Placeholder: Email/);
  assert.equal(f.driverRequests.filter(([m])=>m==='setValue').length,2);
  const read=await f.js('await app.getAXState();');
  assert.match(text(read),/Description: Name, Value: Ada/);
  assert.match(text(read),/Description: Email, Value: a@b/);
});

test('UC2D2 pickFromList and the following key complete through real parent admission', worker, async t=>{
  const tree='Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 list (focused) Places\n\t\t2 text (selectable) Port Alpha\n\t\t3 text (selected) Port Beta\n\t\t4 text (selectable) Port Gamma\nThe focused UI element is 1 list (focused) Places';
  const f=await outcomeFixture(t,{delivery:'sent-unverified',tree});
  const result=await f.js('await app.pickFromList("Port Beta"); await app.pressKey("Return"); void 0;');
  assert.equal(result.isError,false,text(result));
  assert.deepEqual(f.driverRequests.filter(([m])=>['click','pressKey'].includes(m)).map(([m])=>m),['click','pressKey']);
});

test('UC2D2 pickFromList can focus its list and then click its row inside one cell', worker,async t=>{
  let clicks=0;
  const state=(focused,selected)=>'Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 list Places\n\t\t2 text (selectable) Port Alpha\n\t\t3 text (selectable) Port Beta\n\t\t4 text ('+(selected?'selected':'selectable')+') Port Gamma\nThe focused UI element is '+(focused?'1 list Places':'0 standard window Draft');
  const f=await outcomeFixture(t,{delivery:'sent-unverified',tree:state(false,false),afterClick:()=>state(true,++clicks>=2)});
  const result=await f.js('await app.pickFromList(1,"Port Gamma"); void 0;');
  assert.equal(result.isError,false,text(result));
  assert.deepEqual(f.driverRequests.filter(([m])=>m==='click').map(([,p])=>p.args),[[3],[4]]);
});



for (const code of ['PERSON_TOOK_OVER', 'PERSON_HOLDS_MODIFIER', 'SECURE_INPUT_ACTIVE', 'USER_STOPPED'])
  test(`GLR1A2 native ${code} stops the input before dispatch`, worker, async t => {
    const f = fixture(t, { directMode: false });
    await f.js('var app = await cua.getApp("Editor");');
    f.actionFault(Object.assign(Error(code), { code, delivery: 'not-sent' }));
    const result = await f.js('await app.click(1); await app.click(2);');
    assert.equal(result.isError, true);
    assert.match(text(result), new RegExp(code));
    assert.equal(f.requests.filter(([method]) => method === 'click').length, 0);
  });

test('GLR1A2 a dead cell cannot deliver a late read or grant a new number', worker, async t => {
  const f = await outcomeFixture(t); await f.js('await app.click(1); void 0;');
  f.changeTree(before + '\n\t4 button Added');
  const request = f.runtime.safety.request;
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  f.runtime.safety.request = async (...args) => { entered(); await held; return request(...args); };
  const pending = f.call('js', { code: 'await app.getAXState();', timeout_ms: 100 });
  await started;
  const result = await pending; release(); f.runtime.safety.request = request;
  assert.equal(result.isError, true); assert.doesNotMatch(text(result), /Window:/);
  await f.js('var app = await cua.getApp("Editor", {emit:false});');
  assert.equal(f.driverRequests.filter(([method]) => method === 'click').length, 1);
  assert.match(text(await f.js('await app.getAXState();')), /4 button Added/);
  const allowed = await f.js('await app.click(4); void 0;');
  assert.equal(allowed.isError, false, text(allowed));
  assert.deepEqual(f.driverRequests.filter(([method]) => method === 'click').map(([, { args }]) => args), [[1], [4]]);
});

test('GLR1A2 a read returned as an emit:false cell value reaches the model and recovers input', worker, async t => {
  const f = await outcomeFixture(t); await f.js('await app.click(1); void 0;');
  assert.match(text(await f.js('await app.getAXState({emit:false});')), /Window:/);
  assert.equal((await f.js('await app.click(1); void 0;')).isError, false);
  assert.equal(f.driverRequests.filter(([method]) => method === 'click').length, 2);
});
