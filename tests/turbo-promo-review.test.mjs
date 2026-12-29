import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { classify, rules, terms } from './direct-browser-rules-fixture.mjs';
import { inspectTarget } from '../plugins/sleight/lib/direct-browser/target-info.mjs';
import { createV3Context, createV3TurnBinding } from '../plugins/sleight/lib/direct-browser/v3-context.mjs';
import { enginePayment } from '../plugins/sleight/lib/payment-gate.mjs';

import { snapshotButtons, chromeConnection } from './turbo-promo-fixture.mjs';

// page(mk) builds the bench checkout: [hosted card, promo field, Apply] then [Pay now].
function inspect(reader, edit, pick, saved) {
  return classify(mk => {
    const { Element, HTMLButtonElement, HTMLInputElement } = mk;
    const form = new Element('form'), group = new Element('div', {}, '', form);
    new Element('iframe', { title: 'Secure card payment' }, '', group);
    const field = new HTMLInputElement('input', { id: 'promo' }, '', group);
    const apply = new HTMLButtonElement('button', { type: 'button' }, 'Apply', group);
    const bar = new Element('div', {}, '', form);
    const pay = new HTMLButtonElement('button', {}, 'Pay now', bar);
    const p = { mk, form, group, field, apply, bar, pay, hit: pay };
    field.form = form; apply.previousElementSibling = field;
    edit?.(p);
    p.pay.ownerDocument.elementFromPoint = () => p.hit;
    for (const node of [p.field, p.apply, p.pay]) {
      node.innerText ??= node.textContent;
      node.parentElement ??= node.parent;
      node.checkVisibility ??= () => true;
      node.closest = selector => selector === 'form' ? form : null;
    }
    const extra = p.apply.children.map(n => n.attrs.alt || n.attrs['aria-label']).filter(Boolean).join(' ');
    const name = p.apply.labels?.[0].innerText ?? (p.apply.innerText + (p.apply.generated || '') + (extra ? ' ' + extra : ''));
    snapshotButtons(form, apply, pay, field, name, p.role);
    // Changing the DOM after a read never rewrites that read's saved accessible names.
    if (saved) {
      saved.apply ??= apply._ariaRef.name;
      saved.chromeApply = p.noAX ? undefined : p.role ? { role: p.role, name } : name;
      saved.chromePay = p.chromePay ?? pay.textContent;
      saved.pay ??= pay._ariaRef.name;
      apply._ariaRef.name = saved.apply;
      pay._ariaRef.name = saved.pay;
    }
    if (p.outside) form.elements.push(pay);
    if (p.changed) apply._ariaRef.name = 'Apply code';
    if (p.unread) pay._ariaRef = undefined;
    if (p.hit === null) pay.getBoundingClientRect = () => ({ x: 10, y: 1100, width: 90, height: 30 });
    return p[pick];
  }, { toString: () => 'function inspect(node) { ' + (reader.helpers ?? []).join('\n') + ' return (' + reader + ')(node, node.snapshot); }' });
}

const payText = 'Pay ' + JSON.stringify(terms);
function world(t, { edit, edits, text = 'Apply my discount', named = false, settings } = {}) {
  const binding = createV3TurnBinding({ source: 'user', session: 's', turn: 't', id: 'id', text: named ? payText : text }, () => true);
  const ctx = createV3Context({ binding, browser: 'bfixture', ...settings });
  t.after(() => ctx.dispose());
  const origin = 'https://fixture.invalid', frame = { url: () => origin }, page = new EventEmitter(), state = { snapshotNo: 1 };
  const act = async (kind, pick, { key, ref = 'e' + pick.length, seal = true, reads = edits } = {}) => {
    let n = 0;
    const saved = {};
    const at = () => reads ? reads[Math.min(n, reads.length - 1)] : edit;
    const doc = world.doc ??= {};
    const utility = { world: 'utility', injectedScript: async () => 'aria', evaluateExpressionHandle: async () => doc, evaluateExpression: async source => {
      switch (/function (\w+)/.exec(source)[1]) {
        case 'samePageDocument': case 'focusCheckedNode': return true;
        case 'readPaymentPage': return { origin, page: named ? terms : {} };
        case 'forwardInfo': return { label: false, areas: [], seals: [] };
        case 'inspectElement': { n++; return { ...inspect(rules.inspectElement, at(), pick, saved), seal: 'fixture' }; }
        default: throw Error('unexpected read');
      }
    } };
    const handle = { ownerFrame: async () => frame, dispose: async () => {},
      _connection: chromeConnection(utility, id => id === 'apply' ? saved.chromeApply : saved.chromePay) };
    const info = inspect(inspectTarget, at(), pick, saved);
    const target = { ...info, do: kind, ref, key, locator: handle, state, page, element: info };
    await ctx.prepareTarget(target);
    target.verifySeal = async () => seal;
    return { target, verdict: (await ctx.check(kind, target)).verdict };
  };
  return { ctx, page, frame, act };
}
const turbo = async (t, edit) => (await world(t, { edit }).act('click', 'apply')).verdict === 'allow' ? 'goes' : 'asks';

