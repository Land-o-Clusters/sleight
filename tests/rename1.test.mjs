import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replay } from './helpers/native-gate-replay.mjs';

// With another app in front, fill(row, "blue.txt") named the file blue.txt.txt, and setValue did the same (4 of 4 live, 2026-12-25).
const proof = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverRowEditor.swift', import.meta.url), 'utf8').includes('struct DriverRowProof');
test('a Finder row gets exactly the name asked for, or keeps its own', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const rows = replay(t, 'rename1', {}, source => {
    // On code without the proof nobody asks for the rows. The field only lets the fixture compile there.
    if (!proof) source = source.replace('    let attributes: ([String], DriverRequest, _ editing: Bool) throws -> DriverRowFocusSample\n', all => all + '    var rows: (DriverNode, DriverRequest) throws -> [DriverNode] = { _, _ in [] }\n');
    const replace = (anchor, value) => { assert.equal(source.split(anchor).length, 2, anchor); source = source.replace(anchor, value); };
    replace('    let fake: DriverObject?\n', '    var fake: DriverObject?\n');
    // The real strokes with an injected sink, as in sitfix-input.
    replace('let edge = DriverKeyboardGateEdge(active: makeEvent == nil)', 'let edge = DriverKeyboardGateEdge(active: true)');
    replace('if let makeEvent = makeEvent { self.makeEvent = makeEvent }', `if let makeEvent = makeEvent {
            self.makeEvent = { spec in
                let stroke = edge.plan(spec), send = try makeEvent(spec)
                return { pid in try send(pid); try edge.release(stroke, keyCode: spec.keyCode) }
            }
        }`);
    return source;
  });
  const REFUSED = 'KEY_FOCUS_UNAVAILABLE step=row-selection-unconfirmed', RETURN = 36, ESCAPE = 53;
  for (const [name, expected] of Object.entries({
    ending: { code: 'done', name: 'blue.txt', typed: 8, writes: 1, keys: [RETURN] },
    'other letters': { code: 'done', name: 'Ä b.txt', typed: 7, writes: 1, keys: [RETURN] },
    // The whole name is selected already, so there is nothing to select.
    'no ending': { code: 'done', name: 'NOTES', typed: 5, writes: 0, keys: [RETURN] },
    late: { code: 'done', name: 'blue.txt', typed: 8, writes: 3, keys: [RETURN] },
    // The write reports an error and has worked all the same. The look at the selection decides.
    'answered too late': { code: 'done', name: 'blue.txt', typed: 8, writes: 1, keys: [RETURN] },
    // Not proven: no letter goes in, and Escape ends the edit.
    uncounted: { code: REFUSED, name: 'berry.txt', typed: 0, writes: 0, keys: [RETURN, ESCAPE] },
  })) await t.test(name, () => assert.deepEqual(rows[name], expected));
  for (const name of ['never', 'refused']) await t.test(name, () => {
    const { writes, ...rest } = rows[name]; assert.ok(writes > 1, String(writes));
    assert.deepEqual(rest, { code: REFUSED, name: 'berry.txt', typed: 0, keys: [RETURN, ESCAPE] });
  });
  // Ten renames in one call gave a4.txt the name meant for a3.txt: the list sorted itself between the read and the click.
  const RIGHT = { code: 'done', renamed: 'a3.txt', typed: 7, keys: [RETURN] }, MOVED = 'TARGET_CHANGED step=keyboard-responder';
  for (const how of ['by place: ', 'by file: ']) for (const [name, expected] of Object.entries({
    'moves ': RIGHT, 'moves before': RIGHT, 'moves after Return': RIGHT, 'moves after the editor': RIGHT, 'the click hit the neighbour': RIGHT, 'the selection reports an error': RIGHT,
    // "unknown": something was written or typed. "not-sent": nothing at all.
    'no selection through Accessibility': { code: MOVED, renamed: 'nothing', typed: 0, keys: [], delivery: 'unknown' },
    'another name opens': { code: MOVED, renamed: 'nothing', typed: 0, keys: [RETURN, ESCAPE], delivery: 'unknown' },
    // An editor outside the selected row isn't proven to be that row's.
    'the row leaves the editor behind': { code: MOVED, renamed: 'nothing', typed: 0, keys: [RETURN, ESCAPE], delivery: 'unknown' },
    // The read, or the list, doesn't say which file the row is, but its neighbours have one.
    'this row has no file': { code: MOVED, renamed: 'nothing', typed: 0, keys: [], delivery: 'not-sent' },
    'no file in the read': { code: MOVED, renamed: 'nothing', typed: 0, keys: [], delivery: 'not-sent' },
    // Another app's list, which never names files, stays as it was.
    'a list without files': RIGHT,
    "a row that doesn't say if it's selected": { code: MOVED, renamed: 'nothing', typed: 0, keys: [], delivery: 'unknown' }, 'a row that says it late': RIGHT,
    // The text may be in the name. No Escape goes to whatever has the keys now, and the reply doesn't read like nothing happened.
    'the keys go elsewhere after the text': { code: MOVED, renamed: 'a3.txt', typed: 7, keys: [RETURN], delivery: 'unknown' },
  })) await t.test(how + name, () => assert.deepEqual(rows[how + name], expected));
});
