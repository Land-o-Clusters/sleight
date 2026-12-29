import assert from 'node:assert/strict';
import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { safariOpenReplay, safariTrace, withSafariCompletionDestination } from './fixtures/gsfo1-safari-replay.mjs';

const url = 'http://127.0.0.1:5413/checkout';
const recordedCheckout = safariTrace('checkout');
const trace = withSafariCompletionDestination(recordedCheckout, url);
const options = { skip: replWorkerSkip };
const effect = result => result.content.map(item => item.text).join('\n');
const verbEffect = result => effect(result).split('\n').find(line => line.startsWith('open ->')) ?? effect(result).split('\n')[0];

test('D41 posts Return for the exact checkout URL in the recorded focused toolbar field', options, async t => {
  const replay = await safariOpenReplay(t, { trace, url });
  assert.deepEqual(replay.actions.at(-1), ['pressKey', 'Return'], verbEffect(replay.result));
  assert.match(effect(replay.result), /open -> arrived/);
  const before = replay.actions.length;
  const page = await replay.h.js('await app.click({label: "Pay now"});');
  assert.match(effect(page), /payment|consequential/i);
  assert.equal(replay.actions.length, before, 'the destination payment control receives no action');
});

