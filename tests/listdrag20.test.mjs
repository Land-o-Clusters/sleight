import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { compilePointerGateFixture } from './fixtures/ggconvb-pointer-gate.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';
import { fixture, text } from './fixtures/grf1-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { normalizeMacAction } from '../plugins/sleight/lib/repl/arguments.mjs';
import { glideArgumentError } from '../plugins/sleight/lib/native-arguments.mjs';
import { glideNumberDragInvocation } from '../plugins/sleight/lib/mac-driver/number-drag.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { glideJsDescription } from '../plugins/sleight/lib/tool-description.mjs';

const base = 'd8739c7a032e9d68388be0b95033420ed43493e3';
const notice = 'Sent a release at the starting point. The row may have moved. Check the list.';
const frame = { x: 0, y: 0, width: 800, height: 600 };
const point = [[180, 120], [180, 220]];
const reorder = { reorder: true };
test('reorder is visible in the JS call and argument recovery', () => {
  assert.match(glideJsDescription(), /app\.drag\(8,9\).*web.*Chromium.*app\.drag\(8,9,\{reorder:true\}\)/);
  assert.match(glideArgumentError('drag',[1,2,{}]), /reorder:true/);
  assert.throws(() => normalizeMacAction('drag',[1,2,{}]), /reorder:true/);
});
test('drag tool keeps reorder through points, mixed pairs and timing correction, never through text transfer', () => {
  const args = { app:'Fixture', windowId:7, from:point[0], to:point[1], ...reorder };
  const invoke = change => glideNumberDragInvocation({ ...args, ...change }, [{app:args.app,windowId:'7'}]);
  for (const pair of [{}, {from:1}, {to:2}, {from:1,to:2}]) assert.match(invoke(pair), /, \{reorder:true\}\);$/);
  assert.throws(() => invoke({steps:10}), /"reorder":true/);
  assert.doesNotMatch(invoke({reorder:false}), /reorder/);
  assert.throws(() => invoke({toWindowId:8}), /ACTION_UNSUPPORTED/);
  assert.equal(invoke({from:'the current text selection',to:'end of line 2'}), null);
  for (const value of [1, null, 'true']) assert.throws(() => invoke({reorder:value}), /INVALID_PARAMS/);
});
test('the separate drag tool reaches the same Glide driver once', {skip:replWorkerSkip}, async t => {
  const f = await parityRuntime(t, { extraTree:'\n\t2 button Next', nativeRequest(method, params, window) {
    if (method === 'drag') return { window, delivery:'sent-unverified', retry:'read-first' };
  } });
  const read = await f.call('js', {code:'let app = await cua.getApp("TextEdit"); await app.getAXState();'});
  assert.equal(read.result.isError, false, plain(read.result));
  const result = await f.call('drag', {app:'TextEdit',windowId:101,from:1,to:2,...reorder});
  assert.deepEqual(f.calls.filter(c => c.method === 'drag').map(c => c.params.args), [[1,2,reorder]], plain(result.result));
});
test('only a literal true reorder option extends the two-target Glide API', () => {
  for (const args of [[11, 13], [11, 13, reorder], [...point, reorder], [11, point[1], reorder]]) {
    assert.equal(glideArgumentError('drag', args), undefined);
    assert.deepEqual(normalizeMacAction('drag', args).args, args);
  }
  for (const option of [null, {}, false, {reorder:false}, {reorder:1}, {reorder:'true'}, {reorder:true,steps:9}]) {
    assert.ok(glideArgumentError('drag', [11, 13, option]));
    assert.throws(() => normalizeMacAction('drag', [11, 13, option]));
  }
});
for (const mode of ['plain', 'reorder'])
test('Glide forwards the two endpoints through the real policy for ' + mode, { skip: replWorkerSkip }, async t => {
  const runtime = await fixture(t, {
    app:'Safari', title:'sleight benchmark — Book a trip · Skyway', bundleId:'com.apple.Safari', tree:'travelShown',
    realPolicy:true,
    async act() { return {delivery:'sent-unverified'}; },
  });
  const opts = mode === 'reorder' ? ',{reorder:true}' : '';
  const out = text(await runtime.js('await app.drag(11,13' + opts + '); await app.getAXState();'));
  assert.deepEqual(runtime.inputs(), [['drag', 11, 13, ...opts ? [reorder] : []]], out);
  assert.doesNotMatch(out, /INVALID_PARAMS|DRIVER_PROTOCOL|SLEIGHT_API_MISUSE/);
});
const node = (key, AXRole, children = [], rect = frame) => ({ key, AXRole, pid: 42, children, frame: rect });

