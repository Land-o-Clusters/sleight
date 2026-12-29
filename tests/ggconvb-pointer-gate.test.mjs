// ggconvB (D62 batch B): pointer, drag and wheel posts go through DriverGate.post,
// one decision per primitive, and every up spends its down's Hold.
// Base replay: the same runtime request on the D61-era pin 83524ed54.
// Mutants: GGCONVB_MUTANT=<route mutant> or GGCONVB_GATE_MUTANT=<gate mutant>
// must fail this file at the assertion named after the mutant.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compilePointerGateFixture, mutants } from './fixtures/ggconvb-pointer-gate.mjs';

const BASE = '83524ed547944e1e5059e565b67385619e562ba6';
const mutant = process.env.GGCONVB_MUTANT;
const darwin = process.platform === 'darwin';
const offline = (name, fn) => test(name, { skip: !darwin && 'native fixture needs macOS', timeout: 1800000 }, fn);

const bounds = { x: 0, y: 0, width: 800, height: 600 };
const button = (key, title, x, extra = {}) => ({ key, AXRole: 'AXButton', AXTitle: title, AXIdentifier: key, pid: 42,
  frame: { x, y: 20, width: 120, height: 60 }, ...extra });
// Source and Destination are separate buttons on one row. Between them sits a
// secure field, or another process's surface, that the drag path crosses.
function inventory({ between } = {}) {
  const children = [button('source', 'Source', 20), button('destination', 'Destination', 600)];
  if (between === 'secure') children.push({ key: 'secret', AXRole: 'AXSecureTextField', AXTitle: 'Password', pid: 42,
    frame: { x: 300, y: 20, width: 120, height: 60 } });
  if (between === 'cover') children.push({ key: 'cover', AXRole: 'AXGroup', AXTitle: 'Overlay', pid: 99,
    frame: { x: 300, y: 0, width: 120, height: 600 } });
  if (between === 'cover-source') children.push({ key: 'cover', AXRole: 'AXGroup', AXTitle: 'Overlay', pid: 99,
    frame: { x: 0, y: 0, width: 200, height: 200 } });
  return { apps: [{ id: 'test.pointer', name: 'Fixture', pid: 42, processStart: '1.2' }],
    windows: [{ windowId: '7', processStart: '1.2', bounds, pid: 42, bundleId: 'test.pointer', app: 'Fixture',
      title: 'Fixture', onScreen: true, layer: 0, hidden: false }],
    trees: { 7: { key: 'root', AXRole: 'AXWindow', AXTitle: 'Fixture', AXFullScreen: false, AXMinimized: false, pid: 42,
      frame: bounds, children } } };
}

let head, base;
before(() => {
  if (!darwin) return;
  head = compilePointerGateFixture({ mutant });
  if (!mutant) base = compilePointerGateFixture({ base: BASE });
});
// Row numbers follow the read: 1 Source, 2 Destination.
const act = (native, method, args, between, options = {}) => {
  const [read, reply] = native({ fixture: inventory({ between }), method, args, ...options });
  assert.equal(read.ok, true, JSON.stringify(read).slice(0, 2000));
  return reply;
};
const MOVE = '42:5', DOWN = '42:1', UP = '42:2', DRAGGED = '42:6';

// Construction boundary: the enforced input tripwire over batch B's own files.
// The full helper cannot pass it until every batch converts, so this checks
// each batch B file with the production validator and plants the old edges.
test('batch B files pass the input tripwire and their legacy edges trip it', async () => {
  const { validateMacDriverInputSource } = await import('../plugins/sleight/lib/mac-driver/build.mjs');
  const read = name => readFileSync(new URL(`../plugins/sleight/lib/mac-driver/native/${name}`, import.meta.url), 'utf8');
  for (const name of ['DriverPointer.swift', 'DriverInputRegistrar.swift']) {
    assert.doesNotThrow(() => validateMacDriverInputSource(read(name), name), name);
  }
  const pointer = read('DriverPointer.swift');
  const anchor = 'do { hold = try DriverGate.post(intent, handle) }';
  for (const planted of ['event.postToPid(pid)', 'try prepared.post(index)', 'try registry.post("pointer", release: nil, finishing: true, {})',
    'let f = dlsym(nil, "CGEventSetWindowLocation")', 'let g = DriverGate.self']) {
    assert.throws(() => validateMacDriverInputSource(pointer.replace(anchor, `${planted}\n            ${anchor}`), 'DriverPointer.swift'),
      /DRIVER_INPUT_CAPABILITY/, planted);
  }
});

