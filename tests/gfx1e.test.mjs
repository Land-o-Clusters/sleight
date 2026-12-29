import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { createActionLedger } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GFX1E ledger retains only fixed setValue stages internally', () => {
  const stages = ['set-value-args', 'set-value-resolve', 'set-value-field', 'set-value-settable',
    'set-value-recheck', 'set-value-admission', 'set-value-target', 'set-value-old-value', 'set-value-field-recheck',
    'set-value-send', 'set-value-verify-resolve', 'set-value-count', 'set-value-verify-target', 'set-value-readback'];
  for (const [method, code, step, expected] of [
    ...stages.map(step => ['setValue', 'AX_UNAVAILABLE', step, step]),
    ['setValue', 'AX_UNAVAILABLE', 'set-value-old-value\nprivate text', undefined],
    ['setValue', 'AX_UNAVAILABLE', 'private text', undefined],
    ['setValue', 'AX_UNAVAILABLE', { text: 'private text' }, undefined],
    ['setValue', 'AX_UNAVAILABLE', undefined, undefined],
    ['setValue', 'SECURE_FIELD', 'set-value-old-value', undefined],
    ['typeText', 'AX_UNAVAILABLE', 'set-value-old-value', undefined],
  ]) {
    const ledger = createActionLedger(), row = ledger.arrive({ method, params: { args: [2, 'value'] } });
    const error = { code, step, delivery: 'not-sent', retry: 'safe' };
    // The raw fault is parent-only. The worker receives the formatted reply.
    ledger.settle(row, method, { error: { code, delivery: 'not-sent' } }, undefined, error);
    assert.equal(row.step, expected);
    assert.doesNotMatch(ledger.format(true), /set-value-|private text/);
  }
});

// D157 (strip1a) deleted the setValue pre-reads (old value, field, parent and subrole) whose refusals the native
// trace replay persisted. The ledger test above still pins which stage names stay internal.
