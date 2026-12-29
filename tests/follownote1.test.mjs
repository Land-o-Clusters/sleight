// follownote1: text sent through window A can go to a window that the last input opened. A's own tree doesn't change then,
// and the reply said "typing reached nothing" beside "The keys went to the window that the last input opened" (live,
// 2026-12-25). Claude may type the text again because of it. Real worker, runtime and relay over an in-memory driver.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const body = result => result.content.filter(row => row.type === 'text').map(row => row.text).join('\n');
const FOLLOWED = /The keys went to the window that the last input opened, not to this one\./;
const LOST = /typing reached nothing|typing lost/, COUNT = /insertion unconfirmed/, STRAY = /typed text landed in/;
const page = (value = 'abcdef ghij') => 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 button Done\n' +
  `\t2 text field (focused, settable) Description: Preset, Value: ${value}\nThe focused UI element is 2 text field (focused, settable) Description: Preset, Value: ${value}`;

// follows: for each typeText in turn, whether its keys followed. after: A's tree once something was typed.
async function app(t, wireClient, follows, after = page()) {
  let typed = 0, readId = 0;
  const f = await fixture(t, { initial: page(), wireClient, onRequest(method, params, state) {
    if (method === 'getAXState') return { window: state.window, readId: ++readId, text: typed ? after : page(), truncated: false };
    if (method === 'click') return { window: state.window, delivery: 'sent-verified' };
    if (method === 'typeText') return { window: state.window, delivery: 'sent-unverified', charactersDelivered: params.args[0].length,
      ...follows[typed++] ? { keysFollowed: true } : {} };
  } });
  await f.js('let app=await cua.getApp("Calculator");');
  return async code => { const result = await f.js(code); assert.equal(result.isError, false, body(result)); return body(result); };
}
const TYPE = 'await app.typeText("draft");';

for (const wireClient of [false, true]) test('typing notes and followed keys, real client=' + wireClient, { skip: replWorkerSkip }, async t => {
  await t.test('text that followed is not called lost, and not counted into the old field', async t => {
    const said = await (await app(t, wireClient, [true]))(TYPE);
    assert.match(said, FOLLOWED); for (const note of [LOST, COUNT, STRAY]) assert.doesNotMatch(said, note);
  });
  await t.test('ordinary typing that changes nothing still says so', async t => {
    const said = await (await app(t, wireClient, [false]))(TYPE);
    assert.match(said, LOST); assert.match(said, COUNT); assert.doesNotMatch(said, FOLLOWED);
  });
  await t.test('a field of the old window that shows the same text by chance is not where it landed', async t => {
    for (const followed of [true, false]) {
      const js = await app(t, wireClient, [followed], page('draft')); await js('await app.click(1);');
      const said = await js(TYPE); followed ? assert.doesNotMatch(said, STRAY) : assert.match(said, STRAY);
    }
  });
  await t.test('a call whose first text stayed and whose second followed says nothing about either', async t => {
    const said = await (await app(t, wireClient, [false, true]))('await app.typeText("first"); ' + TYPE);
    assert.match(said, FOLLOWED); for (const note of [LOST, COUNT, STRAY]) assert.doesNotMatch(said, note);
  });
  await t.test('the next ordinary call gets its note again', async t => {
    const js = await app(t, wireClient, [true, false]); await js(TYPE); assert.match(await js(TYPE), LOST);
  });
});
