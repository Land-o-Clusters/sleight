import test from 'node:test';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import assert from 'node:assert/strict';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { replay } from './helpers/native-gate-replay.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Keys go to a process, and the app gives them to the window it has in front. On 2026-12-25 text sent through one document's
// handle replaced another document's in TextEdit, Chrome and Safari, 0 of 2 right in each.
test('keys go to the window the handle stands for', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const rows = replay(t, 'window1-aim', {}, source => {
    const replace = (anchor, value) => { assert.equal(source.split(anchor).length, 2, anchor); source = source.replace(anchor, value); };
    replace('final class DriverInventory {\n    let fixture: DriverObject?', 'final class DriverInventory {\n    var fixture: DriverObject?');
    replace('private var polls = 0', 'var polls = 0');
    replace('core.inputSent(inputRequest, result)', 'core.inputSent(inputRequest, result); afterSent?()');
    // Script only the existing AXWindows read before typing. The request, gate and key events run as usual.
    replace('if let fixture = inventory.fixture {\n            let all = (fixture["axWindows"]',
      'if let fixture = inventory.fixture, windowRead == nil || attribute != kAXWindowsAttribute {\n            let all = (fixture["axWindows"]');
    replace('DriverNode(AXUIElementCreateApplication(pid_t(pid))).attributes([attribute],', 'windowRead!(request).attributes([attribute],');
    // The real strokes with an injected sink, as in sitfix-input.
    replace('let edge = DriverKeyboardGateEdge(active: makeEvent == nil)', 'let edge = DriverKeyboardGateEdge(active: true)');
    replace('if let makeEvent = makeEvent { self.makeEvent = makeEvent }', `if let makeEvent = makeEvent {
            self.makeEvent = { spec in
                let stroke = edge.plan(spec), send = try makeEvent(spec)
                return { pid in try send(pid); try edge.release(stroke, keyCode: spec.keyCode) }
            }
        }`);
    replace('if let gateDown { try sendGateDown(gateDown) }', 'atGate(request, index)\n                                if let gateDown { try sendGateDown(gateDown) }');
    return source;
  });
  const text = ['10', '11', '10', '11', '10', '11'], MAIN = 'AXMain', RAISE = 'AXRaise';
  const is = (name, events) => t.test(name, () => { const row = rows[name]; assert.equal(row.code, 'done', JSON.stringify(row)); assert.deepEqual(row.events, events); });
  await is('behind', [MAIN, ...text]);
  await is('chord', [MAIN, '12', '10', '11', '12']);
  await is('ahead', text);
  // A palette or panel has the keys, and the bound window is still the app's main one.
  await is('panel', text);
  await is('raise', [MAIN, RAISE, ...text]);
  // Aiming that doesn't take is no refusal: the keys go out as they did before.
  await is('stuck', [MAIN, RAISE, ...text]);
  await is('refused', [MAIN, RAISE, ...text]);
  await t.test('after the person went to the other window, the rest of the text still goes to the bound one', () => {
    const { code, events } = rows.person, again = events.indexOf(MAIN, 1);
    assert.equal(code, 'done', JSON.stringify(rows.person)); assert.equal(events[0], MAIN);
    assert.ok(again > 0 && again < events.lastIndexOf('10'), events.join(' '));
    assert.equal(events.filter(event => event === '10').length, 3); assert.equal(events.filter(event => event === MAIN).length, 2);
  });
  await t.test('a text that went into the new window goes on there after the person clicked', () => {
    const { code, events } = rows.personInNew, back = events.indexOf('other:' + MAIN);
    assert.equal(code, 'done', JSON.stringify(rows.personInNew)); assert.ok(!events.includes(MAIN), events.join(' '));
    assert.ok(back > 0 && back < events.lastIndexOf('10'), events.join(' ')); assert.equal(events.filter(event => event === '10').length, 3);
  });
  await t.test('text waits for a busy app after a shortcut, including an address', () => {
    assert.deepEqual(rows.ready, [[], ['answered', 'downs 3']]);
    assert.deepEqual(rows.unsupported, [[], ['miss', 'downs 3']]);
    assert.deepEqual(rows['no chord'], [['miss', 'downs 3']]);
    for (const name of ['late', 'new document'])
      assert.deepEqual(rows[name], [[], ['miss', 'miss', 'answered', 'downs 3']], name);
  });
  await t.test('Stop interrupts the window read before the first character', () => {
    assert.deepEqual(rows.stop, [[], ['miss', 'miss', 'stopped', 'downs 0']]);
  });
  await t.test('a silent app gets about one second and no text', () => {
    assert.deepEqual(rows.deadline, [[], ['miss', 'miss', 'fault AX_UNAVAILABLE', 'downs 0']]);
    assert.ok(rows.elapsed >= 0.85 && rows.elapsed < 1.3, String(rows.elapsed));
    assert.equal(rows.timeout.delivery, 'not-sent');
    assert.equal(rows.timeout.charactersDelivered, 0);
    assert.equal(rows.timeout.step, 'text-after-input');
  });
  await t.test('a shorter request still leaves time to publish the failure', () => {
    assert.deepEqual(rows.short, [[], ['miss', 'miss', 'fault AX_UNAVAILABLE', 'downs 0']]);
    assert.ok(rows.left > 0.05, String(rows.left));
  });
  await t.test('a failed AXWindows slot in an answered batch also waits', () => {
    assert.deepEqual(rows.slot, [[], ['miss', 'miss', 'answered', 'downs 3']]);
  });
  await t.test('the ordinary person check handles a touch during the wait before any text', () => {
    for (const name of ['keyboard', 'pointer'])
      assert.deepEqual(rows[name], [[], ['miss', 'miss', 'answered', 'resumed', 'downs 3']], name);
    assert.deepEqual(rows.uncertain, [[], ['miss', 'miss', 'answered', 'fault PERSON_TOOK_OVER', 'downs 0']]);
  });
  await t.test('a held click returns a normal pause through the final request check', () => {
    assert.deepEqual(rows.held, [[], ['miss', 'miss', 'answered', 'still paused', 'downs 0']]);
  });
  // Command-N, then text: the new window is meant. Aiming at the old one would replace what is selected there. "followed" is
  // what the reply tells Claude about it.
  const F = ['judged opened as 42', 'followed'], KEY = ['followed'], AIM = ['aim'];
  for (const [name, expected] of Object.entries({ 'same call or next': [[], F], 'more text': [[], F, F, KEY], 'a read between': [[], F], 'late, after a read': [[], F],
    'closed again': [[], AIM], person: [[], AIM], 'person during': [[], AIM], 'open()': [[], KEY, F, F],
    // Listing a menu sends nothing, so the new window is still the last thing an input opened.
    'a menu title looked into': [[], [], F],
    // A key in the new window is judged on a read of that window first. A Command shortcut with one plain character isn't.
    'a press': [[], F, F, F, F, F, F, F, KEY],
    // The app went to a third window while the parent was judging: no key goes out.
    'another window meanwhile': [[], ['judged opened as 42', 'fault TARGET_CHANGED step=keyboard-window']],
    // A window that is still opening gets the text once it holds still. Only one that never does is refused, and Stop stays Stop.
    'the new window grows': [[], F], 'the new window is listed late': [[], F],
    'the closing read failed': [[], F],
    'the new window never holds still': [[], ['fault TARGET_CHANGED step=keyboard-window']], 'Stop during the look': [[], ['stopped']],
    'a refused press': [[], ['judged opened as 42', 'refused'], F], open_file: [[], AIM], select_window: [[], AIM], acquired: [[], AIM],
    'another app looked up, opened and selected': [[], F], 'no input before': [AIM] }))
    await t.test('after Command-N: ' + name, () => assert.deepEqual(rows['calls: ' + name], expected));
  await t.test('letting go of a modifier moves no window', () => assert.ok(!rows.release.events.some(event => event.includes('AX')), JSON.stringify(rows.release)));
  await is('row', [MAIN, 'open', 'x']);
  // The app is in front, and someone looks at the other window: it comes back after the keys, but not under their hands.
  await is('front', [MAIN, ...text, 'other:' + MAIN]);
  await is('frontTouched', [MAIN, ...text]);
  await t.test('nothing aims again once the keys are out', () => { for (const name of ['behind', 'front', 'frontTouched']) assert.equal(rows[name].forgets, true, name); });
});