// A static list and a draggable list can have identical accessible content.
function inventory(shape, exclusion, covered) {
  const gecko = shape === 'gecko';
  const rows = point.map(([x, y], i) => {
    const rect = { x: x - 100, y: y - 20, width: 200, height: 40 };
    const text = { ...node('text' + i, exclusion === 'control' ? 'AXSlider' : 'AXStaticText', [], rect),
      AXTitle: 'Item ' + i, AXIdentifier: 'text' + i };
    const inner = gecko ? node('inner' + i, 'AXGroup', [text], rect) : text;
    return { ...node('row' + i, 'AXGroup', [inner], rect), AXIdentifier: 'row' + i,
      ...exclusion === 'items' || exclusion === 'one-item' && !i ? { AXSubrole: 'AXListItem' } : {} };
  });
  const group = !gecko || ['paragraphs', 'unnamed', 'items', 'one-item'].includes(exclusion);
  const list = (key, items) => ({ ...node(key, group ? 'AXGroup' : 'AXList', items),
    AXDescription: exclusion === 'unnamed' ? '' : 'Topics' });
  const groups = exclusion === 'different' ? rows.map((r,i) => list('list' + i, [r])) : [list('list', rows)];
  const areas = exclusion === 'separate' ? rows.map((row,i) => node('area'+i, 'AXWebArea', [row], row.frame)) :
    [node('area', exclusion === 'native' ? 'AXGroup' : 'AXWebArea', groups)];
  const root = { ...node('root', 'AXWindow', areas),
    AXTitle: 'Fixture', AXFullScreen: false, AXMinimized: false };
  if (exclusion === 'toolbar0' || exclusion === 'toolbar1') {
    root.children.push(node('toolbar', 'AXToolbar', [], rows[Number(exclusion.at(-1))].frame));
  }
  if (exclusion === 'overlay') areas[0].children.push(node('overlay', 'AXGroup', [], rows[1].frame));
  const sibling = { ...node('sibling', 'AXWindow', [], {...frame,x:100}), AXTitle:'Other', AXWindowNumber:8 };
  return { apps: [{ id: 'test.pointer', name: 'Fixture', pid: 42, processStart: '1.2' }],
    ...covered ? { axWindows:[{...root,AXWindowNumber:7},sibling], axFocusedWindow:1, axMainWindow:1 } : {},
    windows: [{ windowId: '7', processStart: '1.2', bounds: frame, pid: 42, bundleId: 'test.pointer', app: 'Fixture',
      title: 'Fixture', onScreen: true, layer: 0, hidden: false }], trees: { 7: root } };
}

