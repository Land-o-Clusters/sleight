// Replies that were not true, found live in Chrome: a checkbox setValue "sent" that changed nothing, a paste called a
// clipboard change and a point with no screenshot called a window change. Real worker, parent and driver client over the inert wire.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

test('setValue writes a number as text into a text field and leaves a slider its number', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { extraTree: '\n\t2 text field (settable) Age, Value: 41\n\t3 slider (settable, float) Volume, Value: 5',
    nativeRequest: (method, _params, window) => method === 'setValue' ? { window, delivery: 'sent-unverified' } : undefined });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const result = await f.call('js', { code: 'await app.setValue(2, 42); await app.setValue(3, 7);' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.deepEqual(f.calls.filter(call => call.method === 'setValue').map(call => call.params.args), [[2, '42'], [3, 7]]);
});

test('a refused web checkbox reads one sentence with what it reads and what to do', { skip: replWorkerSkip }, async t => {
  let reason = 'web-choice-off';
  const f = await parityRuntime(t, { nativeError: method => method === 'setValue' ? { code: 'VALUE_NOT_SETTABLE', message: 'VALUE_NOT_SETTABLE',
    next: DRIVER_CODES.VALUE_NOT_SETTABLE.next, unhealthy: false, delivery: 'not-sent', retry: 'safe', ...reason ? { reason } : {} } : undefined });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const set = async () => plain((await f.call('js', { code: 'await app.setValue(1, true);' })).result);
  assert.match(await set(), /A web checkbox, switch or radio button can't be set by value, so nothing was sent\. It reads off\. delivery=not-sent;.*Click it if that isn't what you want\./);
  reason = 'web-choice';
  assert.match(await set(), /so nothing was sent\. delivery=not-sent;/);
  reason = undefined;
  assert.match(await set(), /VALUE_NOT_SETTABLE: The target does not allow its value to be set\./);
});

test('paste is refused with the verb to use, and the call goes on to use it', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeRequest: (method, _params, window) => method === 'typeText' ? { window, delivery: 'sent-unverified' } : undefined });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const result = await f.call('js', { code: 'try { await app.paste("long text"); } catch (e) { nodeRepl.write(e.message); } await app.typeText("long text");' });
  const text = plain(result.result);
  assert.match(text, /sleight: Glide doesn't paste\. Use app\.typeText\(text\) now, or app\.setValue\(field, text\) to fill a field with a long text\. Operation not sent\./);
  assert.doesNotMatch(text, /CLIPBOARD_CHANGED|Stop this call/);
  assert.deepEqual(f.calls.filter(call => ['paste', 'typeText'].includes(call.method)).map(call => call.method), ['typeText']);
});

test('a point with no screenshot asks for one, and a changed window still says so', { skip: replWorkerSkip }, async t => {
  let reason = 'CAPTURE_GEOMETRY_REQUIRED';
  const f = await parityRuntime(t, { nativeError: method => method === 'click' ? { code: 'CAPTURE_GEOMETRY_CHANGED',
    message: 'Read a screenshot of the current window before using a point.', next: DRIVER_CODES.CAPTURE_GEOMETRY_CHANGED.next,
    unhealthy: false, delivery: 'not-sent', retry: 'safe', ...reason ? { reason } : {} } : undefined });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const missing = plain((await f.call('js', { code: 'await app.click([10, 10]);' })).result);
  assert.match(missing, /CAPTURE_GEOMETRY_REQUIRED: No usable screenshot for this point\./);
  assert.match(missing, /delivery=not-sent;.*Run await app\.getScreenshot\(\) in its own call\./);
  reason = undefined;
  const changed = plain((await f.call('js', { code: 'await app.click([10, 10]);' })).result);
  assert.match(changed, /CAPTURE_GEOMETRY_CHANGED: The window geometry changed during capture\./);
});
