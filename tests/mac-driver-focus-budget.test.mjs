import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

test('both AX adapters use the shared cap and typing passes its measured cleanup reserve', async () => {
  const focus = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverFocusBelief.swift', import.meta.url), 'utf8');
  for (const target of ['ax', 'app']) {
    assert.ok(focus.includes(`AXUIElementSetMessagingTimeout(${target}, Float(messagingBudget(budget)))`));
  }
  const keyboard = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverKeyboard.swift', import.meta.url), 'utf8');
  assert.match(keyboard, /cleanupReserve: \{ largestCleanupMs \/ 1000 \}/);
});
