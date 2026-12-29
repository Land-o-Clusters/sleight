import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

test('real production admission refuses every compound method and input primitive before helper access', async () => {
  const calls = [], cards = [];
  const safety = createMacSafety({ driver: { request: method => calls.push(method) }, approve: card => cards.push(card) });
  for (const method of [...DRIVER_ACTION_METHODS, 'compoundBegin', 'compoundPrepare', 'compoundAdmit', 'compoundExecute',
    'compoundAcknowledge', 'menu', 'choose', 'prepareSaveAs'])
    await assert.rejects(safety.request(method, {}), { code: 'METHOD_NOT_FOUND' });
  assert.equal(calls.length, 0); assert.equal(cards.length, 0);
  assert.ok(DRIVER_CORE_METHODS.every(m => !/compound|menu|choose|SaveAs/.test(m)));
});
test('native production registrar remains closed to unregistered methods', async () => {
  const source = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverMain.swift', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /registerCompound|compoundBegin|compoundExecute|registerPointer|registerKeyboard|registerSemantic/);
});
