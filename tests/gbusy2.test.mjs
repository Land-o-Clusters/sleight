import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { main } from '../bench/release-ab/v200/driver-probe.mjs';

test('the separate diagnostic plan runs six handoff settles and imports no live code on dry run', async () => {
  const output = [];
  await main(['--dry-run', '--handoff-diagnostics'], line => output.push(line), () => assert.fail('live import'));
  assert.match(output.join('\n'), /6 samples/);
  assert.match(output.join('\n'), /firefox-handoff-settle × 6/);
  assert.doesNotMatch(output.join('\n'), /firefox-open|safari-|textedit-/);
});

test('the browser witness needs the heading and an enabled, rendered Add to cart button', async () => {
  const { handoffWitnessScript } = await import('../bench/release-ab/v200/handoff-witness.mjs');
  const box = { width: 10, height: 10 };
  const heading = { textContent: 'Fjord mug', getBoundingClientRect: () => box };
  const button = { textContent: 'Add to cart', disabled: true, getBoundingClientRect: () => box };
  const selectors = new Map([['main h1', heading], ['form.buybar button', button]]);
  const frames = [], messages = [];
  runInNewContext(handoffWitnessScript('/witness/123'), {
    document: { querySelector: selector => selectors.get(selector) },
    requestAnimationFrame: callback => frames.push(callback),
    getComputedStyle: () => ({ visibility: 'visible' }),
    performance: { timeOrigin: 1000, now: () => 12 },
    fetch: (...args) => { messages.push(args); return Promise.resolve(); },
  });
  frames.shift()();
  assert.equal(messages.length, 0);
  button.disabled = false;
  selectors.delete('main h1');
  frames.shift()();
  assert.equal(messages.length, 0);
  selectors.set('main h1', heading);
  frames.shift()();
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], '/witness/123');
  assert.equal(messages[0][1].body, '1012');
});
