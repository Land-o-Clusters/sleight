import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { nativeReadReceipt } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';
import { fixture as relayFixture } from './fixtures/runtime-helper-inspection.mjs';
import { aliasFixture, binding, recordings, locate, rowNumber, mutatedSource, deliver } from './gtr2b-alias-fixture.mjs';

test('GRR1 recorded repeat shapes through the native client and relay admission',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const { withClient, changeAliasParent } = await aliasFixture(t);
    for (const name of ['firefox-survey', 'safari-survey', 'inbox', 'cart']) await t.test(name, async () => {
      await withClient(name, undefined, async client => {
        const read = await client.request('getAXState', { ...binding, bindWitness: true });
        assert.equal(read.truncated, false, 'same-scope AXParent aliases leave a whole read');
        assert.equal(read.incompleteSubtrees, undefined);
        assert.equal(read.bindCapture, false);
        assert.equal(nativeReadReceipt(read.receipt).aliasCount, recordings[name][1]);
        const reads = createMacReadState();
        deliver(reads, read);
        assert.deepEqual(nativeReadReceipt(read.receipt).repeatListerRoles,
          name === 'safari-survey' ? { 6: 6, 25: 30 } : { 25: recordings[name][1] });
        const map = await client.request('fixtureAliasMap');
        assert.equal(map.binding, false);
        assert.equal(map.seeded, false);
        assert.ok(map.number > 0);
        const params = { ...binding, readId: read.readId, args: [map.number] };
        const commit = assertCurrent(reads, 'click', params);
        const personToken = (await client.request('personState', binding)).token;
        await client.request('click', { ...params, personToken });
        commit();
        assert.equal((await client.request('fixtureState')).pointerPosts, 2);
        if (name.endsWith('survey')) {
          const field = rowNumber(read, /^\d+ text field.*Reference code/);
          const fieldArgs = { ...params, args: [field] };
          const commitField = assertCurrent(reads, 'click', fieldArgs);
          const click = await client.request('click', { ...fieldArgs, personToken });
          commitField();
          // D157 (strip1a) deleted the click's named keyboard witness; the key sends on the bound PID.
          const typed = { ...binding, readId: read.readId, args: ['a'] };
          assertCurrent(reads, 'typeText', typed);
          await client.request('typeText', { ...typed, personToken });
          assert.equal((await client.request('fixtureState')).events.filter(e => e.type === 'keyDown').length, 1);
          const submit = rowNumber(read, /^\d+ button.*Send feedback/);
          assertCurrent(reads, 'click', { ...params, args: [submit] });
          assert.equal(enginePayment('click', [submit], read.text, { setting: 'requested' }), undefined);
        }
      });
    });
    const reasons = { second: 'parent-mismatch', third: 'parent-mismatch', absent: 'parent-unreadable',
      error: 'parent-unreadable', 'foreign-parent': 'pid', 'foreign-repeat': 'pid', role: 'role',
      secure: 'secure-path', scope: 'scope', descendant: 'descendant', structure: 'structure' };
    async function retainsCut(fault, mutant, name = 'firefox-survey') {
      return withClient(name, fault, async client => {
        const read = await client.request('getAXState', binding);
        assert.equal(read.truncated, true, 'unproved repeat keeps its cut');
        assert.ok(read.receipt.truncationCounts['repeated-node'] > 0);
        const receipt = nativeReadReceipt(read.receipt);
        assert.equal(receipt.repeatRefusalCounts[reasons[fault]], read.receipt.truncationCounts['repeated-node']);
        assert.ok(read.incompleteSubtrees[0].rows.length > 0);
        assert.equal((await client.request('fixtureState')).pointerPosts, 0);
      }, { mutant });
    }
    for (const fault of Object.keys(reasons)) {
      await t.test('retains the cut: ' + fault, () => retainsCut(fault));
    }
    for (const [fault, mutant] of [['absent', 'no-parent-read'], ['second', 'either-lister'], ['scope', 'no-scope']]) {
      await t.test('kills ' + mutant, async () => {
        await assert.rejects(retainsCut(fault, mutant), /unproved repeat keeps its cut/);
      });
    }
    await t.test('the recorded cart refuses an alias claimed by the column', async () => {
      await retainsCut('second', undefined, 'cart');
      await assert.rejects(retainsCut('second', 'either-lister', 'cart'), /unproved repeat keeps its cut/);
    });
    await t.test('GRR1 coordinates admit an alias-only read', async t => {
      async function coordinate(fault, mutant) {
        return withClient('firefox-survey', fault, async client => {
          const read = await client.request('getAXState', binding);
          assert.equal(read.truncated, Boolean(fault));
          const receipt = nativeReadReceipt(read.receipt);
          assert.equal(receipt.aliasCount, fault ? 29 : 30);
          assert.equal(read.receipt.truncationCounts['repeated-node'] ?? 0, fault ? 1 : 0);
          // Inject the delivered map so the downstream coordinate guard is
          // exercised even though the registrar never publishes a cut map.
          await client.request('fixtureMap', { ...binding, readId: read.readId });
          const personToken = (await client.request('personState', binding)).token;
          const error = await client.request('click', { ...binding, personToken, readId: read.readId,
            coordinateReadId: read.readId, args: [[15, 100]] }).then(() => null, error => error);
          return { code: error?.code, message: error?.message, posts: (await client.request('fixtureState')).pointerPosts };
        }, { mutant });
      }
      function verifyDelivery(result) {
        assert.equal(result.code, undefined, 'an alias-only read admits the coordinate');
        assert.equal(result.posts, 2);
      }
      // D157 (strip1a) deleted the cut-coordinate refusal, so only the alias-only delivery is pinned here.
      verifyDelivery(await coordinate());
    });
    await t.test('two radio sends and three more after rerender', async () => {
      const cell = 'radio-batch';
      await withClient('firefox-survey', undefined, async client => {
        const read = await client.request('getAXState', binding);
        const reads = createMacReadState();
        deliver(reads, read);
        const radios = read.text.split('\n').filter(line => /radio button.*The app feels fast/.test(line))
          .map(line => Number(line.trim().split(' ')[0]));
        assert.equal(radios.length, 5);
        async function click(map, number) {
          const args = { ...binding, readId: map.readId, args: [number] };
          const done = assertCurrent(reads, 'click', args, cell);
          const personToken = (await client.request('personState', binding)).token;
          await client.request('click', { ...args, personToken });
          done();
        }
        await click(read, radios[0]);
        await click(read, radios[1]);
        await client.request('fixtureRerender');
        const rerendered = await client.request('getAXState', binding);
        assert.equal(rerendered.truncated, false);
        reads.read(rerendered);
        assert.equal((await client.request('fixtureState')).pointerPosts, 4);
        const fresh = await client.request('getAXState', binding);
        const snapshot = reads.read(fresh);
        const shown = reads.projectReply(fresh, snapshot);
        reads.prepareDisplay([{ type: 'text', text: shown.text }], [snapshot]).commit();
        // The fixture renamed the question. Its old row numbers are retired.
        const current = shown.text.split('\n').filter(line => /radio button.*The app feels fast/.test(line))
          .map(line => Number(line.trim().split(' ')[0]));
        assert.equal(current.length, 5);
        for (const radio of current.slice(2)) await click(fresh, radio);
        assert.equal((await client.request('fixtureState')).pointerPosts, 10);
      }, { change(data) {
        data.rerenderedTrees = structuredClone(data.trees);
        const [question] = locate(data.rerenderedTrees[7], n => n.AXTitle === 'The app feels fast');
        question.AXTitle = 'The app now loads without delay';
      } });
    });
    await t.test('kills binding capture on an aliased read', async () => {
      await withClient('firefox-survey', undefined, async client => {
        const read = await client.request('getAXState', { ...binding, bindWitness: true });
        assert.equal(read.truncated, false);
        assert.equal(read.bindCapture, true);
        assert.equal((await client.request('fixtureAliasMap')).binding, true);
      }, { mutant: 'seed-aliases' });
    });
  });