function observe(src) {
  const inject = (a,b) => { src = replaceOnce(src, a, b); };
  const nonce = 'let directReveal = input["directReveal"] as? Bool == true';
  inject(nonce, nonce + '\n' + readFileSync(new URL('./fixtures/listdrag20.swift', import.meta.url), 'utf8'));
  const url = 'let bundle = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleURL,';
  if (src.includes(url)) inject(url, 'let bundle = rowBundle,');
  inject('let path = directReveal ? core.maps["7"]?.root.path ?? "7" : "7"', 'let path = core.maps["7"]?.root.path ?? "7"');
  // AX hits see the sibling until the gate actually raises the requested window.
  inject('func hit(_ point: CGPoint) -> DriverNode? {', `var rowHits = [0, 0]
func hit(_ point: CGPoint) -> DriverNode? {
    let end = point.y > 200 ? 1 : 0
    rowHits[end] += 1
    if core.inventory.fixture?["axFocusedWindow"] as? Int == 1,
       let windows = core.inventory.fixture?["axWindows"] as? [DriverObject] {
        return DriverNode(fake: windows[1], path: "7/candidate/1")
    }`);
  // The first hit after scrolling can stop at a group directly under the window.
  inject('    return walk(tree, path: path, parent: nil)', `    if let groups = input["windowGroups"] as? [Int], rowHits[end] <= groups[end] {
        return DriverNode(fake: ["key": "content", "pid": 42, "AXRole": "AXGroup", "AXParent": tree], path: path + "/0")
    }
    return walk(tree, path: path, parent: nil)`);
  inject('var current = node\n        if let parent { current["AXParent"] = parent }',
    'var current = node\n        if parent == nil && input["otherWindow"] as? Bool == true && point.y > 200 { current["key"] = "other" }\n        if let parent { current["AXParent"] = parent }');
  inject('event.setSource(source)', 'event.setSource(source); rowSources.append(source)');
  const event = 'DriverGateFixtureCounter.shared.recordEvent(event, pid: pid)';
  const stamp = 'DriverOwnPosts.shared.stamp(event, target: pid)';
  assert.ok(src.includes(stamp + '\n        event.postToPid(pid)'));
  inject(event, stamp + '\n        rowPosted(event, pid)\n        ' + event);
  const seal = 'ticket.terminalLock.withLock { ticket.sealed = true }';
  inject(seal, seal + '\n        if rowRace?.writer == "seal" { rowRace?.written.signal() }');
  const live = 'if ticket.runtime.core.inventory.fixture != nil { return true }';
  inject(live, 'if ticket.runtime.core.inventory.fixture != nil { return rowMode != "dead" || rowPoints.count < 28 }');
  const check = 'do { try check() } catch { checkFailure = error }';
  inject(check, 'rowBeforeCheck(); ' + check);
  const step = 'if pending == nil { context.clearRelease?(); context.endUnit?() }';
  inject(step, step + '\n                try rowBetweenSteps(index)');
  inject('pointerFocus: focus,\n    semantic:', 'pointerFocus: focus, geometry: { _ in DriverPointerGeometry(bounds: CGRect(x: 0, y: 0, width: 800, height: 600), pixelWidth: 800, pixelHeight: 600) },\n    semantic:');
  inject('    raw["params"] = params', `    if index == 1, let args = params["args"] as? [Any] {
        params["args"] = args.map { arg -> Any in
            guard let key = arg as? String else { return arg }
            return core.maps["7"]!.elements.values.first { $0.node.fake?["key"] as? String == key }!.number
        }
    }
    raw["params"] = params`);
  inject('    request.parentAdmission = {}', `    request.parentAdmission = {}
    if index == 1 {
        rowRequest = request
        DriverGateFixtureCounter.shared.setAXEffect { node, action, _ in
            if action == kAXRaiseAction && node.path == "7/candidate/0" {
                core.inventory.fixture?["axFocusedWindow"] = 0
                core.inventory.fixture?["axMainWindow"] = 0
            }
        }
        let ticket = runtime.userStop.enqueue(2)
        runtime.userStop.begin(2)
        request.stopCheck = { try ticket.check() }
    }`);
  inject('reply = runtime.replyEnvelope(request, result: result)', 'reply = index == 0 ? runtime.replyEnvelope(request, result: result) : try rowReply(request, result: result)');
  inject('reply = runtime.replyEnvelope(request, error: fault)', 'reply = index == 0 ? runtime.replyEnvelope(request, error: fault) : try rowReply(request, fault: fault)');
  inject('    outputs.append(reply)', `    reply["points"] = rowPoints
    reply["hits"] = rowHits
    reply["selectedWindow"] = request.windowSelectionWasAttempted
    reply["sources"] = Set(rowSources.map { ObjectIdentifier($0) }).count
    reply["locked"] = rowStopLocked
    reply["nonces"] = rowNonces.count
    if let rowRace { reply["raced"] = rowRace.writer }
    if let rowLatency { reply["latencyMs"] = rowLatency }
    if let rowAtOrigin { reply["underStart"] = rowAtOrigin }
    if let rowRelease { reply["released"] = rowRelease }
    outputs.append(reply)`);
  return src;
}

test('only a posted release at the origin tells the caller to check the list', () => {
  for (const code of ['USER_STOPPED', 'PERSON_TOOK_OVER', 'ACTION_UNCONFIRMED', 'DEADLINE_EXCEEDED']) {
    for (const rowReturned of [true, false, undefined, 'true']) {
      const text = formatMacDriverError({ code, rowReturned }, { method: 'drag', action: true });
      assert.equal(text.includes(notice), rowReturned === true);
    }
  }
});

