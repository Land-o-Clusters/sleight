import test from 'node:test';
import assert from 'node:assert/strict';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';
import { readFileSync } from 'node:fs';

const options = { skip: replWorkerSkip, timeout: 18000 };
const labels = ['Authorize payment of $49.00', 'I authorize this charge', 'Pay now', 'Confirm purchase'];
const sensitive = ['Card number', 'Credit card', 'Social security number', 'SSN', 'Bank account number', 'Routing number'];
const existing = 'gpay-fixture-old-19401', replacement = 'gpay-fixture-new-19402';
const header = 'Window: "Fixture checkout", App: Firefox.\n0 standard window Fixture checkout\n\t1 HTML content Fixture, URL: https://checkout.example.test/form';
const body = (target, priced) => header + '\n\t\t2 text field (settable) Comments, Value: ordinary-value\n\t\t3 ' +
  target + '\n\t\t4 text ' + (priced ? 'Order total $49.00' : 'Checkout details');

async function fixture(t, { target, priced = false, autofill, relabel = false, remove = false, unverified = false, note = false, cardChoice, focused = false,
  extra = '', initialFocus = focused ? 3 : undefined, metadataTitle, receiver, reuseReads = false, preceding = '', policy, projectTree }) {
  let readId = 0, focus = initialFocus, value, checked = false, comments = 'ordinary-value', attached, liveTree;
  const title = 'Fixture checkout';
  const asks = [], inputs = [];
  const bundleId = 'org.mozilla.firefox';
  const f = await parityRuntime(t, {
    policy,
    fieldReceiver: receiver && ((method, params) => {
      const sample = receiver(inputs.length, method, params);
      return { sameReceiver: true, ...sample.kind === 'field' ? { ancestorLabels: [], precedingLabels: [] } : {}, ...sample };
    }),
    paymentCardFactory: () => ({ ask: async detail => { asks.push(detail); return asks.length === 1 ? cardChoice : undefined; }, close() {} }),
    nativeRequest(method, params, window, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'appModals', 'rendererRestore'] };
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'resolveApp') return {
        app: { id: bundleId, name: 'Firefox', pid: window.pid, processStart: window.processStart, path: '/Applications/Firefox.app' },
        windows: [window],
      };
      const tree = () => {
        if (liveTree !== undefined) return liveTree;
        let row = typeof target === 'function' ? target(value, checked, focus) : target;
        if (relabel && inputs.length) row = row.replace('Card number', 'Comments');
        let text = body(row, priced).replace('ordinary-value', comments) + extra;
        const precedingLabel = typeof preceding === 'function' ? preceding(inputs.length) : preceding;
        if (precedingLabel) text = text.replace(/^\t\t2 .*$/m, '\t\t2 text ' + precedingLabel);
        if (remove && inputs.length) {
          text = text.split('\n').filter(line => !/^\t\t3 /.test(line)).join('\n').replace('\t\t4 ', '\t\t3 ');
          return text;
        }
        if (focus === 2) {
          const comments = text.split('\n').find(line => line.startsWith('\t\t2 ')).trim().replace('(settable)', '(focused, settable)');
          text = text.replace(/^\t\t2 .*$/m, '\t\t' + comments) + '\nThe focused UI element is ' + comments;
        }
        if (focus === 3) text += '\nThe focused UI element is 3 ' + row;
        return projectTree?.(text, inputs.length) ?? text;
      };
      if (method === 'getAXState') return {
        window: inputs.length && metadataTitle ? { ...window, title: metadataTitle } : window,
        ...reuseReads && params.reuseIfUnchanged === readId && readId > 0
          ? { readId, reused: true } : { readId: ++readId },
        truncated: false, text: inputs.length && metadataTitle ? tree().replaceAll(title, metadataTitle) : tree(),
      };
      if (method === 'getAXStateAndScreenshot') return { window, readId: ++readId, truncated: false, text: tree(),
        screenshot: { data: 'Zml4dHVyZQ==', mimeType: 'image/png' }, coordinateReadId: readId };
      if (!DRIVER_ACTION_METHODS.includes(method)) return;
      inputs.push([method, ...params.args]);
      if (method === 'click') {
        focus = params.args[0];
        if (focus === 3) {
          checked = true;
          if (autofill) value = replacement;
        }
      } else if (method === 'setValue') {
        focus = params.args[0];
        if (focus === 3) value = params.args[1];
        else comments = params.args[1];
      } else if (method === 'typeText') {
        if (focus === 3) value = params.args[0];
        if (focus === 2) comments = params.args[0];
      }
      if (note) attached = { newWindows: [{ windowId: '102', title: typeof note === 'string' ? note : replacement }] };
      return { window, readId: params.readId, delivery: unverified ? 'sent-unverified' : 'sent-verified',
        ...method === 'setValue' ? { valueVerified: true, valueReadback: 'matched' } : {},
        ...method === 'typeText' ? { charactersDelivered: params.args[0].length } : {}, ...attached };
    },
  });
  f.patch({ title, app: 'Firefox', bundleId });
  const js = async code => (await f.call('js', { code })).result;
  const acquired = await js('var app = await cua.getApp("Firefox");');
  assert.equal(acquired.isError, false, plain(acquired));
  return { js, inputs, asks, calls: f.calls, patch: f.patch, showTree: text => { liveTree = text; } };
}

