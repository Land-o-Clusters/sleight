import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('only a later picker press with confirmed absence ends the click series early', () => {
  const source = name => readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/Driver' + name + '.swift', import.meta.url), 'utf8');
  const gate = source('Gate');
  const picker = gate.slice(gate.indexOf('if case let .menuView(menu, number) = target'), gate.indexOf('let (bridge, pairs) = try buildPointerPairs', gate.indexOf('if case let .menuView(menu, number) = target')));
  assert.match(picker, /count.ordinal > 1, case \.document\? = match \{ throw DriverPickerClosed/);
  assert.match(picker, /case let \.popup.* = match,[\s\S]+current == number[\s\S]+throw changed/);
  const pointer = source('Pointer');
  assert.match(pointer, /catch is DriverPickerClosed where attempted && pending == nil/);
  assert.ok(pointer.includes('"postedEvents": posted'));
  assert.ok(pointer.includes('recordCompletedClick?(posted == steps.count ? steps : Array(steps.prefix(posted)))'));
});
