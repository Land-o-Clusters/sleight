import test from 'node:test';
import assert from 'node:assert/strict';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';

test('Claude readsthat the picker closed after the first click', { skip: replWorkerSkip }, async t => {
  let reads = 0;
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    if (method === 'appModals') return { modal: null, windows: 1 };
    if (method === 'getAXState') return { window, readId: ++reads, truncated: false, settled: true, text: `Window: "${window.title}", App: TextEdit.\n0 standard window ${window.title}\n\t1 button Cell` };
    if (method === 'doubleClick') return { window, delivery: 'sent-unverified', retry: 'read-first', personTookOver: false, settled: false, postedEvents: 2, note: 'The picker closed before the next click.' };
  } });
  const js = async code => { const { result } = await f.call('js', { code }); return plain(result); };
  await js('let app = await cua.getApp("TextEdit");');
  const text = await js('await app.doubleClick(1);');
  t.diagnostic(text);
  assert.match(text, /picker closed/);
});
