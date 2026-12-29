// window2: keys sent through window A can go to a window N that the last input opened. The helper shows N to the parent before
// the first key (tests/window1-aim.test.mjs), under A's window ID. Here the real mac-safety and relay judge that read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/runtime-helper-inspection.mjs';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const CHROME = { title: 'New', app: 'Google Chrome', bundleId: 'com.google.Chrome' }, EDITOR = { title: 'Draft', app: 'TextEdit', bundleId: 'com.apple.TextEdit' };
const bar = (value, focused = true) => `Window: "New", App: Google Chrome.\n0 standard window New\n\t1 toolbar\n\t\t2 text field (${focused ? 'focused, ' : ''}settable) Address and search bar, Value: ${value}`;
const inBar = value => `\nThe focused UI element is 2 text field (focused, settable) Address and search bar, Value: ${value}`;
const article = bar('news.test', false) + '\n\t3 web area News, URL: https://news.test/\n\t\t4 link (focused) Checkout\nThe focused UI element is 4 link (focused) Checkout';
const page = rows => bar('shop.test', false) + '\n\t3 web area Shop, URL: https://shop.test/pay\n' + rows;
const pay = page('\t\t4 text Total $49.00\n\t\t5 button (focused) Pay now\nThe focused UI element is 5 button (focused) Pay now');
const password = page('\t\t4 secure text field (focused, settable) Password\nThe focused UI element is 4 secure text field (focused, settable) Password');
const editor = (title, value) => `Window: "${title}", App: TextEdit.\n0 standard window ${title}\n\t1 text entry area (focused, settable) Value: ${value}\nThe focused UI element is 1 text entry area (focused, settable) Value: ${value}`;

// One key through A, whose read is `named`. The helper shows `receiver` before it would send.
async function send(t, window, named, receiver, method, text) {
  let sent = 0, reads = 0;
  const h = await fixture(t, { window, relayOptions: { clientHost: 'Claude Code', webBrowser: id => id === 'com.google.Chrome' },
    async request(name, _params, { window }, control) {
      if (name === 'getAXState') return { window: structuredClone(window), text: named, truncated: false, readId: ++reads };
      if (!DRIVER_ACTION_METHODS.includes(name)) return;
      await control.beforeInput({ window: structuredClone(window), truncated: false, ...receiver, readId: ++reads });
      sent++; return { window: structuredClone(window), readId: reads, delivery: 'sent-unverified', keysFollowed: true };
    } });
  const error = await h.safety.request(method, h.params([text], { readId: reads }), h.context()).then(() => undefined, error => error);
  return { code: error?.code, answer: error?.paymentAnswer, delivery: error?.delivery, cards: h.cards.length, sent };
}
const free = { code: undefined, answer: undefined, delivery: undefined, cards: 0, sent: 1 };

test('a page in the new window that asks for a payment gets no key, and no card opens on the old window', async t => {
  for (const [method, text] of [['pressKey', 'Return'], ['pressKey', 'KP_Enter'], ['pressKey', 'Space'], ['typeText', '\n']])
    assert.deepEqual(await send(t, CHROME, article, { text: pay }, method, text), { code: 'PAYMENT_REQUIRED', answer: 'changed', delivery: 'not-sent', cards: 0, sent: 0 }, JSON.stringify(text));
});

test('a focused password field in the new window gets no text', async t => {
  for (const [method, text] of [['typeText', 'draft'], ['pressKey', 'a']]) {
    const { code, sent } = await send(t, CHROME, article, { text: password }, method, text); assert.deepEqual([code, sent], ['SECURE_FIELD', 0], method);
  }
});

test('Command-N in Chrome, then an address and Return, goes through, with the new page there or still missing', async t => {
  const missing = { truncated: true, receipt: { truncationReason: 'page-missing' } }, empty = '\n\t3 web area New Tab, URL: chrome://newtab/';
  for (const [method, text, value] of [['typeText', 'shop.test', ''], ['pressKey', 'Return', 'shop.test'], ['typeText', 'shop.test\n', '']])
    for (const receiver of [{ text: bar(value) + inBar(value), ...missing }, { text: bar(value) + empty + inBar(value) }])
      assert.deepEqual(await send(t, CHROME, article, receiver, method, text), free, JSON.stringify([text, receiver]));
});

test('Command-N in TextEdit, then text with line breaks, goes through', async t => {
  for (const [method, text] of [['typeText', 'Dear all,\n\nthe total is $49.00.\n'], ['pressKey', 'Return'], ['typeText', ' ']])
    assert.deepEqual(await send(t, EDITOR, editor('Draft', 'old text'), { text: editor('Untitled', '') }, method, text), free, JSON.stringify(text));
});
