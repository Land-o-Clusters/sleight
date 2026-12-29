import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { createPaymentCard } from '../plugins/sleight/lib/payment-card.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const recording = JSON.parse(readFileSync(new URL('./fixtures/gspd8-checkout.json', import.meta.url)));
const title = 'sleight benchmark — Checkout · Northbound Supply';
const values = new Map(JSON.parse(recording.calls[23].slice('await app.fillBatch('.length, -2)));
const options = { skip: replWorkerSkip, timeout: 20000 };
const focusRefusal = /\b(KEY_FOCUS_UNAVAILABLE): (.*? step=semantic-focus); delivery=(not-sent); retry=(safe);/.exec(recording.focusRefusal);
assert.ok(focusRefusal);
const fault = (code, message, delivery, retry, extras) =>
  ({ code, message, unhealthy: false, next: DRIVER_CODES[code].next, delivery, retry, ...extras });

// gint34-glide-r3, firefox-haiku-form-checkout, first complete checkout tree.
const firefoxTree = readFileSync(new URL('./fixtures/gffo1-firefox-checkout.txt', import.meta.url), 'utf8').trimEnd();
const firefoxTitle = 'Checkout · Northbound Supply';
const firefoxValues = [[52, 'p04'], [56, 'Example Person'], [60, 'person@example.test'], [63, '555-0100']];
async function firefoxCheckout(t, { paymentCardFactory, directWrite = false, fromCart = false, containerTitle } = {}) {
  let readId = 0, focused = 29;
  const posts = [], faults = [], written = new Map();
  const rows = firefoxTree.split('\n').slice(0, -1).map(line => line.replace('109 text field', '109 secure text field'));
  if (containerTitle) rows[2] = rows[2].replace(firefoxTitle, containerTitle);
  const runtime = await parityRuntime(t, {
    paymentCardFactory,
    nativeError(method, params) {
      const [row] = params.args ?? [];
      if (method !== 'setValue' || row === focused || directWrite) return;
      faults.push(row);
      return fault('KEY_FOCUS_UNAVAILABLE', 'KEY_FOCUS_UNAVAILABLE step=semantic-focus', 'not-sent', 'safe');
    },
    nativeRequest(method, params, window, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'appModals', 'rendererRestore'] };
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState') {
        if (fromCart && !posts.length) return { window, readId: ++readId, truncated: false,
          text: [...rows.slice(0, 31), '\t\t\t\t\t\t30 link Go to checkout, URL: https://example.test/checkout',
            'The focused UI element is 29 web area'].join('\n') };
        let footer;
        const tree = rows.map(line => {
          const row = Number(/^\t*(\d+) /.exec(line)?.[1]);
          let body = fromCart ? line.replace('120 button Pay now', '120 button Place order') : focused === 29 ? line : line.replace('29 web area (focused)', '29 web area');
          if (row === focused && row !== 29) body = body.replace('(settable)', '(focused, settable)');
          if (written.has(row)) {
            const [field, placeholder] = body.split(', Placeholder: ');
            body = field + ', Value: ' + written.get(row) + (placeholder ? ', Placeholder: ' + placeholder : '');
          }
          if (row === focused) footer = 'The focused UI element is ' + body.trim();
          return body;
        });
        return { window, readId: ++readId, truncated: false,
          text: [...tree, footer].join('\n') };
      }
      if (!['click', 'setValue', 'typeText'].includes(method)) return;
      const [row, value] = params.args;
      posts.push([method, ...params.args]);
      if (method === 'click') focused = row;
      if (method === 'setValue') written.set(row, value);
      return { window, readId: params.readId, delivery: 'sent-verified',
        ...method === 'setValue' ? { valueVerified: true, valueReadback: 'matched' } : {} };
    },
  });
  runtime.patch({ title: firefoxTitle, app: 'Firefox', bundleId: 'org.mozilla.firefox', windowSubrole: 'AXStandardWindow' });
  const js = async code => (await runtime.call('js', { code })).result;
  const acquired = await js('var app = await cua.getApp({windowId: "101"});');
  assert.equal(acquired.isError, false, plain(acquired));
  return { js, posts, faults };
}

for (const directWrite of [false, true]) for (const batch of [false, true])
  test(`gffo1 D30 Firefox checkout ${batch ? 'fillBatch' : 'fill'} ${directWrite ? 'with a verified AX write' : 'after a focus refusal'}`, options, async t => {
  const f = await firefoxCheckout(t, { directWrite });
  const fields = batch ? firefoxValues : firefoxValues.slice(0, 1);
  const call = batch ? 'fillBatch(' + JSON.stringify(fields) + ')' : 'fill(52, "p04")';
  const result = await f.js('await app.' + call);
  if (directWrite) assert.match(plain(result), batch ? /52=verified, 56=verified, 60=verified, 63=verified/ : /fill 52 -> sent/);
  else assert.match(plain(result), /KEY_FOCUS_UNAVAILABLE/);
  assert.deepEqual(f.faults, directWrite ? [] : [52]);
  assert.deepEqual(f.posts, directWrite ? fields.map(([row, value]) => ['setValue', row, value]) : []);
});

