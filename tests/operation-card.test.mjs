import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeFixture, target, worker } from './fixtures/operation-runtime.mjs';

// The post-strip open() focuses Safari's address with Command+L, writes the URL and presses Return. pipe1: Safari's own
// settable address field (row 2 in the fixture) takes the URL in one AX write instead of typed keys.
const steps = [['pressKey', 'super+l'], ['setValue', 2, target], ['pressKey', 'Return']];

// D157: an approved card no longer ends an open() operation; the payment policy asks, and a yes lets the step go.
// The cases that pinned the old operation rule (a fresh card ends it, and its verdict-reuse mutant) are gone.
test('a card-needing verdict at admission still lets the approved steps post', worker, async t => {
  let calls = 0;
  const f = await runtimeFixture(t, { policy: () => ({ noApprovalWait: calls++ !== 0 }) });
  await f.open();
  assert.deepEqual(f.posts, steps);
});

// Protection 3: a person's touch can change the page before a resumed send. The payment policy judges the resumed page
// (mac-safety.mjs beforeInput); a payment it refuses there sends nothing.
for (const changed of [false, true]) test('a resumed Return rechecks the new price, changed=' + changed, worker, async t => {
  let inspected = 0, presses = 0;
  const f = await runtimeFixture(t, {
    resume(method, page) {
      // Only the Return resumes after the person's touch.
      if (method === 'pressKey' && ++presses === 2) return { observation: { ...page,
        text: page.text + '\n\t\t\t\t8 button Pay $' + (changed ? '25' : '12') } };
    },
    policy(action) {
      if (action.text.includes('button Pay $')) inspected++;
      if (action.text.includes('button Pay $25'))
        throw Object.assign(Error('PAYMENT_REQUIRED'), { code: 'PAYMENT_REQUIRED', parentSafety: true, delivery: 'not-sent', retry: 'safe' });
      return { noApprovalWait: true };
    },
  });
  await f.open();
  assert.equal(inspected, 1);
  assert.deepEqual(f.posts, steps.slice(0, changed ? 2 : 3));
});