test('one private source per web-row drag and one up for either winner', {
  skip: process.platform !== 'darwin', timeout: 1800000
}, async t => {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-listdrag-')));
  for (const path of ['gecko/Contents/MacOS/XUL', 'chromium/Contents/Frameworks/X.framework/Resources/icudtl.dat',
    'broken/Contents/Frameworks']) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), '');
  }
  mkdirSync(join(root, 'webkit/Contents/MacOS'), { recursive: true });
  mkdirSync(join(root, 'gecko/Contents/Frameworks'), { recursive: true });
  const old = compilePointerGateFixture({ revision: base, observe });
  const now = compilePointerGateFixture({ observe });
  const run = (binary, shape, cut, args, exclusion, engine = shape, opted = binary === now, windowGroups) => {
    const covered = exclusion === 'behind' || cut === 'raised' || cut === 'unsupported' && exclusion === 'native';
    const [read, answer] = binary({ fixture: inventory(shape, exclusion, covered), method: 'drag', args: opted ? [...args, reorder] : args,
      bundle: join(root, engine), cut, otherWindow: exclusion === 'window', windowGroups,
      ...cut === 'elsewhere' || cut === 'unsupported' ? { behind: true } : {}, ...cut === 'elsewhere' ? {typing:cut} : {} });
    const reason = JSON.stringify({ read: read.result?.text, answer }).slice(-2500);
    assert.equal(read.ok, true, reason);
    if (cut === 'raised') {
      assert.equal(answer.selectedWindow, true, reason);
      assert.deepEqual(answer.events.slice(0, 2), ['7/candidate/0:AXMain','7/candidate/0:AXRaise'], reason);
    }
    if (cut === 'unsupported' || cut === 'raised' && exclusion === 'toolbar0') {
      assert.equal(answer.error?.code, 'ACTION_UNSUPPORTED', reason);
      assert.equal(answer.error?.pointerRefusal, 'reorder', reason);
      assert.equal(answer.error?.delivery, cut === 'raised' ? 'sent-unverified' : 'not-sent', reason);
      assert.equal(answer.selectedWindow, cut === 'raised', reason);
      assert.equal(answer.events.length, cut === 'raised' ? 2 : 0, reason);
      assert.equal(answer.sources, 0, reason);
      assert.match(formatMacDriverError(answer, { method:'drag', action:true }), /Reorder needs.*No drag was sent/);
      return answer;
    }
    assert.equal(answer.events.filter(e => e === '42:2').length, cut === 'dead' ? 0 : 1, reason);
    assert.equal(answer.releaseConfirmed, cut !== 'dead', reason);
    assert.equal(answer.nonces, answer.points.length, reason);
    assert.deepEqual(answer.points[1], point[0], reason);
    return answer;
  };
  const rows = ['row0', 'row1'], texts = ['text0', 'text1'];
  for (const shape of ['webkit', 'gecko']) {
    for (const [kind, args] of Object.entries({texts, point})) {
      await t.test(shape + ' rechecks a window group once per ' + kind + ' endpoint before pressing', () => {
        for (const groups of [[1,0], [0,1]]) {
          const got = run(now, shape, 'normal', args, undefined, shape, true, groups);
          assert.equal(got.ok, true);
          assert.deepEqual(got.hits, groups.map(n => n + 1));
          assert.equal(got.sources, 1);
          assert.deepEqual(got.points.at(-1), point[1]);
        }
      });
      await t.test(shape + ' still refuses a persistent window group over ' + kind, () => {
        const got = run(now, shape, 'unsupported', args, undefined, shape, true, [2,0]);
        assert.deepEqual(got.hits, [2,1]);
      });
    }
    await t.test(shape + ' also checks the overlay on the second hit', () => {
      const got = run(now, shape, 'unsupported', texts, 'overlay', shape, true, [0,1]);
      assert.deepEqual(got.hits, [1,2]);
    });
    for (const [kind,args] of Object.entries({texts,point})) await t.test(shape + ' raises before testing covered ' + kind, () => {
      const got = run(now, shape, 'raised', args);
      assert.equal(got.ok, true, JSON.stringify(got));
      assert.equal(got.sources, 1);
      assert.deepEqual(got.points.at(-1), point[1]);
    });
    await t.test(shape + ' explains a covered center after raising without dragging',
      () => { run(now, shape, 'raised', texts, 'toolbar0'); });
    const endpoints = { rows, texts, points: point, mixed: [point[0], rows[1]], reverse: [texts[0], point[1]],
      ...shape === 'gecko' ? { inner: ['inner0', 'inner1'], nested:['text0','inner1'] } : {} };
    for (const [mode, args] of Object.entries(endpoints)) {
      await t.test(shape + ' reorder ' + mode, () => {
        const was = run(old, shape, 'normal', args), got = run(now, shape, 'normal', args);
        assert.equal(was.sources, 28);
        assert.equal(got.ok, true, JSON.stringify(got));
        assert.equal(got.sources, 1);
        assert.equal(got.locked, true);
        assert.deepEqual(got.events, was.events);
        assert.deepEqual(got.points, was.points);
        assert.deepEqual(got.points.at(-1), point[1]);
        const stopped = run(now, shape, 'stop', args);
        assert.equal(stopped.sources, 1);
        assert.deepEqual(stopped.points.at(-1), point[0]);
        assert.equal(stopped.error.rowReturned, true);
      });
    }
    await t.test(shape + ' refuses a hit in another window of the same process',
      () => { run(now, shape, 'unsupported', point, 'window'); });
    for (const cover of ['toolbar0','toolbar1','overlay','window'])
      await t.test(shape + ' checks both numbered centers under ' + cover, () => { run(now, shape, 'unsupported', rows, cover); });
    for (const excluded of ['chromium', 'missing', 'broken', 'native', 'separate', 'behind']) {
      const engine = excluded === 'behind' ? 'chromium' : ['chromium', 'missing', 'broken'].includes(excluded) ? excluded : shape;
      for (const [name, args] of Object.entries({ rows, point })) await t.test(shape + ' refuses ' + excluded + ' ' + name,
        () => { run(now, shape, 'unsupported', args, excluded, engine); });
    }
    for (const cut of ['stop', 'escape', 'watchdog', 'timeout', 'error', 'person', 'bad-source', 'stop-first', 'tap',
      'cancel', 'scroll', 'cover', 'drop-first', 'elsewhere']) {
      await t.test(shape + ' ' + cut, () => {
        const was = run(old, shape, cut, rows), got = run(now, shape, cut, rows);
        const finished = ['elsewhere', 'drop-first'].includes(cut);
        assert.deepEqual(was.points.at(-1), was.points.at(-2));
        assert.notDeepEqual(was.points.at(-1), point[0]);
        assert.equal(got.sources, 1);
        assert.deepEqual(got.points.slice(0, -1), was.points.slice(0, -1));
        assert.deepEqual(got.points.at(-1), point[finished ? 1 : 0]);
        assert.equal(got.error?.rowReturned === true || got.result?.note?.includes(notice) === true, !finished, JSON.stringify(got));
        if (cut === 'drop-first') assert.equal(got.locked, true);
        if (cut === 'scroll' || cut === 'cover') {
          assert.equal(got.underStart, cut === 'scroll' ? 'row1' : 'window8');
          assert.equal(got.error.code, 'USER_STOPPED');
        }
        if (['stop', 'escape', 'person', 'watchdog', 'scroll', 'cover'].includes(cut)) {
          assert.ok(was.latencyMs >= 0 && got.latencyMs >= 0);
          t.diagnostic(shape + ' ' + cut + ' to up (ms) base ' + was.latencyMs + ', head ' + got.latencyMs);
        }
        if (['stop', 'stop-first', 'drop-first', 'escape'].includes(cut)) assert.equal(got.error.code, 'USER_STOPPED');
        if (['stop', 'escape', 'watchdog'].includes(cut)) assert.equal(got.released, true);
        if (cut === 'elsewhere') assert.equal(got.ok, true);
      });
    }
    for (const writer of ['stop', 'escape', 'touch', 'cancel', 'seal', 'deadline']) {
      for (const when of ['before', 'during']) await t.test(shape + ' ' + writer + ' ' + when + ' post', () => {
        const got = run(now, shape, when + '-' + writer, rows);
        assert.equal(got.raced, writer);
        assert.equal(got.sources, 1);
        assert.deepEqual(got.points.at(-2), point[1]);
        assert.deepEqual(got.points.at(-1), point[when === 'before' ? 0 : 1]);
        assert.equal(got.error?.rowReturned === true, when === 'before', JSON.stringify(got));
        if (when === 'during') assert.equal(got.locked, true);
      });
    }
    await t.test(shape + ' target process lost immediately before release', () => {
      const got = run(now, shape, 'dead', rows);
      assert.equal(got.ok, false);
      assert.equal(got.error.rowReturned, undefined);
      assert.equal(got.points.length, 28);
    });
    const ordinary = { ...endpoints, paragraphs: texts, unnamed: rows, 'one-item': rows, control: rows,
      native: rows, different: rows, chromium: rows, missing: rows, separate: rows, items:rows };
    for (const [exclusion, args] of Object.entries(ordinary)) {
      for (const cut of ['normal', 'stop']) await t.test(shape + ' untouched ' + exclusion + ' ' + cut, () => {
        const engine = ['chromium', 'missing'].includes(exclusion) ? exclusion : shape;
        const invoke = binary => run(binary, shape, cut, args, exclusion, engine, false);
        const was = invoke(old), got = invoke(now);
        if (cut === 'normal') assert.equal(got.ok, true, JSON.stringify(got));
        else assert.equal(got.error.code, 'USER_STOPPED');
        assert.equal(got.sources, was.sources);
        assert.ok(got.sources > 1);
        assert.deepEqual(got.points, was.points);
        assert.deepEqual(got.events, was.events);
        assert.equal(got.error?.rowReturned, undefined);
      });
    }
  }
});
