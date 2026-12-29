import assert from 'node:assert/strict';
import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { safariOpenReplay, safariTrace } from './fixtures/gsfo1-safari-replay.mjs';

// D157 deleted Safari's open envelope: the native start and publish censuses, the open-step token on the write and
// Return, the finalizer's sheet, popover and extra-window vetoes and the D91 checkout completion. The recorded
// smoke-red open now writes the address and presses Return with no envelope around them.
const trace = safariTrace('smoke-red');
const url = 'http://127.0.0.1:5420/t/smoke-red/shop/';
const options = { skip: replWorkerSkip };
const effect = result => result.content.find(item => item.text?.startsWith('open ->'))?.text;

test('the recorded Safari open writes the address and presses Return with no open envelope (D157)', options, async t => {
  const replay = await safariOpenReplay(t, { trace, url });
  assert.deepEqual(replay.censuses.filter(params => params.openEnvelope), [], effect(replay.result));
  assert.deepEqual(replay.actions.at(-1), ['pressKey', 'Return'], effect(replay.result));
  assert.ok(replay.h.calls.every(call => !call.params?.openStep && !call.params?.openLocation), effect(replay.result));
  assert.match(effect(replay.result), /^open -> arrived/);
});