// The same three shapes through the real worker, runtime, mac-safety and driver client. 39dbb2ecf refused the second key here.
// Nothing that makes the helper forget may come between the two.
test('Command-N and the text after it both reach the helper, in one cell, two cells and a plan', { skip: replWorkerSkip }, async t => {
  for (const cells of [['await a.pressKey("super+n"); await a.typeText("draft");'], ['await a.pressKey("super+n");', 'await a.typeText("draft");'],
    ['await a.run([{ pressKey: "super+n" }, { typeText: "draft" }]);']]) await t.test(cells.join(' | '), async t => {
    const f = await parityRuntime(t, { nativeRequest: (method, params, window) => ['pressKey', 'typeText'].includes(method)
      ? { window, delivery: 'sent-unverified', retry: 'read-first', settled: true, ...method === 'typeText' ? { charactersDelivered: 5, keysFollowed: true }
        : { newWindows: [{ windowId: '102', title: 'New', attributed: true, shownAgain: false, afterMs: 80 }] } } : undefined });
    const opened = await f.call('js', { code: 'var a = await cua.getApp("TextEdit");' }); assert.notEqual(opened.result.isError, true, plain(opened.result));
    f.calls.length = 0; let said = '';
    for (const code of cells) { const { result } = await f.call('js', { code }); said += plain(result); assert.notEqual(result.isError, true, plain(result)); }
    const sent = f.calls.map(({ method, params }) => method === 'localTool' ? params.args[0] : method), keys = sent.indexOf('pressKey'), text = sent.indexOf('typeText');
    assert.ok(keys >= 0 && text > keys, sent.join(' '));
    assert.deepEqual(sent.slice(keys, text).filter(name => ['resolveApp', 'getApp', 'select-window.js', 'open-file-window.js'].includes(name)), [], sent.join(' '));
    assert.match(said, /The keys went to the window that the last input opened/); assert.doesNotMatch(said, /typing reached nothing|typing lost/);
  });
});