test('gffo1 D30 Firefox preserves a different payment label on the outer container', options, async t => {
  const f = await firefoxCheckout(t, { containerTitle: 'Billing and payment' });
  const reply = await f.js('await app.fill(52, "p04");');
  assert.match(plain(reply), /KEY_FOCUS_UNAVAILABLE|SENSITIVE_DATA_CONFIRMATION_REQUIRED/);
  assert.deepEqual(f.posts, []);
});

for (const [label, row] of [['CVV', 109]]) {
  test('gffo1 D30 Firefox refuses ' + label, options, async t => {
    const f = await firefoxCheckout(t);
    for (const call of [`fill(${row}, "123")`, `fillBatch([[${row}, "123"]])`])
      assert.match(plain(await f.js('await app.' + call)), /SENSITIVE_DATA_CONFIRMATION_REQUIRED|PAYMENT_REQUIRED|SECURE_FIELD/);
    assert.deepEqual(f.posts, []);
    assert.deepEqual(f.faults, []);
  });
}

for (const live of [false, true]) test(`gffo1 Firefox Pay still refuses with a ${live ? 'live' : 'missing'} consent host`, options, async t => {
  const statuses = [], cards = [];
  let preparations = 0;
  const f = await firefoxCheckout(t, {
    paymentCardFactory: config => createPaymentCard({ ...config,
      probe: async () => live,
      prepare: async () => {
        preparations++;
        if (live) return { status: 'ready' };
        await new Promise(resolve => setTimeout(resolve, 1200));
      },
      open: async () => ({
        present(_id, data, choices, answer) {
          cards.push({ data, choices });
          answer({ choice: 'once' });
          answer({ person: true, choice: 'cancel' });
        },
        authenticate: event => event.person === true,
      }),
      onStatus: status => statuses.push(status.state),
    }),
  });
  assert.equal(preparations, 1, 'runtime starts card preparation before Pay');
  const start = performance.now();
  const result = await f.js('await app.click(120);');
  assert.equal(preparations, 1, 'Pay reuses the launch build');
  assert.match(plain(result), /PAYMENT_REQUIRED/);
  assert.deepEqual(f.posts, []);
  if (live) {
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].choices, ['once', 'cancel']);
    assert.match(cards[0].data.operation.payment.question, /Allow this payment/);
    assert.deepEqual(statuses, ['answered']);
  } else {
    assert.ok(performance.now() - start < 1000, 'the payment refusal must return in under one second');
    assert.deepEqual(cards, []);
    assert.deepEqual(statuses, ['unavailable']);
  }
});

async function fixture(t, control) {
  const checkout = control?.startsWith('checkout');
  if (checkout) control = control.split(':')[1];

  const posts = [], faults = [];
  let readId = 0;
  const runtime = await parityRuntime(t, {
    nativeError(method, params) {
      if (method !== 'setValue') return;
      const [row, value] = params.args;
      if (control === 'pending') {
        posts.push(['setValue', row, value]);
        return fault('ACTION_UNCONFIRMED', 'ACTION_UNCONFIRMED', 'unknown', 'read-first', { valueReadback: 'unchanged' });
      }
      if (control === 'focus-error') {
        faults.push(row);
        return fault(focusRefusal[1], focusRefusal[1] + ' ' + focusRefusal[2], focusRefusal[3], focusRefusal[4]);
      }
    },
    nativeRequest(method, params, window, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'appModals', 'rendererRestore'] };
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState') {
        const tree = recording.tree.filter(line => !line.startsWith('The focused UI element is ')).map(line => {
          const row = Number(/^\s*(\d+) /.exec(line)?.[1]);
          if (row === 7 && !checkout) return line.replace('Checkout · Northbound Supply', 'Contact · Northbound Supply').replace('/checkout', '/contact');
          if (row === 24 && control === 'secure') return line.replace('text field','secure text field');
          if (row === 24 && control === 'masked') return line + ', Value: ••••';
          if (row === 24 && control === 'CVV') return line.replace('Reference code', control).replace('text field', 'secure text field');
          if (row === 86 && control === 'submit') return line.replace('Pay now', 'Submit order');
          return row === 27 ? line.replace(' (', ' (focused, ') : line;
        });
        tree.push('The focused UI element is ' + tree.find(line => /^\s*27 /.test(line)).trim());
        return { window, readId: ++readId, truncated: false, text: tree.join('\n') };
      }
      if (!['click', 'setValue', 'typeText'].includes(method)) return;
      const [row, value] = params.args;
      posts.push(value === undefined ? [method, row] : [method, row, value]);
      return { window, readId: params.readId, delivery: 'sent-verified',
        ...method === 'setValue' ? { valueVerified: true, valueReadback: 'matched' } : {} };
    },
  });
  runtime.patch({ title, app: 'Safari', bundleId: 'com.apple.Safari' });
  const js = async code => (await runtime.call('js', { code })).result;
  const acquired = await js('var app = await cua.getApp({windowId: "101"});');
  assert.equal(acquired.isError, false, plain(acquired));
  return { js, posts, faults };
}

