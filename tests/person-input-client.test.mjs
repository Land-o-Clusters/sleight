import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersonInput } from '../plugins/sleight/lib/mac-driver/person-input.mjs';

test('fallback person wait returns quiet without replay or a host', async () => {
  let at = 0, posts = 0;
  const input = createPersonInput({ now: () => at, sleep: async ms => { at += ms; },
    driver: { request: async method => { assert.equal(method, 'personState'); return { targetActive: at < 500 }; } },
    control: { showPersonInput() { posts++; assert.fail('person input is display only'); } } });
  await input.touch({ windowId: '7', processStart: '1.2' });
  assert.equal(at, 500); assert.equal(posts, 0);
});