test('each mutant anchor matches the head source exactly once', () => {
  for (const [name, [file, from]] of Object.entries(mutants)) {
    const source = readFileSync(new URL(`../plugins/sleight/lib/mac-driver/native/${file}`, import.meta.url), 'utf8');
    assert.equal(source.split(from).length, 2, name);
  }
});

offline('drag: 28 gate decisions and one Hold release replay the base 29 events', () => {
  const expected = [MOVE, DOWN, ...Array(26).fill(DRAGGED), UP];
  if (base) {
    const was = act(base, 'drag', [1, 2]);
    assert.equal(was.ok, true, JSON.stringify(was).slice(0, 2000));
    assert.deepEqual(was.events, expected);
  }
  const now = act(head, 'drag', [1, 2]);
  assert.equal(now.ok, true, 'skip-gate, unbound-target: ' + JSON.stringify(now).slice(0, 2000));
  assert.deepEqual(now.events, expected, 'skip-gate: every primitive reaches the gate sink');
  assert.equal(now.result.delivery, 'sent-unverified');
  assert.deepEqual(now.hitXs, [], 'drag uses the retained coordinates');
});

// Safari drops a press and every move that arrive while it knows it is inactive (2026-12-25). Clicks had the interval, drags didn't.
offline('a click and a whole drag into a background app run inside one active interval', () => {
  for (const [method, args, expected] of [['click', [1], [DOWN, UP]], ['drag', [1, 2], [MOVE, DOWN, ...Array(26).fill(DRAGGED), UP]]]) {
    const reply = act(head, method, args, undefined, { behind: true });
    assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 2000));
    assert.deepEqual(reply.events.filter(e => e !== '42:0'), ['activation', ...expected, 'deactivation'], method);
    assert.equal(reply.releaseConfirmed, true, method);
  }
});

// The next guard sees only that some key went down. Letting go before looking up which app has the key dropped the drag.
offline('typing in another app during a background drag leaves the button down to the end', () => {
  for (const typing of ['elsewhere', 'building']) {
    const reply = act(head, 'drag', [1, 2], undefined, { behind: true, typing });
    assert.equal(reply.ok, true, typing + ' ' + JSON.stringify(reply).slice(0, 2000));
    assert.deepEqual(reply.events.filter(e => e !== '42:0'), ['activation', MOVE, DOWN, ...Array(26).fill(DRAGGED), UP, 'deactivation'], typing);
    assert.equal(reply.releaseConfirmed, true, typing);
  }
});
offline('typing in another app while a background click is built keeps the app active for it', () => {
  const reply = act(head, 'click', [1], undefined, { behind: true, typing: 'building' });
  assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 2000));
  assert.deepEqual(reply.events.filter(e => e !== '42:0'), ['activation', DOWN, UP, 'deactivation']);
});
offline('typing in the dragged app, or Escape, still lets go before the end', () => {
  for (const typing of ['here', 'escape']) {
    const reply = act(head, 'drag', [1, 2], undefined, { behind: true, typing }), events = reply.events.filter(e => e !== '42:0');
    assert.equal(reply.ok, false, typing);
    assert.equal(events.filter(e => e === UP).length, 1, typing);
    assert.equal(events.at(-1), 'deactivation', typing + ' ' + events.join(' '));
    assert.ok(events.filter(e => e === DRAGGED).length < 26, typing + ' ' + events.length);
    assert.equal(reply.releaseConfirmed, true, typing);
    // Nobody confirmed the drop, whatever cut it off. The background check can see Escape before the drag's own guard does, and
    // then the handler already says who stopped it. This fixture skips the reply loop, which says USER_STOPPED for both.
    const codes = typing === 'escape' ? ['ACTION_UNCONFIRMED', 'USER_STOPPED'] : ['ACTION_UNCONFIRMED'];
    assert.ok(codes.includes(reply.error.code), typing + ' ' + reply.error.code);
    assert.equal(reply.error.disposition?.delivery ?? reply.error.delivery, 'unknown', typing);
  }
});

