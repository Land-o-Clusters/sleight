import { snapshotButtons, chromeConnection } from './turbo-promo-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, rules, terms } from './direct-browser-rules-fixture.mjs';
import { inspectTarget } from '../plugins/sleight/lib/direct-browser/target-info.mjs';
import { createV3Context, createV3TurnBinding } from '../plugins/sleight/lib/direct-browser/v3-context.mjs';

// Like the recorded checkout, Apply sits beside the promo field and the form ends with a payment bar.
function inspect(reader, scenario, pay) {
  return classify(({ Element, HTMLButtonElement, HTMLInputElement }) => {
    const form = new Element('form'), group = new Element('div', {}, '', form);
    if (scenario === 'hosted card') new Element('iframe', { title: 'Secure card payment' }, '', group);
    else new HTMLInputElement('input', { autocomplete: 'cc-number' }, '', group);
    const field = new HTMLInputElement('input', { id: scenario === 'unrelated' ? 'quantity' : 'promo' }, '', group);
    field.form = form;
    const apply = new HTMLButtonElement('button', { type: scenario === 'native submit' ? 'submit' : 'button' },
      scenario === 'mixed words' ? 'Apply and pay' : 'Apply', group);
    apply.previousElementSibling = field;
    const bar = scenario === 'same group' ? group : new Element('div', {}, '', form);
    const submit = new HTMLButtonElement('button', {}, scenario === 'other submit' ? 'Subscribe' : 'Pay now', bar);
    if (scenario === 'before') form.children.reverse();
    if (scenario === 'only' || scenario === 'other frame') form.children.pop();
    if (scenario === 'other frame') new Element('iframe', {}, '', form);
    if (scenario === 'other form') Object.defineProperty(submit, 'form', { value: new Element('form') });
    submit.ownerDocument.elementFromPoint = () => scenario === 'covered' ? group : submit;
    for (const node of [field, apply, submit]) {
      node.innerText = node.textContent;
      node.parentElement = node.parent;
      node.checkVisibility = () => node !== submit || scenario !== 'hidden';
      node.matches = selector => node === submit && scenario === 'disabled' && selector.includes(':disabled');
      node.closest = selector => selector === 'form' ? form : null;
    }
    snapshotButtons(form, apply, submit, field, apply.textContent);
    return pay ? submit : apply;
  }, { toString: () => 'function inspect(node) { ' + (reader.helpers ?? []).join('\n') + ' return (' + reader + ')(node, node.snapshot); }' });
}

async function verdict(t, scenario, pay = false) {
  const named = scenario === 'named';
  const binding = createV3TurnBinding({ source: 'user', session: 's', turn: 't', id: 'id',
    text: named ? 'Pay ' + JSON.stringify(terms) : 'Apply my discount' }, () => true);
  const ctx = createV3Context({ binding, browser: 'bfixture' });
  t.after(() => ctx.dispose());
  const origin = 'https://fixture.invalid', frame = { url: () => origin }, doc = {};
  let reads = 0;
  const utility = { world: 'utility', evaluateExpressionHandle: async () => doc, evaluateExpression: async source => {
    switch (/function (\w+)/.exec(source)[1]) {
      case 'samePageDocument': return true;
      case 'readPaymentPage': return { origin, page: named ? terms : {} };
      case 'forwardInfo': return { label: false, areas: [] };
      case 'inspectElement': {
        const phase = ++reads === 1 ? 'late' : 'removed';
        return { ...inspect(rules.inspectElement, scenario === phase ? 'only' : scenario, pay), seal: 'fixture' };
      }
      default: throw Error('unexpected read');
    }
  } };
  const handle = { ownerFrame: async () => frame, dispose: async () => {},
    _connection: chromeConnection(utility, id => id === 'apply' ? 'Apply' : scenario === 'other submit' ? 'Subscribe' : 'Pay now') };
  const target = { do: 'click', ref: 'e54', locator: handle, state: { snapshotNo: 1 }, page: {},
    element: inspect(inspectTarget, scenario, pay) };
  await ctx.prepareTarget(target);
  target.verifySeal = async () => true;
  const result = await ctx.check('click', target);
  if (!named) return result.verdict;
  assert.equal(result.verdict, 'allow');
  pay = true;
  const next = { do: 'click', ref: 'e55', locator: handle, state: target.state, page: target.page,
    element: inspect(inspectTarget, scenario, true), verifySeal: async () => true };
  await ctx.prepareTarget(next);
  return (await ctx.check('click', next)).verdict;
}
test('D225 Pay still asks after Apply even with matching terms', async t => assert.equal(await verdict(t, 'named'), 'confirm'));
for (const scenario of ['separate bar', 'hosted card', 'only', 'before', 'same group', 'native submit',
  'other form', 'other frame', 'late', 'hidden', 'covered', 'disabled', 'removed', 'unrelated', 'mixed words', 'other submit']) {
  test('D225 Apply — ' + scenario, async t => {
    assert.equal(await verdict(t, scenario), ['separate bar', 'hosted card', 'same group'].includes(scenario) ? 'allow' : 'confirm');
  });
  if (!['only', 'other frame', 'hidden', 'disabled', 'other submit'].includes(scenario))
    test('D225 real Pay still asks — ' + scenario, async t => assert.equal(await verdict(t, scenario, true), 'confirm'));
}
