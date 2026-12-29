import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { replayCart } from '../bench/release-ab/v200/handoff-cart.mjs';
import { main, pages } from '../bench/release-ab/v200/driver-probe.mjs';

const window = { windowId: '7', pid: 42, identityVerified: true, processStart: '1.2', bundleId: 'org.mozilla.firefox' };
const display = (suffix, heading, choice = '') => '0 standard window Demo\n\t29 web area URL: ' +
  pages.handoff + suffix + '\n\t\t40 heading ' + heading + ', Value: 1\n' + (choice && '\t\t' + choice);
const trees = [
  display('', 'Mugs', '52 link Fjord mug, URL: ' + pages.handoff + 'product/fjord'),
  display('product/fjord', 'Fjord mug', '56 button Add to cart'),
  await readFile(new URL('./fixtures/gtr2b-cart.txt', import.meta.url), 'utf8'),
  display('checkout/address', 'Checkout: delivery address', '67 button Continue'),
  display('checkout/signin', 'Sign in to continue'),
];
function fixture(fault, delayed = true) {
  const sample = { steps: [], done: false }, posted = [], waits = [];
  const events = [{ kind: 'action', path: '/shop/cart/add', detail: 'fjord' },
    { kind: 'action', path: '/shop/checkout/address', detail: 'saved' }, { kind: 'view', path: '/shop/checkout/signin' }];
  let index = 0;
  const js = async code => {
    const click = /click\((\d+)\)/.exec(code);
    if (click) { posted.push(Number(click[1])); index++; }
    const later = code.includes('disableDiffing');
    let text = trees[index];
    if (index === 2 && later && fault === 'change') text = text.replace('Fjord mug', 'Other mug');
    if (index === 2 && fault === 'url') text = text.replace('checkout/address', 'checkout/order');
    if (index === 1 && fault === 'disabled') text = text.replace('button Add', 'button (disabled) Add');
    const nativeSettle = { reason: 'navigation-ready', settled: true, digestComplete: true, elapsedMs: 220, capMs: 5000 };
    if (index === 2 && ['cap', 'busy-cap'].includes(fault)) nativeSettle.reason = fault;
    if (index === 2 && fault === 'late') nativeSettle.elapsedMs = 5000;
    if (index === 2 && fault === 'unsettled') nativeSettle.settled = false;
    const action = { method: 'click', postReads: [{ nativeSettle }] };
    const result = { content: [{ type: 'text', text }], _meta: { 'codex/toolSurface': { window } },
      timing: { actions: click ? [action] : [] } };
    const wire = [{ method: 'getAXState', answer: { text, truncated: false } }];
    if (click) wire.unshift({ method: 'click', answer: { delivery: index === 2 && fault === 'unknown' ? 'unknown' : 'sent-unverified' } });
    if (index === 2 && fault === 'window') result._meta['codex/toolSurface'].window = { ...window, processStart: '2' };
    return { result, wire, ms: 600 };
  };
  const readLog = () => fault === 'duplicate' ? [...events, events[0]] : fault === 'absent' ? events.slice(1) :
    fault === 'guest' ? [...events, { kind: 'action', path: '/shop/checkout/guest' }] : events;
  return { sample, posted, waits, run: () => replayCart({ js, sample, delayed, window, wait: ms => waits.push(ms),
    check() {}, readLog }) };
}
for (const delayed of [true, false]) test('four clicks stop on sign-in, delayed=' + delayed, async () => {
  const mode = delayed ? '--cart-delayed' : '--cart-replay';
  await main(['--dry-run', mode], output => assert.ok(output.includes('firefox-handoff-' + mode.slice(2))), () => assert.fail());
  const f = fixture(null, delayed);
  await f.run();
  assert.deepEqual(f.posted, [52, 56, 61, 67]);
  assert.deepEqual(f.waits, delayed ? [1491, 5000, 1514, 5000, 1054, 1899] : [1491, 1514, 1054, 1899]);
  assert.equal(f.sample.done, true);
  assert.equal(f.sample.ms, 2400);
  assert.equal(f.sample.steps.filter(step => step.matched).length, delayed ? 2 : 0);
  assert.ok(!JSON.stringify(f.sample).includes('Fjord'));
});
for (const fault of ['cap', 'busy-cap', 'late', 'unsettled', 'unknown', 'window', 'url', 'change', 'disabled',
  'duplicate', 'absent', 'guest']) test('stop on ' + fault, async () => {
  const f = fixture(fault);
  await assert.rejects(f.run, { code: /^CART_/ });
  assert.equal(f.sample.done, false);
  assert.deepEqual(f.posted, ['duplicate', 'absent', 'guest'].includes(fault) ? [52, 56, 61, 67] :
    fault === 'disabled' ? [52] : [52, 56]);
});