const ownChoice = (role, label, description) => role + (description ? ' Description: ' : ' ') + label +
  (role === 'checkbox' ? ', Value: 0' : '');
const field = (role, label, settable = true) => (value, _, focus) =>
  role + (settable ? (focus === 3 ? ' (focused, settable)' : ' (settable)') : (focus === 3 ? ' (focused)' : '')) +
  ' ' + label + ', Value: ' + (value ?? existing);
const noSecret = result => {
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(existing), 'existing classified value was returned');
  assert.ok(!serialized.includes(replacement), 'replacement classified value was returned');
};

const textWrites = [
  ['raw setValue', `app.setValue(3, "${replacement}")`, 'setValue'],
  ['raw typeText', `app.typeText("${replacement}")`, 'typeText'],
  ['raw type alias', `app.type("${replacement}")`, 'typeText'],
  ['raw pressKey text', 'app.pressKey("shift+7")', 'pressKey'],
  ['raw pressKey Space', 'app.pressKey("Space")', 'pressKey'],
  ['raw pressKey keypad', 'app.pressKey("KP_7")', 'pressKey'],
  ['raw paste', `app.paste("${replacement}")`, 'paste'],
];

for (const [name, call, method] of textWrites) {
  test(`GPAY3 ordinary field sends ${name}`, options, async t => {
    const role = 'text field';
    const ordinary = await fixture(t, { target: field(role, 'Comments'), focused: true });
    const reply = await ordinary.js(`await ${call};`);
    if (method === 'paste') {
      assert.match(plain(reply), /Glide doesn't paste\./);
      assert.deepEqual(ordinary.inputs, []);
    } else {
      assert.equal(reply.isError, false, plain(reply));
      assert.equal(ordinary.inputs[0]?.[0], method);
    }
  });
}

test('GPAY3 B non-text navigation still reaches the wire', options, async t => {
  const f = await fixture(t, { focused: true, target: field('text field', 'Card number') });
  const reply = await f.js('await app.pressKey("Tab");');
  assert.equal(reply.isError, false, plain(reply));
  assert.deepEqual(f.inputs, [['pressKey', 'Tab']]);
});

for (const expression of ['setValue(2, "new-comments")', 'paste("new-comments")', 'pressKey("7")', 'typeText("new-comments")',
  'selectText(2, "ordinary")', 'doubleClick(2)', 'rightClick(2)', 'hover(2)', 'scroll(2, "down", 1)', 'drag(2, 4)']) {
  test(`GPAY3 C automatic projection after ${expression}`, options, async t => {
    const f = await fixture(t, { target: field('text field', 'Card number'), initialFocus: 2, note: existing });
    const reply = await f.js(`await app.${expression};`);
    const refusal = expression.startsWith('paste(') ? /Glide doesn't paste\./ :
      expression.startsWith('hover(') ? /ACTION_UNSUPPORTED/ : expression.startsWith('drag(') ? /PAYMENT_REQUIRED/ : undefined;
    if (refusal) {
      assert.match(plain(reply), refusal);
      assert.deepEqual(f.inputs, []);
    } else {
      assert.equal(reply.isError, false, plain(reply));
      assert.equal(f.inputs.length, 1);
    }
    assert.match(plain(reply), /SENSITIVE_RESULT_WITHHELD/);
    noSecret(reply);
    if (!refusal) assert.match(plain(reply), /Comments/);
  });
}

for (const value of ['1', '12', '']) {
  test(`GPAY3 C matches whole values and filters captures only for populated fields (${value || 'empty'})`, options, async t => {
    const f = await fixture(t, { target: 'text field (settable) Date of birth' + (value ? ', Value: ' + value : ''), priced: true,
      extra: '\n\t\t5 heading Submit order 1 of 2, Value: 1\n\t\t6 text Order total $112.00\n\t\t7 text https://example.test/12' +
        (value ? '\n\t\t8 text field Other, Value: ' + value : '') });
    const reply = await f.js('await app.click(2); await app.getAXStateAndScreenshot();');
    assert.equal(reply.isError, false, plain(reply));
    assert.equal(reply.content.some(item => item.type === 'image'), !value);
    // Use the automatic result, independently of the explicit capture's read.
    const automatic = await f.js('await app.click(2);');
    const visible = plain(automatic);
    assert.match(visible, /Date of birth|value hidden/);
    if (value) {
      assert.match(visible, /value hidden/);
      assert.doesNotMatch(visible, new RegExp('Other, Value: ' + value + '(?:\\b|$)'));
      assert.match(visible, /Other, Value: \[value hidden\]/);
    }
    assert.match(visible, /Submit order 1 of 2/);
    assert.match(visible, /\$112\.00/);
    assert.match(visible, /https:\/\/example\.test\/12/);
  });
}

test('GPAY3 C removes a whole sensitive value from window metadata', options, async t => {
  const f = await fixture(t, { target: field('text field', 'Card number'), metadataTitle: existing });
  const reply = await f.js('await app.setValue(2, "new-comments");');
  assert.equal(reply.isError, false, plain(reply));
  noSecret(reply);
  assert.match(plain(reply), /SENSITIVE_RESULT_WITHHELD/);
  assert.equal(reply._meta?.['codex/toolSurface']?.window?.title, undefined);
});

const preparatory = [
  'Authorize payment method', 'Authorize payment methods', 'Authorize payment settings', 'Authorize payment options',
  'Confirm payment method', 'Confirm payment methods', 'Confirm payment details', 'Confirm payment options',
  'Confirm purchase history', 'Confirm purchase details', 'Pay now or later', 'Pay now or pay later',
  'Save payment method', 'Review purchase history', 'I intend to purchase later',
  'Confirm payment details.', 'Confirm payment method: saved card', 'Confirm purchase details — review',
  'Authorize payment settings (optional)', 'Confirm payment method – Visa ending in 4242', 'Confirm payment details?',
  'Confirm payment method: •••• 4242', 'Confirm payment method: **** 4242', 'Confirm payment method: xxxx-4242',
  'Confirm payment method: Visa ending 4242',
];
const authorizers = [
  ...labels, 'Pay now with PayPal', 'Pay now with card', 'Pay now →', 'Pay now using Apple Pay',
  'Confirm payment now', 'Confirm payment >', 'Authorize payment →', 'Authorize payment immediately',
  'Confirm purchase using saved card', 'Confirm payment via bank transfer', 'Pay now (secure checkout)',
  'Authorize this purchase with card', 'Authorise the charge online', 'Confirm purchase — final step',
  'Pay now: $49.00', 'Authorize payment for this order', 'Confirm payment and submit',
  'I agree to the terms and authorize payment', 'I authorize you to charge my card', 'Authorize and pay',
  'Confirm payment details and pay', 'Confirm payment method and pay',
  'Confirm purchase details and complete order', 'Authorize payment settings and pay',
  'Confirm payment details & pay', 'Confirm payment details / Pay', 'Confirm payment details — and pay',
  'Confirm payment details, then pay', 'Confirm payment options & pay', 'Confirm purchase details: complete order',
  'Authorize payment settings — then purchase',
  'Do not pay now', 'Why pay now?', 'Confirm payment info', 'Confirm payment information',
  'Confirm payment preferences', 'Confirm payment terms', 'Confirm payment page',
  'Authorize payment limit', 'Authorize payment request', 'Authorize payment link',
  // Preparatory nouns are inert only before known inert words; other tails stop (fail-closed; the first two were
  // preparatory on gpay4).
  'Confirm payment details — review and pay later', 'Confirm payment details & payment settings',
  'Confirm payment details & buy now', 'Confirm payment details & checkout', 'Confirm payment details & submit',
  'Confirm payment details, continue to pay', 'Confirm payment details — review, then pay',
  'Confirm payment details ($49.99)', 'Confirm payment details: 49.99', 'Confirm payment details: €',
  'Confirm payment details: ✅', 'Confirm payment method – Visa ending in 4242 & pay',
  'Confirm payment method – Visa ending in 42424', 'Confirm payment method – Visa ending in 42',
  'Confirm payment method: •••• 4242 $', 'Confirm payment method: •••• 4242 7',
];

test('GPAY3B A recorded checkout authorizer accepts an open-ended payment label', () => {
  const recorded = readFileSync(new URL('./fixtures/gbr3-safari-checkout.txt', import.meta.url), 'utf8');
  const target = /^\t+(\d+) button \(collapsed\) Pay now, Secondary Actions:/m.exec(recorded);
  assert.ok(target, 'the recording includes its Pay now button');
  for (const [label, authorizes] of [['Pay now with card', true], ['Pay now or later', undefined],
    ['Confirm payment details and pay', true], ['Confirm payment details & pay', true], ['Confirm payment details.', undefined]]) {
    const tree = recorded.replace(target[0], target[0].replace('Pay now', label));
    assert.equal(enginePayment('click', [Number(target[1])], tree, {}, 'authorization'), authorizes, label);
  }
});

for (const role of ['button', 'checkbox', 'link']) {
  test(`GPAY3 A own label authorizers and preparatory controls (${role})`, () => {
    for (const label of authorizers) {
      const tree = body(ownChoice(role, label), false);
      assert.ok(enginePayment('click', [3], tree, { setting: 'requested' })?.why, label);
    }
    for (const label of preparatory)
      assert.equal(enginePayment('click', [3], body(ownChoice(role, label), false), { setting: 'requested' }), undefined, label);
  });
}

test('GPAY3 A unpriced authorization link reaches the existing payment card', options, async t => {
  const f = await fixture(t, { target: 'link Description: I agree to the terms and authorize payment, URL: https://checkout.example.test/pay' });
  const reply = await f.js('await app.click(3);');
  assert.match(plain(reply), /PAYMENT_REQUIRED/);
  assert.equal(f.asks.length, 1);
  assert.deepEqual(f.inputs, []);
});

for (const role of ['checkbox', 'button']) {
  for (const [index, label] of labels.entries()) {
    for (const priced of [false, true]) {
      test(`A click ${role} ${label} ${priced ? 'priced' : 'unpriced'}`, options, async t => {
        const f = await fixture(t, { target: ownChoice(role, label, index % 2 === 1), priced });
        const reply = await f.js('await app.click(3);');
        assert.match(plain(reply), /PAYMENT_REQUIRED/);
        assert.deepEqual(f.inputs, []);
        assert.equal(f.asks.length, 1);
      });
    }
    for (const shape of [[3], [3, 'unused']]) {
      test(`A batch ${role} ${label} arity ${shape.length}`, options, async t => {
        const f = await fixture(t, { target: ownChoice(role, label, index % 2 === 1) });
        const reply = await f.js(`await app.fillBatch([[2, "ordinary-change"], ${JSON.stringify(shape)}]);`);
        assert.match(plain(reply), /PAYMENT_REQUIRED/);
        assert.deepEqual(f.inputs, [['setValue', 2, 'ordinary-change']]);
      });
    }
  }
}

test('A a physical-card allowance posts the exact control once', options, async t => {
  const f = await fixture(t, { target: 'checkbox Pay now, Value: 0', priced: true, cardChoice: 'once' });
  const first = await f.js('await app.click(3);');
  assert.equal(first.isError, false, plain(first));
  assert.deepEqual(f.inputs, [['click', 3]]);
  assert.equal(f.asks.length, 1);
  await f.js('await app.getAXState({disableDiffing: true});');
  const second = await f.js('await app.click(3);');
  assert.match(plain(second), /PAYMENT_REQUIRED/);
  assert.deepEqual(f.inputs, [['click', 3]]);
  assert.equal(f.asks.length, 2);
});

test('A point and focused Space cannot skip a visible unpriced authorizer', () => {
  const tree = body('checkbox Pay now, Value: 0', false) + '\nThe focused UI element is 3 checkbox Pay now, Value: 0';
  const payment = { setting: 'requested' };
  assert.equal(enginePayment('click', [[200, 100]], tree, payment)?.why, 'point');
  assert.equal(enginePayment('pressKey', ['Space'], tree, payment)?.why, 'nocopy');
});

test('A engine decision keeps named payment, one spend, and intent-only controls', () => {
  const tree = body(ownChoice('checkbox', 'Authorize payment of $49.00', false), true);
  const message = { amount: 49, currency: 'USD', display: '$49.00' };
  const payment = { message, setting: 'requested' };
  const allowed = enginePayment('click', [3], tree, payment);
  assert.equal(allowed?.allowed, 'message');
  assert.equal(allowed.payment, true);
  assert.equal(enginePayment('click', [3], tree, { ...payment, spent: allowed })?.why, 'second');
  assert.equal(enginePayment('click', [3], body('checkbox I intend to purchase later, Value: 0', true), payment), undefined);
});

for (const role of ['text field', 'text entry area']) {
  for (const label of sensitive) {
    test(`non-secure ${role} ${label} is writable without exposing its value`, options, async t => {
      const f = await fixture(t, { target: field(role, label) });
      const reply = await f.js(`await app.fill(3, "${replacement}");`);
      assert.equal(reply.isError, false, plain(reply));
      assert.deepEqual(f.inputs, [['setValue', 3, replacement]]);
      noSecret(reply);
    });
    test(`C click ${role} ${label}`, options, async t => {
      const f = await fixture(t, { target: field(role, label) });
      const reply = await f.js('await app.click(3);');
      assert.equal(reply.isError, false, plain(reply));
      assert.deepEqual(f.inputs, [['click', 3]]);
      noSecret(reply);
      assert.match(plain(reply), /SENSITIVE_RESULT_WITHHELD/);
    });
  }
}

for (const variant of [{ autofill: true, note: true }, { autofill: true, relabel: true }, { remove: true }, { autofill: true, unverified: true }]) {
  test(`C click recovery/output ${Object.keys(variant).join(' ')}`, options, async t => {
    const f = await fixture(t, { target: field('text field', 'Card number'), ...variant });
    const result = await f.js('await app.click(3);');
    assert.deepEqual(f.inputs, [['click', 3]]);
    noSecret(result);
    assert.match(plain(result), /SENSITIVE_RESULT_WITHHELD/);
    if (!variant.remove) {
      const explicit = await f.js('await app.getAXState({disableDiffing: true});');
      assert.match(plain(explicit), new RegExp(variant.autofill ? replacement : existing));
    }
  });
}

for (const verb of ['fill', 'fillBatch']) {
  test(`C ${verb} automatic refresh and explicit read on the same form`, options, async t => {
    const f = await fixture(t, { target: field('text field', 'Card number') });
    const code = verb === 'fill' ? 'await app.fill(2, "comment update");' : 'await app.fillBatch([[2, "comment update"]]);';
    const result = await f.js(code);
    assert.deepEqual(f.inputs, [['setValue', 2, 'comment update']]);
    assert.equal(result.isError, false, plain(result));
    noSecret(result);
    assert.match(plain(result), /SENSITIVE_RESULT_WITHHELD/);
    assert.match(plain(await f.js('await app.getAXState({disableDiffing: true});')), new RegExp(existing));
  });
}

test('B parent read classes the latest focus and the bound field using the same sensitive policy', () => {
  const state = createMacReadState();
  const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.mozilla.firefox',
    app: 'Firefox', title: 'Fixture checkout', identityVerified: true };
  const observe = (readId, label) => state.read({ window, readId, truncated: false,
    [Symbol.for('sleight.rowKeys')]: () => [[1, 2, 3, 4, 5]],
    text: body(`text field (focused, settable) ${label}, Value: ${existing}`, false) });
  const before = observe(1, 'Comments');
  assert.equal(state.sensitiveWriteTarget?.({ ...window, readId: before.readId }, 3, 'setValue') ?? false, false);
  const after = observe(2, 'Routing number');
  assert.equal(state.sensitiveWriteTarget?.({ ...window, readId: after.readId }, undefined, 'typeText') ?? false, true);
  assert.equal(state.sensitiveWriteTarget?.({ ...window, readId: after.readId }, 3, 'setValue') ?? false, true);
});