test('GRR1 checkout-link policy continues to distinguish a number and its point', async t => {
  const text = await readFile(new URL('./fixtures/gtr2b-cart.txt', import.meta.url), 'utf8');
  const link = rowNumber({ text }, /^\d+ link Go to checkout/);
  const page = text.replace(/(link Go to checkout), URL: (.*)/, '$1, Value: $2, URL: $2');
  const payment = { setting: 'requested' };
  assert.equal(enginePayment('click', [link], page, payment), undefined);
  const verifyPoint = decide => assert.equal(decide('click', [[15, 15]], page, payment)?.why, 'point');
  verifyPoint(enginePayment);
  const { enginePayment: exemptPoint } = await mutatedSource('../plugins/sleight/lib/payment-gate.mjs',
    'if (point || unresolved) gated = paymentPage || modalPayment || page.some(authorizes);',
    'if (point || unresolved) gated = !page.some(row => linkFacts(row)) && (paymentPage || modalPayment || page.some(authorizes));');
  assert.throws(() => verifyPoint(exemptPoint), { code: 'ERR_ASSERTION' });

  // Drive the same policy through the relay. No yes fits a bare point, so no card opens and the refusal names the link.
  const relay = await relayFixture(t);
  let number = 0;
  const relayPage = text.replace(/^Window:.*$/m, 'Window: "Draft", App: TextEdit.')
    .replace(/^0 standard window .*$/m, '0 standard window Draft')
    // The fixture omits the browser chrome. Rebase the remaining rows to
    // satisfy the relay's contiguous numbering contract for delivered reads.
    .replace(/^(\t*)\d+ /gm, (_row, indent) => indent + number++ + ' ');
  const relayLink = rowNumber({ text: relayPage }, /^\d+ link Go to checkout/);
  relay.setText(relayPage);
  await relay.acquire();
  relay.nextCell();
  const read = relay.snapshots.at(-1);
  const action = { window: read.window, readId: read.readId, text: relayPage, before: relayPage,
    cell: relay.context().cell, method: 'click', complete: true, inspectOnly: true };
  const numbered = await relay.runtimePolicy.beforeAction({ ...action, args: [relayLink], numbered: relayLink });
  assert.match(numbered.checkout?.url, /\/checkout\/address$/);
  await assert.rejects(relay.runtimePolicy.beforeAction({ ...action, args: [[15, 15]] }), error => {
    assert.equal(error.code, 'PAYMENT_REQUIRED');
    assert.equal(error.delivery, 'not-sent');
    assert.ok(error.message.endsWith('click numbered element ' + relayLink + '.'), error.message);
    return true;
  });
  assert.equal(relay.cards.length, 0);
  assert.equal(relay.actions().length, 0);
});
