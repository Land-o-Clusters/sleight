import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

import { readFile } from 'node:fs/promises';

// First (unduplicated) menu from transcript line 35, tool_use_result text.
const engineMenu = await readFile(new URL('./fixtures/gnt2-engine-format.txt', import.meta.url), 'utf8');
assert.match(engineMenu, /^\t\t70 Table…$/m);
assert.match(engineMenu, /^\t\t64 Make Plain Text$/m);
assert.match(engineMenu, /^\t{6}52 \(disabled\) Paragraph$/m);

test('GNT3 system setup keeps the menu allowance scoped and never repairs focus by activation', async () => {
  const source = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverSemantic.swift', import.meta.url), 'utf8');
  const gate = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverGate.swift', import.meta.url), 'utf8');
  const pins = ['core.inventory.checkProcess(Int32(pid), start: start)',
    'DriverMenuPress.enqueueGateDecision {'];
  const combined = source + gate;
  for (const pin of pins) {
    const check = text => assert.ok(text.includes(pin), 'system setup: ' + pin);
    check(combined);
    assert.throws(() => check(combined.replaceAll(pin, '/* mutant */')), { code: 'ERR_ASSERTION' });
  }
});

test('menu labels and keyboard equivalents cannot issue clipboard commands', { skip: process.platform !== 'darwin' }, t => {
  assert.deepEqual(replay(t, 'strip1-menu'), ['Copy', 'Cut', 'Paste', 'Equivalent']);
});