test('only an unposted typing timeout after input tells the caller to retry just the text', { skip: replWorkerSkip }, async t => {
  const error = { code: 'AX_UNAVAILABLE', step: 'text-after-input', message: 'AX_UNAVAILABLE', next: DRIVER_CODES.AX_UNAVAILABLE.next,
    unhealthy: false, delivery: 'not-sent', retry: 'safe', charactersDelivered: 0 };
  const f = await parityRuntime(t, {
    nativeRequest: (method, params, window) => method === 'pressKey' ? { window, delivery: 'sent-unverified', retry: 'read-first', settled: true } : undefined,
    nativeError: method => method === 'typeText' ? error : undefined
  });
  const opened = await f.call('js', { code: 'var a = await cua.getApp("TextEdit");' });
  assert.notEqual(opened.result.isError, true, plain(opened.result));
  const { result } = await f.call('js', { code: 'await a.pressKey("super+n"); await a.typeText("draft");' });
  assert.match(plain(result), /AX_UNAVAILABLE[\s\S]*0 of 5 characters/);
  assert.match(plain(result), /Read the window.*type the text.*without repeating the shortcut/);
  for (const change of [{ step: undefined }, { delivery: 'unknown' }, { charactersDelivered: 1 }, { unhealthy: true }])
    assert.doesNotMatch(formatMacDriverError({ ...error, ...change }, { method: 'typeText', action: true }), /without repeating/);
});
