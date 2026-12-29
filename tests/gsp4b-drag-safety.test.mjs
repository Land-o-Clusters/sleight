import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { compileDragFixture } from './fixtures/gsp4b-pointer.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const variant = process.env.GSP4B_MUTANT;
const baseline = file => execFileSync('/usr/bin/git', ['show', '645a58982:plugins/sleight/lib/' + file],
  { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
const replacements = {
  'same-row': [
    ['number-drag.mjs', "  if (args.from === args.to) refuse('INVALID_PARAMS', /* notice */ 'identical endpoints');", ''],
    ['native-arguments.mjs', ' && a !== b', ''],
  ],
  stale: [['compact-reads.mjs', '|scroll|drag)', '|scroll)']],
};
const hook = (variant === 'gsp4' || replacements[variant]) && registerHooks({ load(url, context, next) {
  let loaded = next(url, context);
  if (variant === 'gsp4') {
    for (const file of ['mac-driver/number-drag.mjs', 'document-scope.mjs', 'compact-reads.mjs'])
      if (url.endsWith('/' + file)) loaded = { ...loaded, source: baseline(file) };
  }
  for (const [file, from, to] of replacements[variant] ?? []) if (url.endsWith('/' + file)) {
    const source = String(loaded.source); assert.ok(source.includes(from), from);
    loaded = { ...loaded, source: source.replace(from, to) };
  }
  return loaded;
} });
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const { glideNumberDragInvocation } = await import('../plugins/sleight/lib/mac-driver/number-drag.mjs');
const { createReadCompactor, GUARD_MARK } = await import('../plugins/sleight/lib/compact-reads.mjs');
hook?.deregister();
let native;
before(() => { if (process.platform === 'darwin') {
  native = compileDragFixture(variant === 'gsp4' ? baseline('mac-driver/native/DriverPointer.swift') : undefined);
  // Compile outside the timed REPL cell. The input still crosses the real client.
  native.prepare();
} });
const offline = (name, fn) => test(name, { skip: process.platform !== 'darwin' && 'Native drag fixture needs macOS' }, fn);

async function fixture(t, { label = 'Source', role = 'AXButton', overlap = false, nested = false, sameHit = false, tiny = false, travel = 7.5, broken, prepareArgs } = {}) {
  const bounds = { x: 0, y: 0, width: 800, height: 600 };
  const source = { AXRole: role, AXTitle: label, pid: 321, frame: { x: 20, y: 20, width: 180, height: 80 } };
  const destination = { AXRole: nested ? 'AXStaticText' : 'AXButton', AXTitle: 'Destination', pid: 321,
    frame: nested ? { x: 50, y: 35, width: 60, height: 20 } :
      overlap ? { x: 190, y: 20, width: 180, height: 80 } : { x: 400, y: 20, width: 180, height: 80 } };
  if (tiny) { source.frame.width = 7; destination.frame = { x: 20 + travel, y: 20, width: 7, height: 80 }; }
  const window = { windowId: '42', pid: 321, processStart: 'fake-start', bundleId: 'test.pointer', app: 'Fixture',
    title: 'Fixture', bounds, onScreen: true, layer: 0, hidden: false, identityVerified: true };
  const inventory = { apps: [{ id: window.bundleId, name: window.app, pid: 321, processStart: 'fake-start' }],
    windows: [window], trees: { 42: { AXRole: 'AXWindow', AXTitle: 'Fixture', AXMinimized: false, AXFullScreen: false,
      pid: 321, frame: bounds, children: sameHit ? [{ ...source, frame: { ...source.frame, width: 350 } }] : [source, destination] } } };
  let readId = 0;
  const nativeReplies = [];
  // Synchronous compilation must finish before creating a timed runtime lease.
  const prepared = prepareArgs ? native({ fixture: inventory, args: prepareArgs, broken: broken ?? variant }) : undefined;
  const f = await parityRuntime(t, {
    nativeError(method, params) {
      if (method !== 'drag') return;
      const reply = native({ fixture: inventory, args: params.args, broken: broken ?? variant });
      nativeReplies.push(reply);
      if (!reply.ok) return { ...reply.error, next: DRIVER_CODES[reply.error.code].next };
    },
    nativeRequest(method) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, path: '/fixture/Fixture.app',
        pid: 321, processStart: 'fake-start', running: true }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: `Window: "Fixture", App: Fixture.\n0 standard window Fixture\n\t1 ${role === 'AXMenuItem' ? 'menu item' : 'button'} ${label}\n\t2 button Destination` };
      if (method === 'drag') return { window, delivery: 'sent-unverified', retry: 'read-first' };
    },
  });
  const read = await f.call('js', { code: 'let app = await cua.getApp("Fixture"); await app.getAXState();' });
  assert.equal(read.result.isError, false, plain(read.result));
  return { ...f, nativeReplies, prepared,
    posts: () => nativeReplies.reduce((sum, r) => sum + r.posts, 0) };
}
const call = (f, route, from, to) => f.call(route, route === 'js' ? { code: `await app.drag(${JSON.stringify(from)}, ${JSON.stringify(to)});` }
  : { app: 'Fixture', from, to });
