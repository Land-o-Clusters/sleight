// Glide clicks a page's text field before it writes the text (loses1, 2026-12-24). The click is Claude's action in effect, so
// the reply tells it, whatever happens to the text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const options = { skip: replWorkerSkip };
const refusal = code => ({ code, message: code, next: DRIVER_CODES[code].next, unhealthy: false, delivery: 'not-sent', retry: 'safe' });
async function run(t, { click, write, clickError, writeError, role = 'text field' } = {}, code = 'await app.setValue(2, "p07");') {
  let reads = 0;
  const sent = [];
  const f = await parityRuntime(t, {
    nativeError(method, params) {
      if (method === 'click') return clickError;
      if (method === 'setValue' && params.focusClick === 2) return writeError;
    },
    nativeRequest(method, params, window) {
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState') return { window, readId: ++reads, truncated: false, settled: true,
        text: `Window: "${window.title}", App: TextEdit.\n0 standard window ${window.title}\n\t1 web area Description: Form\n\t\t2 ${role} (settable) Reference code` };
      if (method === 'setValue' && params.focusClick === 1) return { window, delivery: 'not-sent', retry: 'safe', personTookOver: false, settled: false, reason: 'focus-click' };
      if (['click', 'setValue'].includes(method)) {
        sent.push(method);
        return { window, delivery: 'sent-unverified', retry: 'read-first', ...method === 'click' ? click : write };
      }
    } });
  const js = async text => { const { result } = await f.call('js', { code: text }); return { text: plain(result), error: result.isError === true }; };
  assert.equal((await js('let app = await cua.getApp("TextEdit");')).error, false);
  return { ...await js(code), sent };
}
const opened = { newWindows: [{ windowId: '202', title: 'Pick a date', attributed: true, afterMs: 40 }] };

test('the reply says that the field was clicked, and what the click opened', options, async t => {
  const reply = await run(t, { click: opened });
  assert.deepEqual([reply.error, reply.sent], [false, ['click', 'setValue']]);
  assert.match(reply.text, /after a click on the field/);
  assert.match(reply.text, /Window "Pick a date" \(id 202\) appeared/);
});
test('a combo box is clicked first too, and a closed select is not', options, async t => {
  for (const [role, sent] of [['combo box', ['click', 'setValue']], ['pop up button', ['setValue']]])
    assert.deepEqual((await run(t, { role })).sent, sent, role);
});
test('a write that ends after the click never says that nothing was sent', options, async t => {
  for (const [write, code] of [[{ delivery: 'not-sent', reason: 'focus-elsewhere' }, /another field has the focus/], [undefined, /SECURE_FIELD/]]) {
    const reply = await run(t, { click: opened, write, ...write ? {} : { writeError: refusal('SECURE_FIELD') } });
    assert.equal(reply.error, true, reply.text);
    assert.match(reply.text, code);
    assert.match(reply.text, /Field 2 was clicked and no text was written\. Window "Pick a date" opened\./);
    assert.match(reply.text, /only a click on the field/);
    assert.doesNotMatch(reply.text, /delivery=not-sent|refused/);
  }
});
test('a refusal of the click ends the write, except when only its point was refused', options, async t => {
  for (const code of ['IDENTITY_CHANGED', 'USER_STOPPED', 'SECURE_FIELD', 'STALE_ELEMENT']) {
    const reply = await run(t, { clickError: refusal(code) });
    assert.deepEqual([reply.error, reply.sent], [true, []], code);
    assert.match(reply.text, new RegExp(code));
  }
  assert.deepEqual((await run(t, { clickError: refusal('ACTION_UNSUPPORTED') })).sent, ['setValue']);
});

for (const delivery of ['unknown', 'sent-unverified']) test('retain the focus click after a write error with delivery ' + delivery, options, async t => {
  const reply = await run(t, { click: opened, writeError: { ...refusal('AX_UNAVAILABLE'), delivery, retry: 'read-first' } });
  assert.equal(reply.error, true, reply.text);
  assert.match(reply.text, /Field 2 was clicked.*Window "Pick a date" opened/);
  assert.doesNotMatch(reply.text, /no text was written|only a click/);
  assert.match(reply.text, /after a click on the field/);
});