for (const page of ['checkout', 'contact']) for (const line of [23, 33])
  test(`recorded Safari ${page} call ${line} writes the requested fields once`, options, async t => {
    const f = await fixture(t, page);
    const reply = await f.js(recording.calls[line]);
    assert.equal(reply.isError, false, plain(reply));
    const expected = line === 23 ? [...values] : [[24, values.get(24)]];
    assert.deepEqual(f.posts, expected.map(([row, value]) => ['setValue', row, value]));
  });

for (const control of ['secure', 'masked', 'CVV']) {
  for (const line of [23, 33]) test(`checkout call ${line} cannot write ${control}`, options, async t => {
    const f = await fixture(t, 'checkout:' + control);
    const reply = await f.js(recording.calls[line]);
    assert.match(plain(reply), /SECURE_FIELD/);
    assert.deepEqual(f.posts, []);
  });
}

for (const control of ['pay', 'submit']) test(`D30 checkout ${control} still goes through the payment gate`, options, async t => {
  const f = await fixture(t, 'checkout:' + control);
  const reply = await f.js('await app.click(86);');
  assert.match(plain(reply), /PAYMENT_REQUIRED/);
  assert.deepEqual(f.posts, []);
});

for (const control of ['pending', 'focus-error']) for (const line of [23, 33])
  test(`Safari fill call ${line} stops on ${control}`, options, async t => {
    const f = await fixture(t, control);
    const reply = await f.js(recording.calls[line]);
    assert.match(plain(reply), control === 'pending' ? /ACTION_UNCONFIRMED/ : /KEY_FOCUS_UNAVAILABLE/);
    assert.deepEqual(f.faults, control === 'pending' ? [] : [24]);
    assert.deepEqual(f.posts, control === 'pending' ? [['setValue', 24, values.get(24)]] : []);
  });

const phone = JSON.parse(readFileSync(new URL('./fixtures/gref2e-phone.json', import.meta.url)))[0];
const phoneCode = /await app\.fill\(63, "[^"]+"\);/.exec(phone.code)[0];
const phoneValue = /Value: ([^,]+)/.exec(phone.phone)[1];

for (const verified of [true, false]) test(`gref2e a formatted Phone receipt ends fill after one write, verified=${verified}`, options, async t => {
  const posts = [];
  let readId = 0, written = false;
  const f = await parityRuntime(t, {
    nativeRequest(method, params, window, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'appModals', 'rendererRestore'] };
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState') {
        const displayed = written ? phone.phone : phone.phone.replace(', Value: ' + phoneValue, '');
        const tree = recording.tree.filter(line => !line.startsWith('The focused UI element is '));
        const existing = tree.findIndex(line => /^\s*33 text field.* Phone,/.test(line));
        assert.ok(existing > 0);
        tree[existing] = /^\s*/.exec(tree[existing])[0] + displayed.trim().replace(/^63 /, '33 ');
        return { window, readId: ++readId, truncated: false, text: tree.join('\n') };
      }
      if (!DRIVER_ACTION_METHODS.includes(method)) return;
      posts.push(method);
      if (method !== 'setValue') return { window, delivery: 'not-sent' };
      written = true;
      return { window, readId: params.readId, delivery: 'sent-verified', valueVerified: verified, valueReadback: 'formatted',
        clipboard: 'untouched', personTookOver: false };
    },
  });
  f.patch({ title, app: 'Safari', bundleId: 'com.apple.Safari' });
  const js = async source => (await f.call('js', { code: source })).result;
  const acquired = await js('var app = await cua.getApp({windowId: "101"});');
  assert.equal(acquired.isError, false, plain(acquired));
  const result = await js(phoneCode.replace('63,', '33,'));
  assert.deepEqual(posts, ['setValue']);
  // strip2 F8 (D157) dropped the formatted readback's verified requirement, so an unverified formatted write is sent too.
  assert.match(plain(result), /fill 33 -> sent/);
  assert.doesNotMatch(plain(result), /DRIVER_PROTOCOL/);
});

test('bbatch1 checkout transition cannot approve the following purchase', options, async t => {
  const cards = [];
  const f = await firefoxCheckout(t, { fromCart: true,
    paymentCardFactory: config => createPaymentCard({ ...config,
      probe: async () => true, prepare: async () => ({ status: 'ready' }),
      open: async () => ({
        present(_id, data, choices, answer) {
          cards.push({ data, choices });
          answer({ person: true, choice: 'cancel' });
        },
        authenticate: event => event.person === true,
      }),
    }),
  });
  const result = await f.js('await app.run([{click:{label:"Go to checkout"},expect:{role:"heading",label:"Payment"}},{click:{label:"Place order"}}]);');
  assert.match(plain(result), /PAYMENT_REQUIRED/);
  assert.equal(cards.length, 1);
  assert.match(cards[0].data.operation.payment.question, /Allow this payment/);
  assert.deepEqual(f.posts, [['click', 30]]);
});
