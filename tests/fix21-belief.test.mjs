import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('a scroll while recording activation leaves no outstanding Hold', {
  skip: process.platform !== 'darwin', timeout: 600000,
}, async t => {
  const rows = replay(t, 'fix21-belief', {}, source => {
    const replace = (anchor, value) => {
      assert.equal(source.split(anchor).length, 2, anchor);
      source = source.replace(anchor, value);
    };
    // As in window1-aim, keep the real gate for the fixture's keyboard events.
    replace('let edge = DriverKeyboardGateEdge(active: makeEvent == nil)', 'let edge = DriverKeyboardGateEdge(active: true)');
    replace('if let makeEvent = makeEvent { self.makeEvent = makeEvent }', `if let makeEvent = makeEvent {
            self.makeEvent = { spec in
                let stroke = edge.plan(spec), send = try makeEvent(spec)
                return { pid in try send(pid); try edge.release(stroke, keyCode: spec.keyCode) }
            }
        }`);
    const record = 'driverBeliefRecovery(state, pid: value, start: start, windowID: windowId,';
    replace(record, 'onRecovery(state); ' + record);
    const registration = 'registry.runLegacyDispatch("belief", release: clearBelief) {}';
    replace(registration, registration + '; try onMonitor("unlock")');
    const gate = 'let hold = try DriverGate.post(.activation(witnessStarted: nil), gateTicket())';
    replace(gate, 'try onMonitor("gate"); ' + gate);
    const body = 'cleanupCost(largestActiveIdentityMs + 20)';
    replace(body, body + '; try onMonitor("body")');
    const foreground = 'let sample = core.gateSelectionForeground()';
    replace(foreground, 'if lostForeground { return nil }; ' + foreground);
    // The fixture recorder normally logs both directions as AppKit event 13.
    const log = String.raw`entries.append("\(pid):\(event.type.rawValue)")`;
    replace(log, `if let ns = NSEvent(cgEvent: event), ns.type == .appKitDefined {
                entries.append(ns.subtype == .applicationActivated ? "activate" : "deactivate")
            } else { ${log} }`);
    return source;
  });
  const pair = ['activate', 'deactivate'];
  const chord = ['activate', '42:12', '42:10', '42:11', '42:12', 'deactivate'];
  const cases = [
    ['first activation', 1, chord, 2],
    ['activation after a pause', 2, [...pair, ...chord], 3],
    ['typing in another app during the final process check', 0, chord, 1],
    ['monitor yields at registration unlock', 1, chord, 2],
    ['monitor yields at the gate with zero elapsed time', 1, [...pair, ...chord], 2],
  ];
  for (const [index, [name, pauses, events, records]] of cases.entries()) await t.test(name, () => {
    const row = rows[index], detail = JSON.stringify(row);
    assert.equal(row.pauses, pauses, detail);
    assert.deepEqual(row.events, events, detail);
    assert.deepEqual(row.recovery, Array(records).fill(['begin', 'cleared']).flat(), detail);
    assert.equal(row.cleanBeforeReply, true); assert.equal(row.cleanAfterReply, true);
    assert.equal(row.error, null); assert.equal(row.restart, false);
  });
  await t.test('failed deferred deactivation keeps the recovery entry', () => {
    const row = rows[5], detail = JSON.stringify(row);
    assert.deepEqual(row.events, ['activate'], detail);
    assert.equal(row.error?.cleanup, 'unconfirmed', detail);
    assert.deepEqual(row.recovery, ['begin'], detail);
  });
  await t.test('a scroll just before the menu body retries the opening and presses the leaf once', () => {
    const row = rows[6], detail = JSON.stringify(row);
    assert.deepEqual(row.events, [...pair, 'activate', '7/menu/0:AXPress', '7/menu/0/0:AXCancel', '7/menu/0/0/0:AXPress', 'deactivate'], detail);
    assert.equal(row.pauses, 1, detail);
    assert.equal(row.error, null, detail);
    assert.equal(row.cleanBeforeReply && row.cleanAfterReply, true, detail);
    assert.equal(row.restart, false, detail);
  });
});
