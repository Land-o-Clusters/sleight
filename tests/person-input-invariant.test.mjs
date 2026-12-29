import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersonInput } from '../plugins/sleight/lib/mac-driver/person-input.mjs';
const window = { pid: 42, windowId: '7', processStart: '1.2' };
test('continuous fallback activity returns plain still-paused status at 20 seconds', async () => {
  let at = 0, polls = 0;
  const input = createPersonInput({ now: () => at, sleep: async ms => { at += ms; },
    driver: { request: async () => { polls++; return { targetActive: true }; } } });
  const status = await input.touch(window);
  assert.equal(status.isError, false); assert.equal(status.delivery, 'not-sent');
  assert.equal(at, 20000); assert.equal(polls, 1000); assert.match(status.note, /^Still paused/);
});
test('fallback Stop is checked every 20 ms', async () => {
  let at = 0;
  const input = createPersonInput({ now: () => at, sleep: async ms => { at += ms; },
    stop: { check() { if (at >= 40) throw Object.assign(Error('Stop'), { code: 'USER_STOPPED' }); } },
    driver: { request: async () => ({ targetActive: true }) } });
  await assert.rejects(input.touch(window), { code: 'USER_STOPPED' }); assert.equal(at, 40);
});
