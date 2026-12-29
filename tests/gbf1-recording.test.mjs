import test from 'node:test';
import assert from 'node:assert/strict';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';

test('guarded text diagnostics forward only the numeric attribution fields', () => {
  const sample = { event: 'guarded-text', version: 1, call: 8,
    personInput: 0, receiverChanged: 0, valueChanged: 1, selectionChanged: 1 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...sample, value: 'PRIVATE', selection: 'PRIVATE' })), sample);
  for (const patch of [{ call: 0 }, { personInput: true }, { receiverChanged: -1 }, { valueChanged: '1' }, { selectionChanged: 2 }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...sample, ...patch })), undefined);
  }
});

test('guarded text v2 keeps source and prefix, with no text or contradictory attribution', () => {
  const sample = { event: 'guarded-text', version: 2, call: 8,
    personInput: 0, receiverChanged: 0, valueChanged: 1, selectionChanged: 1,
    inputSource: 3, charactersDelivered: 4 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...sample, value: 'PRIVATE', title: 'PRIVATE', path: 'PRIVATE' })), sample);
  for (const patch of [{ inputSource: 'tap' }, { inputSource: 4 }, { inputSource: 1 },
    { personInput: 1 }, { charactersDelivered: -1 }, { charactersDelivered: 65537 }, { charactersDelivered: 1.5 }])
    assert.equal(refusalDiagnostic(JSON.stringify({ ...sample, ...patch })), undefined);
});

test('GBF1 records post and window timing without leaking content', () => {
  const sample = { event: 'browser-input-window', version: 1, call: 7, operation: 3,
    posted: 2, windowId: 31, afterMs: 300 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...sample, title: 'PRIVATE', value: 'PRIVATE' })), sample);
  for (const patch of [{ posted: 0 }, { windowId: '31' }, { afterMs: -1 }, { operation: 0 }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...sample, ...patch })), undefined);
  }
});

test('GBF1 records each click send phase as a bounded duration', () => {
  const sample = { event: 'browser-click-send', version: 1, call: 8, phase: 5, elapsedMs: 876.81 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...sample, label: 'PRIVATE' })), sample);
  for (const patch of [{ phase: 0 }, { phase: 'post' }, { elapsedMs: 700000 }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...sample, ...patch })), undefined);
  }
});