const assertRefusal = (result, code, cause) => {
  assert.equal(result.result.isError, true, plain(result.result));
  assert.ok(plain(result.result).includes(code), plain(result.result));
  if (cause) assert.ok(plain(result.result).includes(cause), plain(result.result));
};

for (const [label, role] of [['Pay $50', 'AXButton'], ['Accept all cookies', 'AXButton'], ['Copy', 'AXMenuItem'], ['Cut', 'AXMenuItem'], ['Always allow', 'AXButton']]) {
  for (const route of ['js', 'drag']) offline(`${route}: ${label} same-row drag refuses through the real client before native dispatch`, async t => {
    const f = await fixture(t, { label, role });
    const clipboard = route === 'js' && ['Copy', 'Cut'].includes(label);
    const payment = route === 'js' && label === 'Pay $50';
    assertRefusal(await call(f, route, 1, 1), route === 'drag' ? 'INVALID_PARAMS' : clipboard ? 'ACTION_UNSUPPORTED' : payment ? 'PAYMENT_REQUIRED' : 'INVALID_PARAMS',
      route === 'drag' ? 'INVALID_PARAMS' : clipboard ? 'would overwrite the clipboard' : payment ? 'payment-control' : 'step=guard-arguments');
    assert.equal(f.nativeReplies.length, 0);
    assert.equal(f.posts(), 0);
  });
}
for (const row of [0, 1, 2]) test(`numbered invocation refuses identical row ${row}`, () => {
  assert.throws(() => glideNumberDragInvocation({ app: 'Fixture', from: row, to: row },
    [{ windowId: '42', bundleId: 'test.pointer', app: 'Fixture' }]), /INVALID_PARAMS/);
});
offline('separate numbered and coordinate drags still post through the real client', async t => {
  for (const [from, to] of [[1, 2], [[60, 60], [900, 60]]]) {
    const f = await fixture(t);
    const result = await call(f, 'js', from, to);
    assert.equal(result.result.isError, false, plain(result.result));
    assert.equal(f.posts(), 29);
  }
});
offline('coordinate travel of exactly 8 points between separate hits is admitted', async t => {
  const f = await fixture(t, { tiny: true, travel: 8 });
  const result = await call(f, 'js', [40, 60], [56, 60]);
  assert.equal(result.result.isError, false, plain(result.result));
  assert.equal(f.posts(), 29);
});
test('stale-number drag scan checks source, destination, computed targets and leaves coordinate pairs alone', () => {
  const c = createReadCompactor();
  const tree = rows => 'Window: "Fixture", App: Fixture.\n0 standard window Fixture\n' + rows.map((v, i) => `\t${i + 1} button ${v}`).join('\n');
  const rows = Array.from({ length: 60 }, (_, i) => 'Row ' + i);
  c.process([{ type: 'text', text: tree(rows) }]);
  c.process([{ type: 'text', text: GUARD_MARK + tree(['New', ...rows]) }]);
  const window = { title: 'Fixture', app: 'Fixture', url: null };
  for (const code of ['app.drag(10, 1)', 'app.drag(1, 10)', 'app.drag([10,20], 10)', 'app.drag({id: "source"}, 10)'])
    assert.deepEqual(c.staleIndex(window, code), { number: 10 });
  assert.deepEqual(c.staleIndex(window, 'app.drag(1, target)'), { computed: 'target' });
  assert.equal(c.staleIndex(window, 'app.drag([10,20], [10,20])'), undefined);
});