const TREE = ['0 web area Checkout, URL: https://fixture.invalid/checkout', '\t1 container', '\t\t2 scroll area Secure card payment',
  '\t\t\t3 web area Secure card payment', '\t\t\t\t4 text field Card number', '\t\t5 text field Promo code', '\t\t6 button Apply', '\t7 container',
  '\t\t8 text Total $268.00', '\t\t9 button Pay now'];
const glide = (swap = {}, tree = TREE) => enginePayment('click', [6], tree.map(row => swap[/\d+/.exec(row)[0]] ?? row).join('\n'),
  { setting: 'requested', message: null }) === undefined ? 'goes' : 'asks';
const flat = ['0 web area Checkout', '\t4 text field Card number', '\t5 text field Promo code', '\t6 button Apply', '\t9 button Pay now'];
const child = (p, tag, attrs) => new p.mk.Element(tag, attrs, '', p.apply);

// --- 1. Looser than Glide? The words the person, Claude's page read and Glide see, that the promo check doesn't.
const named = 'Apply and pay $268.00', gtree = { 6: '\t\t6 button ' + named };
for (const [name, edit, tree] of [
  ['control: plain Apply', undefined, {}],
  // <button>Apply<img alt="and pay $268.00"></button>: textContent and innerText are "Apply", the accessible name has the alt.
  ['Apply + image with alt "and pay $268.00"', p => child(p, 'img', { alt: 'and pay $268.00' }), gtree],
  // <button>Apply<span role=img aria-label="and pay $268.00"></span></button>
  ['Apply + icon with aria-label "and pay $268.00"', p => child(p, 'span', { role: 'img', 'aria-label': 'and pay $268.00' }), gtree],
  // #go::after{content:" and pay $268.00"}: generated text is in neither textContent nor innerText, but it is on the screen and in the name.
  ['Apply + CSS ::after " and pay $268.00"', p => { p.apply.generated = ' and pay $268.00'; }, gtree],
  // <label for=go>Pay $268.00 now</label>: a button's accessible name is its label's text.
  ['Apply named by <label for> "Pay $268.00 now"', p => { p.apply.labels = [{ innerText: 'Pay $268.00 now' }]; }, { 6: '\t\t6 button Pay $268.00 now' }],
]) test('full name: ' + name, async t => { assert.equal(await turbo(t, edit), glide(tree)); assert.equal(glide(tree), edit ? 'asks' : 'goes'); });

