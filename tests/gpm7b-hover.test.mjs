// Headless event construction and real-client refusal. No events are posted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

for (const mode of ['tool', 'handle']) {
  test(`unqualified Glide hover refuses with a next step through the real ${mode} client`, { skip: replWorkerSkip }, async t => {
    const f = await parityRuntime(t, { hoverStopControl:{begin:async()=>()=>{}}, nativeError: method => method === 'hover' ? {code:'ACTION_UNSUPPORTED', message:'unqualified',
      next:DRIVER_CODES.ACTION_UNSUPPORTED.next,unhealthy:false,delivery:'not-sent',retry:'safe',hoverRefusal:'qualification'} : undefined });
    const tools = (await f.request('tools/list')).result.tools;
    assert.equal(tools.some(tool => tool.name === 'hover'), false);
    await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
    const before = f.calls.length;
    const result = mode === 'tool' ? await f.call('hover', { app: 'TextEdit', element: 1 }) :
      await f.call('js', { code: 'await app.hover(1);' });
    assert.equal(result.result.isError, true, plain(result.result));
    // strip1b deleted glideHoverRefusal, so the helper's own ACTION_UNSUPPORTED reaches the model without the
    // GLIDE_HOVER_UNAVAILABLE_NOTICE rewrite.
    assert.match(plain(result.result), /hover: ACTION_UNSUPPORTED/);
    assert.equal(f.calls.slice(before).filter(row => row.method === 'hover').length, 1);
    assert.equal(f.cards.length, 1, 'hover shares the app card without changing qualification');
    assert.deepEqual(f.writes, []);
  });
}
