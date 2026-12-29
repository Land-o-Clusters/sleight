import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';

test('fillBatch sends each row once and reports the driver receipts', async () => {
  const posts = [];
  const verbs = createIntentVerbs({
    scope: (_, args, run) => run(),
    act: async (...args) => {
      posts.push(args);
      return { delivery: posts.length === 1 ? 'sent-unverified' : 'sent-verified' };
    },
    write() {},
    rearm() {},
  });
  const result = await verbs.fillBatch([[44, 'p10'], [48, 'test@example.org']]);
  assert.deepEqual(posts, [['setValue', 44, 'p10'], ['setValue', 48, 'test@example.org']]);
  assert.equal(result.verified, 1);
  assert.deepEqual(result.rows, [{ row: 44, status: 'sent' }, { row: 48, status: 'verified' }]);
});
