// Headless real-client tests. Native events go only to the recording sink.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import { compileDragFixture } from './fixtures/gsp4b-pointer.mjs';
import { readFileSync } from 'node:fs';
import { macDragPaymentSource } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const variant = process.env.GSP4C_MUTANT || process.env.GSP4D_MUTANT;
const baseline = file => execFileSync('/usr/bin/git', ['show', '281da52f1:plugins/sleight/lib/' + file],
  { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
const hook = !['source', 'gsp4b', 'drag-tool'].includes(variant) ? undefined : registerHooks({ load(url, context, next) {
  let loaded = next(url, context);
  for (const file of variant === 'drag-tool' ? ['relay.mjs', 'mac-driver/runtime-tools.mjs'] : ['relay.mjs', 'mac-safety.mjs', 'mac-driver/diff.mjs'])
    if (url.endsWith('/' + file)) loaded = { ...loaded, source: variant === 'drag-tool' ? execFileSync('/usr/bin/git', ['show', 'fdde6700e:plugins/sleight/lib/' + file], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' }) : baseline(file) };
  return loaded;
} });
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
hook?.deregister();
let native;
before(() => {
  if (process.platform !== 'darwin') return;
  let pointer = variant === 'gsp4b' ? baseline('mac-driver/native/DriverPointer.swift') : undefined;
  if (variant === 'secure-source') {
    pointer = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverPointer.swift', import.meta.url), 'utf8');
    for (const anchor of ['request.operation == "drag", element.secure',
      'request.operation == "drag" { throw DriverFault("SECURE_FIELD", site: .pointerSecureField) }']) {
      assert.equal(pointer.split(anchor).length, 2, anchor);
      pointer = pointer.replace(anchor, anchor.startsWith('request.operation == "drag",') ? 'false' : 'false { throw DriverFault("SECURE_FIELD", site: .pointerSecureField) }');
    }
  }
  native = compileDragFixture(pointer);
  native.prepare();
});

const offline = (name, fn) => test(name, { skip: process.platform !== 'darwin' && 'Native fixture needs macOS' }, fn);
const rect = (x, width = 30) => ({ x, y: 20, width, height: 40 });
const node = (AXRole, AXTitle, frame, extra = {}) => ({ AXRole, AXTitle, frame, pid: 321, ...extra });

async function bank(t, { label = 'Source', role = 'AXButton', shared = false, ancestor = false,
  surface, protectedCard = false, actions = [], scale = 2, broken = variant, missingParent = false, unreadableParent = false,
  parentRole = role, disjointParent = false, missingNumberedParent = false, tiny = false, travel = 8, windowTitle = 'Fixture',
  destinationLabel = 'Destination', destinationRole = 'AXStaticText', destinationAttrs = {}, destinationAncestor, childPay = false, web = false, prepareArgs } = {}) {

  const bounds = { x: 0, y: 0, width: 800, height: 600 };
  const window = { windowId: '42', pid: 321, processStart: 'fake-start', bundleId: 'test.pointer', app: 'Fixture',
    title: windowTitle, bounds, onScreen: true, minimized: false, layer: 0, hidden: false, identityVerified: true };
  const children = shared || ancestor
    ? [node(parentRole, label, rect(20, 300), { actions, children: [
      node('AXImage', 'Icon', rect(30)), node('AXStaticText', 'Label', rect(200)),
    ] })]
    : [node(role, label, rect(20, 100)), node(destinationRole, destinationLabel, rect(400, 100), destinationAttrs)];
  if (destinationAncestor) children[1] = node('AXGroup', 'Destination group', rect(390, 120), { ...destinationAncestor, children: [children[1]] });
  if (disjointParent) children[0].frame = rect(20, 30);
  if (tiny) { children[0].frame = rect(20, 7); children[1].frame = rect(20 + travel, 7); }
  if (childPay) children[0].children = [node('AXStaticText', 'Pay $50', rect(30))];
  const surfaceTitle = /cookies/i.test(label) ? 'Cookie consent' : 'Confirmation';
  const tree = node('AXWindow', windowTitle, bounds, { AXMinimized: false, AXFullScreen: false,
    children: surface || web ? [node(web ? 'AXWebArea' : 'AXDialog', surfaceTitle, bounds, { children })] : children });
  const inventory = { apps: [{ id: window.bundleId, name: window.app, pid: 321, processStart: 'fake-start' }],
    windows: [window], trees: { 42: tree } };
  let rows = shared || ancestor
    ? `\t1 ${parentRole === 'AXSlider' ? 'slider' : 'button'} ${label}\n\t\t2 image Icon\n\t\t3 text Label`
    : surface ? `\t1 dialog ${surfaceTitle}\n\t\t2 button ${label}, Frame: ${20 * scale},${20 * scale},${100 * scale},${40 * scale}\n\t\t3 text Destination`
    : `\t1 ${role === 'AXMenuItem' ? 'menu item' : role === 'AXSecureTextField' ? 'secure text field' : 'button'} ${label}, Frame: ${20 * scale},${20 * scale},${100 * scale},${40 * scale}\n\t2 ${destinationRole === 'AXButton' ? 'button' : 'text'} ${destinationLabel}`;
  if (destinationAncestor) rows = rows.replace(/\t2 [^\n]+$/, '\t2 container Destination group\n\t\t3 text Destination');
  if (childPay) rows = '\t1 button\n\t\t2 text Pay $50\n\t3 text Destination';
  if (web) rows = '\t1 web area\n' + rows.replace(/^(\t*)(\d+) /gm, (_line, tabs, n) => '\t' + tabs + (Number(n) + 1) + ' ');
  let readId = 0, legacyCalls = 0;
  const replies = [];
  // Prepare variants before the runtime lease and worker deadlines exist.
  const prepared = prepareArgs ? native({ fixture: inventory, args: prepareArgs, scale, broken, missingParent }) : undefined;
  const f = await parityRuntime(t, {
    ownHostPid: () => protectedCard,
    localToolOptions: { runLocal: async script => {
      if (script === 'drag.js') legacyCalls += 1;
      return { ok: true, path: 'background', windowId: 42, deliveryVerified: false };
    } },
    paymentCardFactory: () => ({ ask() { assert.fail('A drag must never open a payment card'); }, close() {} }),
    nativeError(method, params) {
      if (method !== 'drag') return;
      const reply = native({ fixture: inventory, args: params.args, scale, broken, missingParent, unreadableParent, missingNumberedParent }); replies.push(reply);
      if (!reply.ok) {
        // DriverInputRegistrar.driverInputFault maps this planner diagnostic to
        // the protocol's INVALID_PARAMS, before the real client sees it.
        const code = reply.error.code === 'POINT_OUTSIDE_WINDOW' ? 'INVALID_PARAMS' : reply.error.code;
        return { ...reply.error, code, ...code !== reply.error.code ? { reason: reply.error.code } : {}, next: DRIVER_CODES[code].next };
      }
    },
    nativeRequest(method) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, path: '/fixture/Fixture.app',
        pid: 321, processStart: window.processStart, running: true }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: `Window: "${windowTitle}", App: Fixture.\n0 standard window Fixture\n${rows}` };
      if (method === 'drag') return { window, delivery: 'sent-unverified', retry: 'read-first' };
    },
  });
  const result = await f.call('js', { code: 'let app = await cua.getApp("Fixture"); await app.getAXState();' });
  if (protectedCard) {
    assert.equal(result.result.isError, true, plain(result.result));
    assert.match(plain(result.result), /only you can answer it/);
  } else assert.equal(result.result.isError, false, plain(result.result));
  return { ...f, replies, prepared, native: args => native({ fixture: inventory, args, scale, broken, missingParent }),
    posts: () => replies.reduce((n, reply) => n + reply.posts, 0), legacyCalls: () => legacyCalls };
}
const drag = (f, from, to, route = 'js') => f.call(route, route === 'js'
  ? { code: `await app.drag(${JSON.stringify(from)},${JSON.stringify(to)});` }
  : { app: 'Fixture', from, to });
function refusal(f, result, code, cause) {
  assert.equal(result.result.isError, true, plain(result.result));
  const text = plain(result.result);
  assert.equal(text.match(/refused ([A-Z_]+)(?:\n|$)/)?.[1] ?? text.match(/^([A-Z_]+):/m)?.[1], code, text);
  const error = f.replies.at(-1)?.error;
  if (error) {
    assert.equal(error.code === 'POINT_OUTSIDE_WINDOW' ? 'INVALID_PARAMS' : error.code, code);
    if (cause === 'clipboard') {
      assert.equal(error.message, 'ACTION_UNSUPPORTED');
      assert.equal(error.pointerRefusal, undefined);
      assert.equal(error.clipboard, 'untouched');
    }
    else assert.equal(error.message, cause === 'accessibility tree is incomplete' ? "The target's accessibility tree is incomplete. Try another element from a read or a keyboard route." : cause);
  } else if (cause === 'step=guard-refused') {
    const fields = text.match(/^sleight: action 1 drag: ([A-Z_]+): [^\n]+ step=([^;]+);/m);
    assert.equal(fields?.[1], code, text); assert.equal(fields?.[2], 'guard-refused', text);
  } else {
    const expected = code === 'PAYMENT_REQUIRED' ? `PAYMENT_REQUIRED: Drag source click requires payment confirmation: ${cause}.`
      : cause === 'clipboard' ? 'This action would overwrite the clipboard. Nothing was sent. Use a direct text operation instead.'
      : cause;
    assert.equal(text.split('\n').find(line => line.startsWith('sleight: call failed (no input was sent): ')),
      'sleight: call failed (no input was sent): ' + expected, text);
  }
  assert.equal(f.posts(), 0);
}

for (const role of ['AXSlider', 'AXScrollBar', 'AXSplitter']) offline(`GSP4C ancestry: ${role} with AXPress stays draggable`, async t => {
  for (const args of [[2, 3], [[90, 80], [430, 80]]]) {
    const f = await bank(t, { shared: true, role, actions: ['AXPress'] });
    const result = await drag(f, ...args);
    assert.equal(result.result.isError, false, plain(result.result)); assert.equal(f.posts(), 29);
  }
});
offline('GSP4C ancestry: siblings in a neutral group stay draggable', async t => {
  for (const args of [[2, 3], [[90, 80], [430, 80]]]) {
    const f = await bank(t, { shared: true, role: 'AXGroup' });
    const result = await drag(f, ...args);
    assert.equal(result.result.isError, false, plain(result.result)); assert.equal(f.posts(), 29);
  }
});
for (const [label, role, surface, code, cause] of [
  ['Pay $50', 'AXButton', 'dialog', 'PAYMENT_REQUIRED', 'nocopy'],
  ['Copy', 'AXMenuItem', undefined, 'ACTION_UNSUPPORTED', 'clipboard'],
  ['Cut', 'AXMenuItem', undefined, 'ACTION_UNSUPPORTED', 'clipboard'],
]) for (const form of ['numbered', 'coordinate', 'number to point', 'point to number']) offline(`GSP4C source: separate ${label} ${form}`, async t => {
  const coordinates = form === 'coordinate' || form === 'point to number';
  const f = await bank(t, { label, role, surface });
  refusal(f, await drag(f, coordinates ? [90, 80] : surface ? 2 : 1,
    form === 'coordinate' || form === 'number to point' ? [850, 80] : surface ? 3 : 2),
    code, coordinates && label === 'Pay $50' ? 'point' : cause);
  assert.equal(f.replies.length, coordinates && ['Copy', 'Cut'].includes(label) ? 1 : 0);
});
offline('GSP4C source: a protected card cannot be acquired for a drag', async t => {
  const f = await bank(t, { label: 'Always allow', protectedCard: true });
  assert.equal(f.replies.length, 0);
});
for (const coordinates of [false, true]) offline(`GSP4C source: separate native Pay $50 ${coordinates ? 'coordinate' : 'numbered'}`, async t => {
  const f = await bank(t, { label: 'Pay $50' });
  refusal(f, await drag(f, coordinates ? [90, 80] : 1, coordinates ? [850, 80] : 2), 'PAYMENT_REQUIRED', 'payment-control');
  assert.equal(f.replies.length, 0);
});
offline('GSP4C neutral source: separate numbered and coordinate routes post 29 events', async t => {
  for (const route of ['js', 'drag']) for (const args of [[1, 2], [[90, 80], [850, 80]]]) {
    const f = await bank(t);
    const result = await drag(f, ...args, route);
    assert.equal(result.result.isError, false, plain(result.result)); assert.equal(f.posts(), 29);
  }
});

offline('GSP4C neutral source: a window title Copy supplies no clipboard control', async t => {
  for (const args of [[1, 2], [[90, 80], [850, 80]]]) {
    const f = await bank(t, { windowTitle: 'Copy' });
    const result = await drag(f, ...args);
    assert.equal(result.result.isError, false, plain(result.result)); assert.equal(f.posts(), 29);
  }
});
offline('GSP4C neutral source: mixed endpoints keep the destination button policy', async t => {
  for (const args of [[1, 2], [[90, 80], [850, 80]], [1, [850, 80]], [[90, 80], 2]]) {
    const f = await bank(t, { destinationLabel: 'Copy', destinationRole: 'AXButton' });
    const result = await drag(f, ...args);
    // The source remains Source for every form. Dropping onto Copy is not a
    // clipboard action. The production guard and native planner both run.
    assert.equal(result.result.isError, false, plain(result.result));
    assert.equal(f.replies.length, 1); assert.equal(f.posts(), 29);
  }
});

// Each synthetic policy probe deliberately supplies a named control. These are
// guard adversaries, not claims about an app's recorded accessibility layout.
for (const label of ['Pay $50', 'Copy'])
offline(`GSP4D route: coordinate drag tool inside ${label} refuses with zero posts`, async t => {
  const f = await bank(t, { shared: true, label });
  const result = await drag(f, [90, 80], [430, 80], 'drag');
  assert.equal(f.legacyCalls(), 0, 'legacy drag.js requests');
  refusal(f, result, label === 'Pay $50' ? 'PAYMENT_REQUIRED' : 'ACTION_UNSUPPORTED',
    label === 'Pay $50' ? 'payment-control' : 'clipboard');
  assert.equal(f.legacyCalls(), 0);
});

// Same adversarial AXButton/AXImage/AXStaticText shape as the GSP4D rows above.
// Each mixed form must retain the exact verdict of its source's old form.
const endpointForms = [
  ['numbered', 2, 3], ['points', [90, 80], [430, 80]],
  ['number to point', 2, [430, 80]], ['point to number', [90, 80], 3],
];
for (const label of ['Pay $50', 'Copy'])
for (const [form, from, to] of endpointForms)
offline(`GSP4D source table: ${label}, ${form}`, async t => {
  const f = await bank(t, { shared: true, label, prepareArgs: [from, to] });
  refusal(f, await drag(f, from, to), label === 'Pay $50' ? 'PAYMENT_REQUIRED' : 'ACTION_UNSUPPORTED',
    label === 'Pay $50' ? 'payment-control' : 'clipboard');
  assert.equal(f.legacyCalls(), 0);
});

for (const [form, from, to] of [
  ['numbered', 1, 2], ['points', [90, 80], [850, 80]],
  ['number to point', 1, [850, 80]], ['point to number', [90, 80], 2],
]) {
  offline(`GSP4D secure source table: ${form}`, async t => {
    // Secure-role adversary on the existing separate-control geometry. No
    // AXWindowNumber or other unrecorded window identity attribute is supplied.
    const f = await bank(t, { role: 'AXSecureTextField', label: 'Password', prepareArgs: [from, to] });
    // GCK-E: a numbered secure source refuses in the parent (mac-safety.mjs row classes) with the driver's sentence;
    // a point source still reaches the helper, which refuses it.
    refusal(f, await drag(f, from, to), 'SECURE_FIELD', typeof from === 'number'
      ? 'Stop automation for this secure field. The user must type into it.' : 'SECURE_FIELD');
  });
  offline(`GSP4D web source table: ${form}`, async t => {
    const f = await bank(t, { web: true });
    // The web-area wrapper shifts the two control rows from 1/2 to 2/3.
    const result = await drag(f, Array.isArray(from) ? from : from + 1, Array.isArray(to) ? to : to + 1);
    assert.equal(result.result.isError, false, plain(result.result));
    assert.equal(f.posts(), 29);
    assert.equal(f.legacyCalls(), 0);
  });
}

// Adversarial field variants of GSP4D's separate-control geometry. AXRole,
// AXSubrole and AXValue are native attributes used by DriverTree; these cases
// claim no new live recording and add no AXWindowNumber to window identity.
for (const [shape, options] of [
  ['secure role', { destinationRole: 'AXSecureTextField' }],
  ['secure subrole', { destinationRole: 'AXTextField', destinationAttrs: { AXSubrole: 'AXSecureTextField' } }],
  ['secure ancestor', { destinationRole: 'AXTextField', destinationAncestor: { AXSubrole: 'AXSecureTextField' } }],
  ['password name', { destinationRole: 'AXTextField', destinationLabel: 'Password' }],
  ['masked value', { destinationRole: 'AXTextField', destinationAttrs: { AXValue: '••••' } }],
  ['single mask', { destinationRole: 'AXTextField', destinationAttrs: { AXValue: '•' } }],
  ['middle-dot mask', { destinationRole: 'AXTextField', destinationAttrs: { AXValue: '····' } }],
  ['asterisk mask', { destinationRole: 'AXTextField', destinationAttrs: { AXValue: '*' } }],
]) for (const form of ['numbered', 'points', 'number to point', 'point to number'])
offline(`GINT12 secure destination: ${shape}, ${form}`, async t => {
  const from = form.startsWith('point') ? [90, 80] : 1;
  const to = form === 'points' || form === 'number to point' ? [850, 80] : options.destinationAncestor ? 3 : 2;
  const f = await bank(t, { ...options, prepareArgs: [from, to] });
  assert.equal(f.prepared.ok, false, JSON.stringify(f.prepared));
  assert.equal(f.prepared.error.code, 'SECURE_FIELD');
  assert.equal(f.prepared.posts, 0); assert.equal(f.prepared.prepares, 0);
  refusal(f, await drag(f, from, to), 'SECURE_FIELD', 'SECURE_FIELD');
  assert.equal(f.replies.at(-1).prepares, 0);
  assert.equal(f.replies.at(-1).error.delivery, 'not-sent');
});

for (const coordinates of [false, true]) offline(`GSP4D source: native child-only Pay ${coordinates ? 'coordinate' : 'numbered'}`, async t => {
  const f = await bank(t, { label: '', childPay: true });
  refusal(f, await drag(f, coordinates ? [90, 80] : 1, coordinates ? [850, 80] : 3, 'drag'),
    'PAYMENT_REQUIRED', 'payment-control');
  assert.equal(f.replies.length, 0);
});
offline('GSP4D shape: unsupported tool endpoints refuse before input', async t => {
  for (const [patch, shape] of [
    [{ windowId: 42, toWindowId: 43 }, 'cross-window endpoints'],
    [{ from: 'the current text selection' }, 'mixed text/points'],
    [{ from: { label: 'missing' } }, 'selectors; use numbers'],
    [{ from: 1 }, 'mixed numbers/points'],
  ]) {
    const f = await bank(t);
    const result = await f.call('drag', { app: 'Fixture', from: [90,80], to: [850,80], ...patch });
    assert.equal(result.result.isError, true);
    assert.ok(plain(result.result).startsWith(`Input lease: ACTION_UNSUPPORTED: ${shape}.`));
    assert.equal(f.posts(), 0); assert.equal(f.replies.length, 0);
  }
});

offline('GSP4D Finder: recorded file row to folder uses real client and native guarded planner', async t => {
  // Shape and values are the 93..109 branch of gsp4-recorded-cells.json,
  // finder-move, 2026-11-11T13-52-37-911Z at 29c95314. Frames below are
  // offline geometry, not asserted live AX fields. No AXWindowNumber is added.
  const recording = JSON.parse(readFileSync(new URL('./fixtures/gsp4-recorded-cells.json', import.meta.url)))['finder-move'];
  assert.equal(recording.stamp, '2026-11-11T13-52-37-911Z');
  assert.match(recording.tree, /99 text field \(settable\) Value: alpha.txt/);
  assert.match(recording.tree, /109 text field \(settable\) Value: Archive/);
  const bounds = { x: 0, y: 0, width: 800, height: 600 };
  // Feed the complete recorded branch to the parent, renumbered from 1.
  const branch = recording.tree.split('\n').filter(line => {
    const n = Number(/^\s*(\d+) /.exec(line)?.[1]); return n >= 93 && n <= 109;
  });
  assert.equal(branch.length, 17);
  const rows = '0 standard window Files-gsp4\n' + branch.map(line =>
    line.slice(1).replace(/^(\s*)(\d+) /, (_, tabs, n) => tabs + (Number(n) - 92) + ' ')).join('\n');
  const tree = node('AXWindow', 'Files-gsp4', bounds, { AXMinimized: false, AXFullScreen: false, children: [] });
  const roles = { 'split group': 'AXSplitGroup', 'scroll area': 'AXScrollArea', outline: 'AXOutline', row: 'AXRow',
    cell: 'AXCell', image: 'AXImage', 'text field': 'AXTextField', text: 'AXStaticText' };
  const stack = [tree];
  for (const line of rows.split('\n').slice(1)) {
    const [, tabs, number, body] = /^(\t*)(\d+) (.*)$/.exec(line), n = Number(number);
    const role = Object.keys(roles).find(role => body === role || body.startsWith(role + ' ') || body.startsWith(role + ' ID:'));
    assert.ok(role, body);
    // The recording gives labels for secondary actions. Preserve those names;
    // only AXPress makes an otherwise neutral ancestor actionable in the guard.
    const actions = body.split('Secondary Actions: ')[1]?.split(', ') ?? [];
    const value = /Value: (.*?)(?=, URL:|, Secondary Actions:|$)/.exec(body)?.[1];
    const id = /ID: (.*?)(?=, Secondary Actions:|$)/.exec(body)?.[1];
    const description = /Description: (.*?)(?=, ID:|, Secondary Actions:|$)/.exec(body)?.[1];
    const url = /URL: (.*?)(?=, Secondary Actions:|$)/.exec(body)?.[1];
    const title = body.slice(role.length).replace(/^ \([^)]*\)/, '').trim().split(/(?:^|, )(?:ID|Description|Value|URL|Secondary Actions):/)[0].trim();
    const frame = n <= 3 ? bounds : n === 4 ? rect(20, 300) : n >= 14 ? rect(n === 17 ? 440 : 400, n === 16 || n === 17 ? 30 : 100)
      : n >= 8 ? rect(150 + (Math.floor((n - 8) / 2)) * 50, 40) : rect(n === 7 ? 60 : 20, n === 6 || n === 7 ? 30 : 100);
    const field = node(roles[role], title, frame, {
      actions, actionDescriptions: Object.fromEntries(actions.map(name => [name, name])), children: [],
      ...body.includes('(focused)') ? { AXFocused: true } : {},
      ...body.includes('(selectable)') ? { selectable: true, AXSelected: false } : {},
      ...value !== undefined ? { AXValue: value } : {},
      ...id ? { AXIdentifier: id } : {}, ...description ? { AXDescription: description } : {},
      ...url ? { AXURL: url } : {}, ...body.includes('(settable)') ? { settable: true } : {},
    });
    stack[tabs.length - 1].children.push(field); stack[tabs.length] = field;
  }
  assert.deepEqual(tree.children[0].children[0].children[0].actions, ['show menu']);
  const window = { windowId: '42', pid: 321, processStart: 'fake-start', bundleId: 'com.apple.finder', app: 'Finder',
    title: 'Files-gsp4', bounds, identityVerified: true, onScreen: true, minimized: false, layer: 0, hidden: false };
  const inventory = { apps: [{ id: window.bundleId, name: 'Finder', pid: 321, processStart: 'fake-start' }], windows: [window], trees: { 42: tree } };
  for (const args of [[7, 17], [[150, 80], [910, 80]]]) {
    let readId = 0;
    const replies = [];
    const f = await parityRuntime(t, { localToolOptions: { runLocal: async () => assert.fail('no legacy helper') },
      nativeError(method, params) {
        if (method !== 'drag') return;
        const reply = native({ fixture: inventory, args: params.args }); replies.push(reply);
        if (!reply.ok) return { ...reply.error, next: DRIVER_CODES[reply.error.code].next };
      },
      nativeRequest(method) {
        if (method === 'resolveApp') return { app: { id: window.bundleId, name: 'Finder', path: '/System/Library/CoreServices/Finder.app',
          pid: 321, processStart: 'fake-start', running: true }, windows: [window] };
        if (method === 'verifyWindowIdentity') return { window };
        if (method === 'getAXState') return { window, readId: ++readId, truncated: false, text: 'Window: "Files-gsp4", App: Finder.\n' + rows };
        if (method === 'drag') return { window, delivery: 'sent-unverified', retry: 'read-first' };
      } });
    assert.equal((await f.call('js', { code: 'let app = await cua.getApp("Finder"); await app.getAXState();' })).result.isError, false);
    const result = await f.call('drag', { app: 'Finder', from: args[0], to: args[1] });
    assert.equal(result.result.isError, false, plain(result.result));
    assert.equal(replies.length, 1); assert.equal(replies[0].posts, 29); assert.equal(replies[0].prepares, 1);
    assert.equal(f.calls.some(call => call.method === 'localTool'), false);
  }
});

for (const role of ['button', 'container', 'row', 'cell']) test(`GSP4D payment classification: ${role} with child-only label`, () => {
  const text = `0 standard window Fixture\n\t1 ${role}\n\t\t2 text Pay $50\n\t3 button Neutral`;
  assert.equal(macDragPaymentSource(1, text), true);
  assert.equal(macDragPaymentSource(2, text), true);
  assert.equal(macDragPaymentSource(3, text), false);
  assert.equal(macDragPaymentSource([400, 80], text), true);
});