// The first click into a window behind another of the same app only brings it forward (TextEdit, 2026-12-25).
offline('a click or drag puts its own window ahead of the app\'s others first, a scroll and a palette don\'t', () => {
  for (const [method, args, state, first] of [['click', [1], { axFocusedWindow: 1, axMainWindow: 1 }, [':AXMain', ':AXRaise', '42:1']],
    ['drag', [1, 2], { axFocusedWindow: 1, axMainWindow: 1 }, [':AXMain', ':AXRaise', '42:5']], ['click', [1], { axFocusedWindow: 1, axMainWindow: 0 }, ['42:1']],
    ['click', [1], { axFocusedWindow: 0, axMainWindow: 0 }, ['42:1']], ['scroll', [1, 'down', { pixels: 20 }], { axFocusedWindow: 1, axMainWindow: 1 }, []]]) {
    const fixture = inventory(), root = fixture.trees[7];
    if (method === 'scroll') root.children = [{ key: 'scroll', AXRole: 'AXScrollArea', AXIdentifier: 'scroll', pid: 42, frame: bounds, AXParent: { ...root, children: [] }, children: root.children }];
    Object.assign(fixture, state, { axWindows: [root, { ...root, AXTitle: 'Other', children: [] }] });
    const [, reply] = head({ fixture, method, args }), events = reply.events.map(event => event.replace(/^[^:]*(?=:AX)/, ''));
    assert.equal(reply.ok, true, method + ' ' + JSON.stringify(reply).slice(0, 1500));
    assert.deepEqual(events.filter(event => event !== '42:0').slice(0, first.length), first, method + ' ' + events.join(' '));
    assert.equal(events.filter(event => event.includes(':AXMain')).length, first[0] === ':AXMain' ? 1 : 0, method);
  }
});

// A renamed row sorts away and the next one slides under the last click. Finder opened that folder: two clicks on one spot (2026-12-25).
offline('a second click on the same spot of a list waits the double-click time out, other clicks don\'t', () => {
  const row = (name, y) => ({ key: name, AXRole: 'AXRow', AXTitle: name, pid: 42, frame: { x: 20, y, width: 700, height: 20 } });
  const list = rows => ({ ...inventory().trees[7], children: [{ key: 'list', AXRole: 'AXOutline', AXIdentifier: 'ListView', pid: 42, frame: { x: 20, y: 20, width: 700, height: 500 }, children: rows }] });
  const number = (tree, name) => 2 + tree.children[0].children.findIndex(item => item.key === name);
  const gaps = (fixture, args, again, extra = {}) => { const replies = head({ fixture, method: 'click', args, again, ...extra });
    for (const reply of replies) assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 1500));
    for (const reply of replies.slice(1)) assert.equal(reply.events.filter(event => event === DOWN).length, 1, reply.events.join(' '));
    return replies.slice(2).map((reply, i) => reply.at - replies[i + 1].at); };
  const before = list([row('Box2', 40), row('Box3', 60)]), slid = list([row('Box3', 40), row('Crate 2', 60)]), fixture = { ...inventory(), trees: { 7: before } };
  for (const behind of [false, true]) {
    const [same] = gaps(fixture, [number(before, 'Box2')], [[number(slid, 'Box3')]], { after: slid, behind }); assert.ok(same >= 0.55, `slid under the last click: ${same}`);
    const [apart] = gaps(fixture, [number(before, 'Box2')], [[number(slid, 'Crate 2')]], { after: slid, behind }); assert.ok(apart < 0.5, `another row: ${apart}`);
    // A stepper, or "next": the same button three times at once.
    for (const gap of gaps(inventory(), [1], [[1], [1]], { behind })) assert.ok(gap < 0.5, `the same button: ${gap}`);
  }
  // A wanted double click on that row goes out at once.
  const replies = head({ fixture, method: 'click', args: [number(before, 'Box2')], again: [[number(slid, 'Box3'), { clickCount: 2 }]], after: slid });
  assert.equal(replies[2].ok, true, JSON.stringify(replies[2]).slice(0, 1500)); assert.equal(replies[2].events.filter(event => event === DOWN).length, 2);
  assert.ok(replies[2].at - replies[1].at < 0.5, `a wanted double click: ${replies[2].at - replies[1].at}`);
});

