import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { permissionsCommand } from '../plugins/sleight/lib/permissions-command.mjs';
import { createPermissionCheck, permissionsPath } from '../plugins/sleight/lib/permissions.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

for (const target of ['com.apple.TextEdit', 'com.example.Other'])
test('a block between two inputs in one Glide call applies only to ' + target, { skip: replWorkerSkip }, async t => {
  const home = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-block-'))));
  const permissions = () => createPermissionCheck({ path: permissionsPath(home) });
  const other = await parityRuntime(t, { permissions: permissions() });
  const sent = [], output = [];
  const f = await parityRuntime(t, { permissions: permissions(), nativeRequest(method, params, window) {
    if (method !== 'typeText') return;
    sent.push(params.args[0]);
    if (sent.length === 1) assert.equal(permissionsCommand(['block', target], {
      home, appNames: () => [], out: line => output.push(line),
    }), 0);
    return { window, readId: params.readId, delivery: 'sent-unverified', charactersDelivered: params.args[0].length };
  } });
  const get = 'var app = await cua.getApp("TextEdit");';
  const { result } = await f.call('js', { code: get + 'await app.typeText("one"); await app.typeText("two");' });
  assert.match(output.join(''), /from its next action, in every session/);
  const blocked = target === 'com.apple.TextEdit';
  assert.deepEqual(sent, blocked ? ['one'] : ['one', 'two'], plain(result));
  const next = (await other.call('js', { code: get })).result;
  for (const reply of [result, next]) {
    assert.equal(reply.isError, blocked, plain(reply));
    if (blocked) assert.match(plain(reply), /You blocked sleight in com\.apple\.TextEdit/);
  }
});

// The person blocks the app while its payment card is open, and then says yes to the card.
for (const target of ['com.apple.TextEdit', 'com.example.Other'])
test('a block while a payment card is open, then a yes, applies only to ' + target, { skip: replWorkerSkip, timeout: 20000 }, async t => {
  const home = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-block-card-'))));
  const text = readFileSync(new URL('fixtures/payment-gate/safari-checkout-promo.txt', import.meta.url), 'utf8').trimEnd()
    .replace(/^Window:.*$/m, 'Window: "Draft", App: TextEdit.').replace(/^0 standard window .*$/m, '0 standard window Draft');
  const payNow = 84, sent = [];
  let cards = 0, reads = 0;
  assert.match(text, /^\t+84 button .*Pay now$/m);
  const f = await parityRuntime(t, { permissions: createPermissionCheck({ path: permissionsPath(home) }),
    paymentCardFactory: () => ({ close() {}, async ask() {
      cards++;
      assert.equal(permissionsCommand(['block', target], { home, appNames: () => [], out() {} }), 0);
      return 'once';
    } }),
    nativeRequest(method, params, window) {
      if (method === 'getAXState') return { window, readId: ++reads, truncated: false, text };
      if (method === 'click') { sent.push(params.args[0]); return { window, delivery: 'sent-unverified' }; }
    } });
  const { result } = await f.call('js', { code: `var app = await cua.getApp("TextEdit"); await app.click(${payNow});`, timeout_ms: 5000 });
  const blocked = target === 'com.apple.TextEdit';
  assert.equal(cards, 1, plain(result));
  assert.deepEqual(sent, blocked ? [] : [payNow], plain(result));
  assert.equal(result.isError, blocked, plain(result));
  if (blocked) { assert.match(plain(result), /APP_BLOCKED/); assert.match(plain(result), /You blocked sleight in com\.apple\.TextEdit/); }
});
