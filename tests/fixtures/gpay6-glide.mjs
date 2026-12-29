import assert from 'node:assert/strict';
import { fixture, productModule } from './runtime-helper-inspection.mjs';

const manual = 'Ask the user to click this purchase control themselves. No click was sent.';
const window = { title: 'Checkout', app: 'Safari', bundleId: 'com.apple.Safari' };
const page = (control, total = '') => [
  'Window: "Checkout", App: Safari.',
  '0 standard window Checkout',
  '\t1 web area Checkout, URL: https://shop.test/cart',
  '\t\t2 ' + control,
  ...(total ? ['\t\t3 text Total ' + total] : []),
].join('\n');

async function glide(t, options = {}) {
  const h = await fixture(t, {
    // Start with the empty checkout window. The first payment view supplies its controls.
    initialText: page('button Pay').split('\n').slice(0, 2).join('\n'),
    window, printedArgs: true, completeReads: true, createRelay: options.createRelay, request: options.request,
    paymentChoice: options.paymentChoice,
    relayOptions: { clientHost: 'Claude Code', confirmPayments: options.setting ?? 'requested',
      ...options.paymentCard && { paymentCard: options.paymentCard } },
  });
  let sequence = 0, bootstrap;
  async function frame(value) {
    const id = 'purchase-frame-' + ++sequence;
    const output = new Promise(resolve => h.streams[1].once('data', bytes => resolve(JSON.parse(bytes))));
    h.streams[0].write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: {
      name: 'turn_ended', _meta: { 'claudecode/toolUseId': 'toolu_plugin_' + 'a'.repeat(32) },
      arguments: { sleight_turbo: value },
    } }) + '\n');
    const reply = await output;
    assert.equal(reply.id, id);
    assert.equal(reply.result?.isError, false, JSON.stringify(reply));
    return reply.result;
  }
  // These scripts select a slot in the view they just acquired. Send
  // the number actually printed there, including after a new checkout.
  const number = index => Number(h.snapshots.at(-1).text.match(/^\t*\d+ /gm)[index]);
  const current = args => args?.map(n => typeof n === 'number' ? number(n) : n);
  return { ...h,
    params: (args, changes) => h.params(current(args), changes),
    step: (method, args, ...rest) => h.step(method, current(args), ...rest),
    async read(text) { h.setText(text); await h.acquire(); },
    async begin(text, turbo = false) {
      bootstrap ??= JSON.parse((await frame({ event: 'bootstrap' })).content[0].text).sleightTurbo;
      await frame({ ...bootstrap, event: 'begin', turn: 'purchase-' + sequence, text, origin: 'composer', turbo });
    },
    click(target = 2) { return h.safety.request('click', h.params([typeof target === 'number' ? number(target) : target]), h.context()); },
  };
}

function assertManual(h, target, request = h.click(target)) {
  return assert.rejects(request, error => {
    assert.equal(error.code, 'PAYMENT_REQUIRED');
    assert.equal(error.delivery, 'not-sent');
    assert.equal(error.message, 'PAYMENT_REQUIRED: ' + manual);
    return true;
  });
}

async function observedRelay(from, to) {
  return (await productModule('relay.mjs', source => {
    function replace(before, after) {
      assert.equal(source.split(before).length, 2, before);
      source = source.replace(before, () => after);
    }
    if (from) replace(from, to);
    replace('const paymentMessages = createPaymentMessages();', `
      const ledger = createPaymentMessages(), writes = [];
      const paymentMessages = new Proxy(ledger, { get(target, key) {
        if (!['set', 'end', 'paid', 'allowed', 'asked', 'suspiciousCheckout'].includes(key)) return target[key];
        return (...args) => { writes.push(key); return target[key](...args); };
      } });`);
    replace('    promptHasExactUrl: paymentMessages.promptHasExactUrl,', `
    snapshot(tree) { return structuredClone({ writes, guard: ledger.guard(confirmPayments, tree), epoch: ledger.checkoutEpoch() }); },
    promptHasExactUrl: paymentMessages.promptHasExactUrl,`);
    return source;
  })).createRelay;
}

export { glide, page, assertManual, observedRelay };
