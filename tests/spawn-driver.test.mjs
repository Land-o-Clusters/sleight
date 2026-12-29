import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnDriver } from './fixtures/spawn-driver.mjs';

for (const budget of [10000, 15000, 30000]) test('raw driver keeps ' + budget + ' ms after a 25 s launch wait', async t => {
  // Hold the clock at enqueue until the call returns, before the spawn event.
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const templates = [{ id: 1 }, { id: 2, deadline: now - 1 }, { id: 3, deadline: null }, null, ['bad']];
  const pending = spawnDriver('/bin/cat', [], templates, { budget, timeout: 5000, setup: { fixture: true } });
  now += 25000;
  const { status, stdout } = await pending;
  assert.equal(status, 0);
  assert.deepEqual(stdout.trim().split('\n').map(JSON.parse),
    [{ fixture: true }, { id: 1, deadline: now + budget }, { id: 2, deadline: 99999 }, { id: 3, deadline: null }, null, ['bad']]);
  assert.deepEqual(templates[0], { id: 1 });
});