// New mail arrives, or a file gets another name, and the list sorts between Claude's read and the click.
offline('a click lands on the row where it stands now', () => {
  const at = y => ({ x: 20, y, width: 700, height: 20 }), row = (key, y) => ({ key, AXRole: 'AXRow', AXTitle: key, pid: 42, frame: at(y), children: [] });
  const tree = { ...inventory().trees[7], children: [{ key: 'list', AXRole: 'AXTable', pid: 42, frame: { x: 20, y: 20, width: 700, height: 500 }, children: [row('Ann', 40), row('Ben', 60), row('Cem', 80)] }] };
  const click = (moved, method = 'click') => { const reply = head({ fixture: { ...inventory(), trees: { 7: tree } }, method, args: [3], moved })[1];
    assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 1500)); return reply.point; };
  assert.deepEqual(click({}), [370, 70]);
  for (const method of ['click', 'doubleClick']) assert.deepEqual(click({ Ann: at(60), Ben: at(80), Cem: at(100) }, method), [370, 90], method);
  // Nothing new for an element that is gone or has no size: the place from the read, as before.
  assert.deepEqual(click({ Ben: null }), [370, 70]);
  assert.deepEqual(click({ Ben: { ...at(60), height: 0 } }), [370, 70]);
});

offline('witness drain budget includes 50 ms and rejects a late or failed drain', () => {
  for (const [drainMs, failedDrain] of [[49, false], [50, false], [51, false], [0, true]]) {
    const [read] = head({ fixture: inventory(), method: 'click', args: [1], drainMs, failedDrain, proofOnly: true });
    const up = !failedDrain && drainMs <= 50;
    assert.deepEqual(read.drainSeconds, [0, drainMs / 1000]);
    assert.deepEqual(read.proof, { up, reason: up ? 'listening' : 'drain-timeout', generation: up ? 0 : 1 });
    assert.deepEqual(read.events, []);
  }
});

offline('the default witness clock observes a successful 51 ms drain as late', () => {
  const [read] = head({ fixture: inventory(), method: 'click', args: [1], proofOnly: true, defaultProvider: true, drainMs: 51 });
  const [start, end] = read.drainSeconds;
  assert.ok(start > 0);
  assert.equal(end, start + 0.051);
  assert.deepEqual(read.proof, { up: false, reason: 'drain-timeout', generation: 1 });
  assert.deepEqual(read.events, []);
});

offline('click and doubleClick: one bound decision per down, each up a Hold release', () => {
  for (const [method, downs] of [['click', 1], ['doubleClick', 2]]) {
    const expected = Array(downs).fill([DOWN, UP]).flat();
    if (base) {
      const was = act(base, method, [1]);
      assert.equal(was.ok, true, JSON.stringify(was).slice(0, 2000));
      assert.deepEqual(was.events.filter(e => e !== '42:0'), expected, method);
    }
    const now = act(head, method, [1]);
    assert.equal(now.ok, true, `unbound-target, skip-gate (${method}): ` + JSON.stringify(now).slice(0, 2000));
    assert.deepEqual(now.events.filter(e => e !== '42:0'), expected, method);
  }
});

