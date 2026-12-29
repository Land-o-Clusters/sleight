import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { checkDocument, checkOpening, checkMiss, checkWheel, edgeMatch, trials } from '../bench/winshot-checks.mjs';
import { runArms } from '../bench/menu-grid-probe.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';

const base = '8a3f783cdcaddab0bae1568f04849db984a2e6b8';
function replay(commit) {
  // Keep real list sites (including the old surface census) and replace the OS endpoints.
  let source = macDriverReplaySource({ commit }).replaceAll('CGWindowListCopyWindowInfo(', 'recordedList(');
  source = replaceOnce(source, 'final class DriverInventory {\n    let fixture:', 'final class DriverInventory {\n    var fixture:');
  source = replaceOnce(source, /func state\(appsOnly: Bool = false\) -> DriverObject \{[\s\S]*?let running = NSWorkspace\.shared\.runningApplications[\s\S]*?(?=        if appsOnly \{ return)/,
    'func state(appsOnly: Bool = false) -> DriverObject {\n        polls += 1\n        let apps = fixture!["apps"] as! [DriverObject]\n');
  source = replaceOnce(source, /func driverStart\(_ pid: pid_t\) -> String\? \{[\s\S]*?\n\}/, 'func driverStart(_ pid: pid_t) -> String? { "1.2" }');
  source = replaceOnce(source, '            // Read even on silence.', '            afterWait?(); afterWait = nil\n            // Read even on silence.');
  if (commit === base) {
    source = replaceOnce(source, /if let fixture = fixture \{\n            let rows = \(fixture\["inventoryCGWindows"\]/,
      match => match.replace('if let fixture = fixture {', 'if let fixture = fixture, false {'));
    source = replaceOnce(source, 'let visible: [DriverObject]\n        if let fixture {', 'let visible: [DriverObject]\n        if let fixture, false {');
    source = replaceOnce(source, 'if fixture != nil { own = visible }', 'if false { own = visible }');
    source = replaceOnce(source, /if let fixture = fixture \{\n            let rows = fixture\["cgWindows"\][^\n]*\n            return Set\(rows\.filter[^\n]*\n                \.compactMap \{ entry/, match => match.replace('if let fixture = fixture {', 'if let fixture = fixture, false {'));
  }
  else source = source.replaceAll('rows: fixture?["inventoryCGWindows"] as? [DriverObject]', 'rows: nil');
  const entry = readFileSync(new URL('./fixtures/winshot21.swift', import.meta.url), 'utf8');
  return replaceOnce(source, '\ndriverMain()\n', '\n' + entry + '\n');
}
function compile(t, commit) {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-winshot21-')));
  const path = join(dir, 'main.swift'), binary = join(dir, 'driver');
  stageSwiftFixture(import.meta.url, path, replay(commit));
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    ...commit ? ['-D', 'OLD_WINDOWS'] : [], '-module-cache-path', join(dir, 'modules'), path, '-o', binary],
  { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.equal(built.status, 0, built.stderr || String(built.error));
  return input => JSON.parse(execFileSync(binary, [], { input: JSON.stringify(input) + '\n', encoding: 'utf8',
    timeout: 20000, killSignal: 'SIGKILL' }));
}

// Recorded CG numbers, levels and rectangles. Names and process identities are replaced.
function row(id, layer, [X, Y, Width, Height], visible = true, title = '', pid = 42) {
  return { kCGWindowOwnerPID: pid, kCGWindowNumber: id, kCGWindowLayer: layer, kCGWindowName: title,
    kCGWindowBounds: { X, Y, Width, Height }, ...visible && { kCGWindowIsOnscreen: true } };
}
const doc = row(313491, 0, [159, 105, 1120, 720], true, 'Draft');
const helpers = [313496, 313495, 313494, 313497].map(id => row(id, 0, [0, 0, 1512, 33], false))
  .concat(row(313492, 0, [0, 482, 64, 64], false));
const pairs = [
  ['Word save sheet', row(313613, 0, [514, 263, 410, 404]), row(313612, 0, [589, 338, 260, 254], false)],
  ['Replace All', row(313708, 8, [548, 145, 416, 352]), row(313707, 8, [623, 220, 266, 202], false)],
  ['Firefox modal', row(262256, 0, [551, 125, 410, 434]), row(262255, 0, [626, 200, 260, 284], false)],
  ['menu', row(331124, 101, [541, 191, 310, 368]), row(331123, 101, [616, 266, 160, 218], false)],
  ['edge variation', row(2, 0, [0, 0, 290, 220]), row(3, 0, [0, 5, 260, 150], false)],
];
// Exercise the real arm sequence, replacing the Mac client and the scratch app only.
function probe(names, { reply, close, check = () => {} } = {}) {
  const trace = [], logs = [];
  const surface = (number, visible, frame) => ({ number, layer: 0, untitled: true, visible, frame });
  const document = surface(1, true, [0, 0, 400, 400]), sheet = surface(2, false, [100, 110, 100, 100]);
  const shell = surface(3, true, [90, 90, 130, 130]);
  const window = { pid: 10, windowId: '1', bundleId: 'org.sleight.MenuGridFixture', onScreen: true };
  const cells = Array.from({ length: 16 }, (_, i) => (i + 3) + ' button (disabled) Grid cell ' +
    (i % 4 + 1) + ' by ' + (1 + Math.floor(i / 4))).join('\n');
  let rows;
  const arms = names.map(arm => [arm, () => {
    trace.push(arm + '/create');
    return {
      async request(method, params) {
        trace.push(arm + '/' + method);
        const override = reply?.(arm, method, params);
        if (override) return override;
        if (method === 'health') return { accessibility: true };
        if (method === 'listWindows') return { windows: [window] };
        if (method === 'personState') return { reason: 'quiet', token: 'quiet' };
        if (method === 'getAXState') return { window, readId: rows.length,
          text: rows.length === 1 ? '1 button Open grid' : (rows[1].menu ? '2 menu (expanded)\n' : '') + cells };
        if (method === 'scroll') {
          rows.push({ receiver: 'queue', type: 22, window: arm.startsWith('head-') ? 2 : 1, dy: -20 });
          return { delivery: 'sent-unverified' };
        }
        assert.equal(method, 'click');
        if (params.args[0] === 1) {
          rows.push({ child: 2, surfaces: [document, { ...sheet, unevenHost: 3 }, shell] });
          return { delivery: 'sent-unverified', newWindows: arm.startsWith('head-') ? [{ windowId: '2' }] : [],
            openDialogs: [{ windowId: '2' }] };
        }
        assert.equal(params.args[0], 12);
        rows.push(...[1, 2].map(type => ({ receiver: 'grid', type, window: 2 })), { picked: 9 });
        return { delivery: 'sent-unverified' };
      },
      async close() { trace.push(arm + '/driver-close'); await close?.('driver'); },
    };
  }]);
  const result = runArms(arms, {
    winshot: true, check, keep: () => trace.push('keep'),
    log(row) { logs.push(row); if (row.step) trace.push(row.arm + '/' + row.step); },
    launch(arm) {
      rows = [{ pid: 10, document: 1, helper: 2, surfaces: [document, sheet] }];
      return { pid: 10, active() {}, records: () => rows, open: () => rows.push({ menu: 2 }),
        async close() { await Promise.resolve(); trace.push(arm + '/fixture-close'); await close?.('fixture'); } };
    },
  });
  return { result, logs, trace };
}

const stale = { code: 'STALE_ELEMENT', delivery: 'not-sent', retry: 'safe', personTookOver: false, unhealthy: false };
test('the base-edge opener can refuse without a retry or a false misaddress claim, and head-edge still runs', async () => {
  const { result, logs, trace } = probe(['base-wheel-menu', 'head-wheel-menu', 'base-edge', 'head-edge'], {
    reply(arm, method) { if (arm === 'base-edge' && method === 'click') throw Object.assign(Error(stale.code), stale); },
  });
  assert.equal(await result, false, 'The base sheet was never measured');
  assert.deepEqual(logs.filter(row => row.wheelAt).map(row => row.wheelAt), [1, 2]);
  for (const arm of ['base-wheel-menu', 'head-wheel-menu', 'base-edge', 'head-edge']) {
    assert.equal(trace.find(line => line.startsWith(arm + '/')), arm + '/start');
  }
  assert.equal(trace.filter(line => line === 'base-edge/click').length, 1);
  assert.ok(trace.indexOf('base-edge/open-grid') < trace.indexOf('base-edge/click'));
  for (const end of ['driver-close', 'fixture-close']) {
    assert.ok(trace.indexOf('base-edge/' + end) > trace.indexOf('base-edge/click'));
    assert.ok(trace.indexOf('base-edge/' + end) < trace.indexOf('head-edge/start'));
  }
  assert.ok(!trace.includes('keep'));
  assert.ok(logs.some(row => row.arm === 'base-edge' && row.step === 'open-grid' && row.status === 'refused' &&
    row.code === stale.code && row.delivery === stale.delivery));
  assert.ok(!logs.some(row => row.arm === 'base-edge' && row.edge));
  assert.ok(logs.some(row => row.arm === 'head-edge' && row.edge?.matchedOnlyByUnevenPass && row.edge.announced));
  assert.ok(logs.some(row => row.arm === 'head-edge' && row.picked === 9));
});

test('the printed opener must still belong to the read, and driver failures keep their details', async () => {
  const { result, logs, trace } = probe(['head-edge', 'head-panel'], {
    reply(arm, method, params) {
      if (method === 'getAXState') return { readId: 17, window: { windowId: '1' }, text: '\t1 button Open grid',
        truncated: true, incompleteSubtrees: [{ reason: 'repeated-node', count: 1, rows: [arm === 'head-edge' ? 1 : 3] }] };
      if (method === 'click') {
        assert.deepEqual([params.readId, params.args], [17, [1]]);
        throw Object.assign(Error('Window changed'), stale, { detail: 'retained target' });
      }
    },
  });
  assert.equal(await result, false);
  assert.ok(!trace.includes('head-edge/click'));
  const read = logs.find(row => row.arm === 'head-edge' && row.readId === 17);
  assert.deepEqual(read.incomplete, [{ reason: 'repeated-node', count: 1, rows: [1] }]);
  const refusal = logs.find(row => row.arm === 'head-panel' && row.code === stale.code);
  assert.equal(refusal.message, 'Window changed');
  assert.equal(refusal.detail, 'retained target');
});

test('head refusal, a read failure and an assertion all leave the remaining arms observable', async () => {
  const { result, logs } = probe(['head-edge', 'base-panel', 'head-panel', 'head-tiled'], {
    reply(arm, method) {
      if (arm === 'head-edge' && method === 'click') throw stale;
      if (arm === 'base-panel' && method === 'getAXState') throw Object.assign(Error(), { code: 'DRIVER_BUSY' });
      if (arm === 'head-panel' && method === 'getAXState') return { text: 'no button' };
    },
  });
  assert.equal(await result, false);
  assert.deepEqual(logs.filter(row => row.status === 'failed').map(row => row.code), ['STALE_ELEMENT', 'DRIVER_BUSY', 'ERR_ASSERTION']);
  assert.ok(logs.some(row => row.arm === 'head-tiled' && row.status === 'passed'));
});

test('person activity and uncertain release stop all arms, even on a successful reply or a stale refusal', async () => {
  for (const [at, value] of [['personState', { personTookOver: true }], ['personState', { reason: 'input-source-unknown' }],
    ['click', { personPaused: true }], ['click', { waitedForPersonMs: 3 }], ['click', { code: 'USER_STOPPED' }],
    ['click', { code: 'PERSON_TOOK_OVER' }], ['click', { ...stale, personTookOver: true }],
    ['click', { ...stale, cleanup: 'unconfirmed' }], ['click', { delivery: 'unknown' }],
    ['click', { stopRelease: 'unconfirmed' }], ['click', { inputSource: 'input source unknown' }]]) {
    const { result, trace } = probe(['base-edge', 'head-edge'], {
      reply(arm, method) { if (at === method) { if (value.code) throw value; return value; } },
    });
    await assert.rejects(result);
    if (at === 'personState') assert.ok(!trace.includes('base-edge/click'));
    assert.equal(trace.includes('keep'), value.delivery === 'unknown' || !!value.cleanup || !!value.stopRelease);
    assert.ok(trace.includes('base-edge/fixture-close') && trace.includes('base-edge/driver-close'));
    assert.ok(!trace.includes('head-edge/create'));
  }
});

test('a cleanup error or lost away marker takes precedence over an ordinary refusal', async () => {
  for (const failure of ['driver', 'fixture', 'marker']) {
    let stopped = false;
    const { result, trace } = probe(['base-edge', 'head-edge'], {
      reply(arm, method) { if (method === 'click') throw stale; },
      close(which) { if (which === failure) throw Error('close'); stopped = failure === 'marker'; },
      check() { if (stopped) throw Error('STOPPED'); },
    });
    await assert.rejects(result);
    assert.ok(trace.includes('base-edge/driver-close') && trace.includes('base-edge/fixture-close'));
    assert.equal(trace.includes('keep'), failure !== 'marker');
    assert.ok(!trace.includes('head-edge/create'));
  }
});

test('night probe checks the layout, the base failure and the actual receiving window', () => {
  execFileSync(process.execPath, ['--check', 'bench/menu-grid-probe.mjs'], { timeout: 20000, killSignal: 'SIGKILL' });
  const surface = (number, visible, frame) => ({ number, layer: 0, untitled: true, visible, frame });
  const surfaces = [surface(1, true, [0,0,800,600]), surface(2, false, [160,100,260,120]),
    surface(3, true, [120,60,340,200]), surface(4, false, [130,110,64,64])];
  const ready = { surfaces, document: 1, helper: 4 }, initial = { window: { windowId: '1' }, text: 'Open grid' };
  checkDocument(ready, initial);
  assert.throws(() => checkDocument({ ...ready, helper: 3 }, initial), assert.AssertionError);
  const unplaced = surface(4, false, [0, 0, 0, 0]);
  assert.throws(() => checkDocument({ ...ready, surfaces: [surfaces[0], unplaced] }, initial), assert.AssertionError);
  const start = { delivery: 'sent-unverified' };
  const base = { ready, kind: 'helper', head: false, start, capture: { surfaces, child: 2, helper: 4 }, opened: [], dialogs: [2] };
  checkOpening(base);
  const head = { ...base, head: true, opened: [2] };
  checkOpening(head);
  for (const invalid of [{ ...base, opened: [2] }, { ...head, opened: [2,3] },
    { ...head, dialogs: [] }, { ...head, opened: [2,2] }])
    assert.throws(() => checkOpening(invalid), assert.AssertionError);
  const down = [{ type: 1, window: 1 }];
  checkMiss(1, 2, start, [], down);
  for (const [result, picked, events] of [[start, [], []], [start, [9], down], [{ delivery: 'not-sent' }, [], down]])
    assert.throws(() => checkMiss(1, 2, result, picked, events), assert.AssertionError);
});

test('edge trial distinguishes even, uneven and ordinary windows from AX confirmation', () => {
  const match = (host, dialogs = [2]) => edgeMatch({ child: 2, surfaces: [{ number: 2, ...host }] }, [2], dialogs);
  assert.deepEqual(match({ unevenHost: 3 }), { evenHost: null, unevenHost: 3, matchedOnlyByUnevenPass: true, announced: true });
  assert.equal(match({ unevenHost: 3 }, []).announced, false);
  assert.equal(match({ evenHost: 3 }).matchedOnlyByUnevenPass, false);
  assert.equal(match({}).matchedOnlyByUnevenPass, false);
});

test('night wheels must reach the actual popup on head and the document on base', () => {
  assert.deepEqual(trials.slice(0, 6), ['wheel-menu', 'edge', 'panel', 'wheel-popover', 'popover', 'wheel-longmenu']);
  const base = { head: false, document: 7, target: 8, result: { delivery: 'sent-unverified' } };
  const wheel = { type: 22, window: 8, dy: -20 }, doc = { ...wheel, window: 7 };
  const head = { ...base, head: true, events: [wheel] };
  checkWheel({ ...base, events: [doc] });
  checkWheel(head);
  assert.throws(() => checkWheel({ ...base, events: [wheel] }), assert.AssertionError);
  for (const events of [[], [doc], [doc, wheel], [{ ...wheel, dy: 0 }], [wheel, { type: 1 }]])
    assert.throws(() => checkWheel({ ...head, events }), assert.AssertionError);
  assert.throws(() => checkWheel({ ...head, result: { delivery: 'not-sent' } }), assert.AssertionError);
});

test('winshot21 replaces every window server read in the inert driver', () => {
  assert.doesNotMatch(replay(), /CGWindowListCopyWindowInfo\(/);
});
for (const commit of process.argv.includes('--compare-base') ? [base, undefined] : [undefined])
  test('winshot21 ' + (commit?.slice(0, 9) ?? 'head'), { skip: process.platform !== 'darwin', timeout: 480000 }, async t => {
    const run = compile(t, commit);
    const plain = [doc, ...helpers, row(80, 8, [600, 120, 330, 200], true, 'Insert Table'),
      row(81, 3, [25, 20, 400, 120], true, 'Panel'), row(82, 19, [420, 200, 110, 260])];
    const ids = rows => rows.map(r => r.kCGWindowNumber);
    assert.deepEqual(run({ rows: plain }).ids, ids(plain));
    for (const [name, shell, inner] of pairs) await t.test(name, () => {
      const rows = [shell, doc, ...helpers, inner];
      const result = run({ rows });
      if (commit) {
        assert.deepEqual(result.ids, ids(rows.filter(r => r.kCGWindowLayer !== 101)));
        assert.notDeepEqual(result.ids, ids([inner, doc, ...helpers]));
        return;
      }
      if (name === 'edge variation') {
        assert.deepEqual(result.ids, ids(rows), 'uneven margins without AX keep both rows');
        assert.deepEqual(result.visible, ids([shell, doc]));
        return;
      }
      assert.deepEqual(result.ids, ids([inner, doc, ...helpers]));
      assert.deepEqual(result.visible, ids([inner, doc]));
      assert.deepEqual(result.hosts, [shell.kCGWindowNumber]);
      assert.deepEqual(result.calls, ['visible', 'all']);
    });
    assert.deepEqual(run({ launch: true, rows: [doc] }), { active: true, sole: 313491 });
    assert.deepEqual(run({ launch: true, rows: plain }), { active: false });
    const sheetRows = pairs[0].slice(1);
    // The same overlap would remove a stop for one lease and add it for the other.
    const under = { ...doc, kCGWindowOwnerPID: 43 };
    for (const [below, point, owner, byInner] of [
      [[under], [600, 350], 42, 42], [[doc], [520, 310], 42, 42],
      [[under], [520, 310], 42, 43], [[], [520, 310], 42, undefined], [[under], [250, 180], 43, 43],
    ]) {
      const result = run({ point, rows: [sheetRows[0], ...below, sheetRows[1]] });
      assert.equal(result.owner, owner);
      if (!commit) assert.equal(result.byInner, byInner);
    }
    function closed(rows, id = doc.kCGWindowNumber, samples) {
      const result = run({ closed: String(id), rows, samples });
      return [result.closedWindow, result.closedLastWindow, result.windowCount];
    }
    assert.deepEqual(closed([]), [true, true, 0]);
    assert.deepEqual(closed(helpers), [true, false, helpers.length]);
    assert.deepEqual(closed([{ ...doc, kCGWindowIsOnscreen: false }]), [false, false, 1]);
    assert.deepEqual(closed([{ ...helpers[0], kCGWindowIsOnscreen: null }]), [false, false, 1]);
    assert.deepEqual(closed([doc], undefined, [[doc], []]), [true, true, 0]);
    assert.deepEqual(closed(sheetRows), [false, false, commit ? 2 : 1]);
    assert.deepEqual(closed(sheetRows, 313612, [sheetRows, []]), commit ? [false, false, 2] : [true, true, 0]);
    assert.deepEqual(closed(sheetRows, 313613, [sheetRows, []]), [true, true, 0]);
    assert.deepEqual(run({ launch: true, rows: sheetRows }), commit ? { active: false } : { active: true, sole: 313612 });
    assert.deepEqual(run({ launch: true, rows: [doc, ...sheetRows] }), { active: !commit });
    assert.deepEqual(run({ health: true, rows: plain }).windowNumbers, [313491]);
    for (const [, shell, inner] of [pairs[0], pairs[2]]) {
      const health = run({ health: true, rows: [shell, doc, ...helpers, inner] });
      assert.deepEqual(health.windowNumbers, ids(commit ? [shell, doc, inner] : [inner, doc]));
      assert.equal(health.onScreen, 2);
    }
    for (const [name, rows, expected] of [
      ['untitled parent', [row(291457, 0, [80,620,420,202]), row(291459, 0, [85,585,410,272]), row(291458, 0, [160,660,260,122], false)], [291457, 291458]],
      ['alert on save sheet', [row(2, 0, [514,263,410,352]), sheetRows[0], doc, ...helpers, sheetRows[1], row(1, 0, [589,338,260,202], false)], [1, 313612, 313491, ...ids(helpers)]],
      ['sheet above a helper', [row(601, 0, [-37,10,830,600]), row(500, 0, [0,33,756,949], true, 'Doc'), ...helpers, row(600, 0, [38,85,680,450], false)], [600, 500, ...ids(helpers)]],
      ...[756, 1512].map(width => ['untitled width ' + width, [row(500, 0, [0,33,width,949]), ...helpers], [500, ...ids(helpers)]]),
      ['other Space or minimized', [row(500, 0, [100,100,900,700]), row(700, 0, [300,200,400,300], false, 'Other')], [500, 700]],
    ]) await t.test(name, () => assert.deepEqual(run({ rows }).ids, commit ? ids(rows) : expected));
    for (const delayed of ['wait', 'walk']) for (const plain of [true, false])
      await t.test((plain ? 'panel' : 'dialog') + ' arriving during ' + delayed, () => {
        const result = run({ rows: [doc], after: [doc, row(41, 3, [20, 20, 100, 200], true, 'Later')], delayed, ...plain && { plain } });
        assert.deepEqual(result.new, ['41'], JSON.stringify(result));
        assert.deepEqual(result.open, plain ? [] : ['41']);
      });
    const [, host, save] = pairs[0], alert = row(1, 0, [589,338,260,202], false);
    const centered = row(2, 0, [514,263,410,352]), other = row(3, 0, [599,348,240,234], false);
    const blank = { ...doc, kCGWindowName: '' };
    for (const [name, parent, added, modal, expected] of [
      ['untitled document', blank, [host, save], undefined, ['313612']],
      // Both CG pairs resolve. The alert covers the sheet's hit point, so only the alert is actionable.
      ['stacked modals', doc, [centered, host, save, alert], save, ['1']],
      ['leftover even row', doc, [host, other, save], undefined, ['313612']],
      ['competing even modals', doc, [host, other, save], other, []],
      ['competing AX modal alone', doc, [host, save], other, []],
      ['unequal margins', doc, [host, alert, save], alert, ['313612']],
      ['helper under sheet', doc, [host, row(5, 0, [520,275,64,64], false), save], undefined, ['313612']],
      ['clipped edge with AX', doc, pairs[4].slice(1), undefined, commit ? [] : ['3']],
    ]) await t.test('announce ' + name, () => {
      const result = run({ rows: [parent], after: [parent, ...added], modal });
      assert.deepEqual(result.open, expected, JSON.stringify(result));
      if (!commit) assert.deepEqual(result.new.sort(), expected, JSON.stringify(result));
    });
    await t.test('a clipped sheet still needs a hit and no AX window at the outer frame', () => {
      const [, outer, sheet] = pairs[4], rows = [doc], after = [doc, outer, sheet];
      const result = run({ rows, after, sheet: true });
      assert.deepEqual(result.new, commit ? [] : ['3']);
      if (!commit) {
        assert.deepEqual(result.pending, []);
        assert.deepEqual(run({ rows, after, sheet: true, miss: true }).new, []);
        assert.ok(!run({ rows, after, sheet: true, modal: outer }).new.includes('3'));
      }
    });
    const samples = [];
    for (const [name, shell, inner] of pairs.slice(0, 3)) await t.test(name + ' after input', () => {
      const sheet = name.includes('sheet'), id = String(inner.kCGWindowNumber);
      const inspect = (miss = false) => run({ rows: [doc], after: [shell, doc, inner], sheet, miss });
      const result = inspect();
      assert.deepEqual(result.open, [id], JSON.stringify(result));
      assert.deepEqual(result.new, commit ? [] : [id], JSON.stringify(result));
      if (!commit) {
        assert.deepEqual(result.pending, []);
        assert.deepEqual(inspect(true).new, []);
      }
    });
    for (let i = 0; i < 9; i++) {
      const result = run({ rows: [doc], after: [doc] });
      if (!i) t.diagnostic('full click ' + JSON.stringify(result));
      assert.deepEqual(result.post, commit ? ['all', 'visible', 'all', 'visible'] : ['all', 'all'], JSON.stringify(result));
      assert.deepEqual(result.calls, ['all', 'visible', ...result.post]);
      if (i > 1) samples.push(result.ms);
    }
    t.diagnostic('post-input lists ' + (commit ? 4 : 2) + ', fixture click + read median ms (n=7) ' + samples.sort((a,b) => a-b)[3].toFixed(3));
    if (commit) return;
    const [, shell, inner] = pairs[0];
    for (const rows of [
      [shell, inner, { ...inner, kCGWindowNumber: 5 }], [shell, inner, { ...shell, kCGWindowNumber: 6 }],
      [shell, { ...inner, kCGWindowLayer: 8 }], [shell, { ...inner, kCGWindowIsOnscreen: null }],
      [shell, { ...inner, kCGWindowBounds: shell.kCGWindowBounds }], [shell, row(7, 0, [500, 320, 220, 100], false)],
      [{ ...shell, kCGWindowName: 'Document' }, inner], [{ ...shell, kCGWindowAlpha: 0 }, inner],
    ]) assert.deepEqual(run({ rows }).ids, ids(rows));
    for (const other of [{ ...shell, kCGWindowOwnerPID: 43 }, { ...shell, kCGWindowLayer: 50 }, { ...shell, kCGWindowAlpha: 0 }]) {
      const result = run({ rows: [doc, other, inner] });
      assert.deepEqual(result.calls, ['visible']);
      assert.deepEqual(result.hosts, []);
    }
  });
