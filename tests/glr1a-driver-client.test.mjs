import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { readFileSync } from 'node:fs';
import { createMacDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { DRIVER_API_VERSION, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// The helper's pipes are synthetic. The client, ID translation, protocol
// validation, parent observation and numbered admission are production code.
// Row text comes from the Safari recording named in glr1a-read-grants.test.mjs.
const tree = readFileSync(new URL('./fixtures/glr1a-safari-tree.txt', import.meta.url), 'utf8');
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.Safari',
  app: 'Safari', title: /^Window: "(.*)", App:/.exec(tree)[1], identityVerified: true };

for (const truncated of [false, true]) test(`GLR1A shown-row admission crosses the real driver client, truncated=${truncated}`, async t => {
  const requests = [], build = 'b'.repeat(64); let nativeReads = 0;
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build,
    spawn({ nonce }) {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _encoding, done) {
        const request = JSON.parse(bytes); requests.push(request); done();
        const result = request.method === 'ping' ? { protocol: request.protocol, apiVersion: DRIVER_API_VERSION, build,
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] } : request.method === 'getAXState'
          ? { window, text: tree, readId: ++nativeReads, truncated: truncated && nativeReads === 1 }
          : { window, delivery: 'sent-unverified', retry: 'read-first' };
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin',
          nonce, id: request.id, ok: true, result }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
      return child;
    } }) });
  t.after(() => client.close());
  const state = createMacReadState(), result = await client.getAXState('101', { processStart: window.processStart });
  const snapshot = state.read(result);
  const projection = tree.split('\n').slice(0, 16).join('\n') + '\nsleight: 18 tree lines omitted.';
  state.prepareDisplay([{ type: 'text', text: projection }], [snapshot], { projections: new Map([[snapshot, projection]]) }).commit();
  const shown = { windowId: window.windowId, processStart: window.processStart, readId: snapshot.readId, args: [5] };
  const complete = assertCurrent(state, 'click', shown, 'cell');
  assert.equal((await client.request('click', shown)).delivery, 'sent-unverified'); complete();
  assert.deepEqual(requests.findLast(row => row.method === 'click').params.args, [5]);
  assert.equal(requests.filter(row => row.method === 'click').length, 1);
});

test('GLR1A2 unknown closed-menu state reaches the native disabled refusal by label', { skip: replWorkerSkip }, async t => {
  const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
  // The state wording is the DriverTree/glr1e closed-menu format. The role,
  // title and flags are the Format > Table row named in glr1e-review.md.
  let readId = 0;
  const f = await parityRuntime(t, {
    nativeRequest(method, _params, window) {
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n\t1 menu item (state unknown until opened, selectable, collapsed) Table…' };
    },
    nativeError: method => method === 'click' ? { code: 'ELEMENT_DISABLED', message: 'The menu item is disabled.', unhealthy: false, next: DRIVER_CODES.ELEMENT_DISABLED.next, delivery: 'not-sent', retry: 'safe' } : undefined,
  });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const result = await f.call('js', { code: 'await app.click({label:"Table…"});' });
  assert.match(plain(result.result), /ELEMENT_DISABLED/);
  assert.doesNotMatch(plain(result.result), /STALE_READ/);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

for (const code of ['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'PERSON_TOOK_OVER', 'PERSON_HOLDS_MODIFIER', 'SECURE_INPUT_ACTIVE', 'SCREEN_LOCKED'])
  test(`GLR1A2 real client ${code} reports the native no-input error`, { skip: replWorkerSkip }, async t => {
    const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
    const f = await parityRuntime(t, { nativeError: method => method === 'click' ? {
      code, message: code, unhealthy: false, next: DRIVER_CODES[code].next, delivery: 'not-sent', retry: 'safe',
    } : undefined });
    await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
    const first = await f.call('js', { code: 'try { await app.click(1); } catch {} void 0;' });
    assert.match(plain(first.result), new RegExp(code));
    assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
  });