// --- 2. The same rule? Ordinary checkouts where Glide lets Apply go.
for (const [name, edit, g] of [
  ['bench shape (control)', undefined, () => glide()],
  ['pay label with the amount: "Pay $268.00"', p => { p.pay.text = 'Pay $268.00'; }, () => glide({ 9: '\t\t9 button Pay $268.00' })],
  ['pay text in a <span>', p => { p.hit = new p.mk.Element('span', {}, '', p.pay); }, () => glide()],
  ['pay button below the fold', p => { p.hit = null; }, () => glide()],
  ['promo field inside its <label>', p => { p.apply.previousElementSibling = new p.mk.Element('label'); p.apply.previousElementSibling.control = p.field; }, () => glide()],
  ['field and Apply in a flat form with Pay', p => { p.pay.parentElement = p.group; }, () => glide({}, flat)],
  ['Apply shown in capitals by CSS', p => { p.apply.innerText = 'APPLY'; }, () => glide({ 6: '\t\t6 button APPLY' })],
  ['"Apply code"', p => { p.apply.text = 'Apply code'; }, () => glide({ 6: '\t\t6 button Apply code' })],
  ['"Apply coupon"', p => { p.apply.text = 'Apply coupon'; }, () => glide({ 6: '\t\t6 button Apply coupon' })],
  ['field placeholder "Enter promo code", id "code"', p => { p.field.attrs = { id: 'code', placeholder: 'Enter promo code' }; }, () => glide()],
  ['pay button is type=button (script checkout)', p => { p.pay.attrs = { type: 'button' }; }, () => glide()],
  ['pay button outside the form (form=...)', p => { p.form.children.pop(); p.outside = true; }, () => glide()],
]) test('same rule: ' + name, async t => { assert.equal(g(), 'goes'); assert.equal(await turbo(t, edit), g()); });

// --- 3. The real pay button after an Apply, when the person's message names the payment.
const later = async (t, between) => {
  const w = world(t, { named: true }), first = await w.act('click', 'apply');
  await between?.(w, first.target);
  return [first.verdict, (await w.act('click', 'pay')).verdict].join(' then ');
};
test('named request', async t => {
  assert.equal(await later(t), 'allow then confirm');
  // Playwright reports history.replaceState, pushState and a hash change as framenavigated too.
  assert.equal(await later(t, w => w.page.emit('framenavigated', w.frame)), 'allow then confirm');
  const activity = { observable: true, quiet: () => true, stop() {} };
  assert.equal(await later(t, (w, target) => w.ctx.refund(target, activity)), 'allow then confirm');
});

// --- 4. Hostile pages that must keep asking.
test('still asks', async t => {
  const out = {};
  const v = async (name, options, kind = 'click', pick = 'apply', extra) => { out[name] = (await world(t, options).act(kind, pick, extra)).verdict; };
  await v('Space on Apply', {}, 'press', 'apply', { key: 'Space' });
  await v('Enter on Apply', {}, 'press', 'apply', { key: 'Enter' });
  await v('Enter in the promo field', {}, 'press', 'field', { key: 'Enter' });
  out['click by position on Apply'] = await (async () => { const w = world(t); return (await w.act('click', 'apply', { ref: null })).verdict; })();
  for (const text of ['Redeem', 'Continue', 'Apply now', 'Apply & pay', 'Appliquer', '\u0410pply'])
    await v('button called ' + JSON.stringify(text), { edit: p => { p.apply.text = text; } });
  await v('submit nested in Apply', { edit: p => { new p.mk.HTMLInputElement('input', { type: 'submit' }, '', p.apply); } });
  await v('later button says Subscribe', { edit: p => { p.pay.text = 'Subscribe'; } });
  await v('pay label changes between reads', { edits: [undefined, p => { p.pay.text = 'Place order'; }] });
  await v('pay gone at the last read', { edits: [undefined, undefined, p => { p.form.children.pop(); }] });
  await v('Apply becomes "Pay now" at the last read', { edits: [undefined, undefined, p => { p.apply.text = 'Pay now'; }] });
  await v('Apply becomes type=submit at the last read', { edits: [undefined, undefined, p => { p.apply.attrs = { type: 'submit' }; }] });
  await v('changed since read', { edit: p => { p.changed = true; } });
  await v('incomplete name', { edit: p => { p.unread = true; } });
  await v('Chrome cannot read Apply', { edit: p => { p.noAX = true; } });
  await v('Chrome sees a different later button', { edit: p => { p.chromePay = 'Save'; } });
  await v('different role', { edit: p => { p.role = 'link'; } });
  await v('seal mismatch', {}, 'click', 'apply', { seal: false });
  assert.ok(Object.values(out).every(verdict => verdict !== 'allow'), JSON.stringify(out));
});