offline('wheel dispatch uses the retained scroll area', () => {
  const fixture = inventory();
  const root = fixture.trees[7];
  root.children = [{ key: 'scroll', AXRole: 'AXScrollArea', AXIdentifier: 'scroll', pid: 42,
    frame: bounds, AXParent: { ...root, children: [] }, children: root.children }];
  for (const hostMs of [0, 60, 150]) {
    const [read, reply] = head({ fixture, method: 'scroll', args: [1, 'down', { pixels: 20 }], hostMs });
    assert.equal(read.ok, true);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.hitXs.length, 0);
    assert.deepEqual(reply.events, ['42:22']);
    assert.equal(reply.releaseConfirmed, true);
  }
});

offline('a clipped web control is revealed once before a balanced click', () => {
  const fixture = inventory();
  const root = fixture.trees[7];
  root.AXSubrole = 'AXStandardWindow';
  root.children = [{ key: 'scroller', AXRole: 'AXScrollArea', pid: 42, frame: bounds, children: [
    { key: 'document', AXRole: 'AXWebArea', pid: 42, frame: bounds, children: [
      button('source', 'Details', 20, { actions: ['AXScrollToVisible', 'AXPress'],
        actionDescriptions: { AXScrollToVisible: 'AXScrollToVisible' }, frame: { x: 20, y: 650, width: 120, height: 60 } }),
    ] },
  ] }];
  fixture.axWindows = [root];
  const [read, reply] = head({ fixture, reveal: true, method: 'click', args: [] });
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.deepEqual(reply.events.map(event => event.split(':').at(-1)), ['AXScrollToVisible', '1', '2']);
  assert.equal(reply.releaseConfirmed, true);
});

function stoppedAtBarrier(now) {
  // x = 80 + 580*i/25 first enters [300,420) on step 10.
  assert.equal(now.ok, false);
  assert.equal(now.site, 500061);
  assert.equal(now.hitXs.length, 14);
  assert.equal(now.hitXs.at(-1), 312);
  assert.deepEqual(now.events, [MOVE, DOWN, ...Array(9).fill(DRAGGED), UP]);
  assert.equal(now.releaseConfirmed, true);
}

offline('process-scoped clicks do not need a fresh hit or read lineage', () => {
  for (const between of ['secure', 'cover', 'cover-source']) {
    const reply = act(head, 'click', [1], between, { noLineage: true });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.events.filter(e => e !== '42:0'), [DOWN, UP]);
    assert.equal(reply.releaseConfirmed, true);
  }
});
offline('Stop prevents drag dispatch, a yielding registry waits and resumes', () => {
  for (const [state, code] of [['stopped', 'USER_STOPPED'], ['yielding', 'PERSON_TOOK_OVER']]) {
    const was = { stopped: [], yielding: [MOVE] };
    if (base) {
      const replay = act(base, 'drag', [1, 2], undefined, { registry: state });
      assert.equal(replay.error?.code, code, JSON.stringify(replay).slice(0, 1000));
      assert.deepEqual(replay.events, was[state], `base ${state}`);
    }
    const now = act(head, 'drag', [1, 2], undefined, { registry: state });
    if (state === 'yielding') {
      assert.equal(now.ok, true, JSON.stringify(now));
      assert.ok(now.events.includes(DOWN) && now.events.includes(UP));
      continue;
    }
    assert.equal(now.ok, false, `no-legacy-dispatch (${state}): ` + JSON.stringify(now).slice(0, 1000));
    assert.equal(now.error.code, code, `no-legacy-dispatch (${state})`);
    assert.deepEqual(now.events.filter(e => e !== '42:0'), [], `no-legacy-dispatch (${state}): nothing goes out`);
  }
});
