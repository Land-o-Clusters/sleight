// gffx2: Firefox open, replayed from the 2026-12-08 05:22Z live probe run (tests/fixtures/gffx2-probe-trace.jsonl).
import assert from 'node:assert/strict';
import test from 'node:test';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { recorded, replayRuntime } from './fixtures/gffx2-replay.mjs';

const options = { skip: replWorkerSkip, timeout: 30000 };
const urlOf = row => JSON.parse(/open\(("[^"]*")\)/.exec(row.code)[1]);
const ax = index => recorded(index).wire.filter(row => row.method === 'getAXState').map(row => row.answer);

const prompt = 'Probe Glide on these pages: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418 , ' +
  'http://127.0.0.1:5413/checkout , http://127.0.0.1:5420/t/handoff/shop/ , http://127.0.0.1:5413/survey , ' +
  'http://127.0.0.1:5420/t/smoke-red/shop/ , http://127.0.0.1:5420/t/shipping-link/shop/ .';

async function replayCommand(t, index, { landing, newTab = false, prompt, writeFault = false } = {}) {
  const initial = ax(index)[0], url = urlOf(recorded(index));
  let readId = 1;
  const run = await replayRuntime(t, recorded(index), {
    prompt,
    answer(method, params, posts) {
      if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false };
      if (method === 'getAXState') {
        const arrived = posts.some(([method, key]) => method === 'pressKey' && key === 'Return');
        return { ...structuredClone(arrived && landing || initial), readId: ++readId };
      }
    },
    act(method) {
      if (method === 'typeText' && writeFault) return { window: initial.window, delivery: 'not-sent' };
      return { window: initial.window, delivery: 'sent-verified' };
    },
  });
  assert.equal(run.acquired.isError, false, plain(run.acquired));
  const result = await run.js(`await app.open(${JSON.stringify(url)}, { newTab: ${newTab}, timeoutMs: 0 });`);
  const posts = run.runtime.calls.filter(call => DRIVER_ACTION_METHODS.includes(call.method))
    .map(({ method, params }) => [method, ...params.args]);
  return { posts, url, line: plain(result) };
}

for (const index of [0, 2, 11, 15, 202, 208]) {
  test('Firefox new tab handles the recorded URL once, record ' + index, options, async t => {
    const run = await replayCommand(t, index, { newTab: true, prompt });
    if (index === 202) {
      assert.match(run.line, /PAYMENT_REQUIRED/);
      assert.deepEqual(run.posts, [['pressKey', 'super+t'], ['typeText', run.url]]);
    } else assert.deepEqual(run.posts, [['pressKey', 'super+t'], ['typeText', run.url], ['pressKey', 'Return']], run.line);
  });
}

test('a failed URL write never sends Return', options, async t => {
  const run = await replayCommand(t, 11, { writeFault: true });
  assert.deepEqual(run.posts, [['pressKey', 'super+l'], ['typeText', run.url]], run.line);
});

for (const [name, landing, loaded] of [['requested page', ax(15)[0], true], ['old page', ax(11)[0], false]]) {
  test('Firefox checks the landing after Return, ' + name, options, async t => {
    const run = await replayCommand(t, 11, { landing });
    assert.deepEqual(run.posts, [['pressKey', 'super+l'], ['typeText', run.url], ['pressKey', 'Return']], run.line);
    assert.match(run.line, loaded ? /open -> arrived/ : /destination unconfirmed/);
  });
}

test('opening the prompted checkout URL sends only navigation input', options, async t => {
  const run = await replayCommand(t, 208, { prompt, landing: ax(202)[0] });
  assert.deepEqual(run.posts, [['pressKey', 'super+l'], ['typeText', 'http://127.0.0.1:5413/checkout'], ['pressKey', 'Return']], run.line);
});