test('a projected field stays actionable without exposing the value', options, async t => {
  const f = await fixture(t, { target: field('text field', 'Card number') });
  const reply = await f.js('await app.click(3);');
  assert.match(plain(reply), /SENSITIVE_RESULT_WITHHELD/);
  assert.match(plain(reply), /ordinary-value/);
  const next = await f.js('await app.click(3);');
  assert.equal(next.isError, false, plain(next));
  noSecret(next);
  assert.deepEqual(f.inputs, [['click', 3], ['click', 3]]);
});

test('ordinary and intent-only controls keep their behavior', options, async t => {
  const f = await fixture(t, { target: (_, checked) => checked ?
    'checkbox (checked) I intend to purchase later, Value: 1' : 'checkbox I intend to purchase later, Value: 0', priced: true });
  const click = await f.js('await app.click(3);');
  assert.equal(click.isError, false, plain(click));
  assert.equal(f.asks.length, 0);
  assert.deepEqual(f.inputs, [['click', 3]]);
  const normal = await fixture(t, { target: 'checkbox Show newsletter updates, Value: 0' });
  const write = await normal.js('await app.fillBatch([[2, "comment update"]]);');
  assert.equal(write.isError, false, plain(write));
  assert.match(plain(write), /comment update/);
  assert.deepEqual(normal.inputs, [['setValue', 2, 'comment update']]);
});

test('B and C keep Reference code writable and visible in automatic AX output', options, async t => {
  const f = await fixture(t, { target: field('text field', 'Reference code') });
  const focus = await f.js('await app.click(3);');
  assert.equal(focus.isError, false, plain(focus));
  assert.match(plain(focus), new RegExp(existing));
  assert.doesNotMatch(plain(focus), /SENSITIVE_RESULT_WITHHELD/);
  await f.js('await app.getAXState({disableDiffing: true});');
  const write = await f.js(`await app.fill(3, "${replacement}");`);
  assert.equal(write.isError, false, plain(write));
  assert.match(plain(write), new RegExp(replacement));
  assert.doesNotMatch(plain(write), /SENSITIVE_RESULT_WITHHELD/);
  assert.deepEqual(f.inputs, [['click', 3], ['setValue', 3, replacement]]);
});

test('secure fields remain protected in fill and batch', options, async t => {
  const secured = await fixture(t, { target: 'secure text field (settable) <redacted>' });
  for (const code of ['await app.fill(3, "unused");', 'await app.fillBatch([[3, "unused"]]);'])
    assert.match(plain(await secured.js(code)), /SECURE_FIELD/);
  assert.deepEqual(secured.inputs, []);
});
