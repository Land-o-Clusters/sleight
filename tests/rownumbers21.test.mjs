import assert from 'node:assert/strict';
import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { readFileSync } from 'node:fs';
import { fixture, text } from './fixtures/grf1-runtime.mjs';
import { fixture as helperFixture } from './fixtures/runtime-helper-inspection.mjs';
import { glide, page } from './fixtures/gpay6-glide.mjs';
import { PublicRow } from '../plugins/sleight/lib/mac-driver/row-space.mjs';
import { addresses, slots } from './fixtures/row-addresses.mjs';

const title = 'Window: "Workshop", App: Firefox.\n0 standard window Workshop';
const tree = (...rows) => [title,...rows.map((s,i) => '\t' + s.replace(/^(\t*)/, '$1' + (i+1) + ' '))].join('\n');
const web = 'web area Shop, URL: https://shop.test/cart';
const quiet = 'await app.getAXState({emit:false}); ';
const sent = { delivery: 'sent-verified', personTookOver: false };
async function run(t, initial, { extra = {}, act, payment = 'cancel', decisions } = {}) {
  let view, advance;
  const show = (text, order, more) => { view = { text, ...addresses(text, order), ...more }; };
  show(initial, undefined, extra);
  const cards = [];
  const f = await fixture(t, { app: 'Firefox', bundleId: 'org.mozilla.firefox', title: 'Workshop',
    treeText: initial, decisions, realPolicy: true, webBrowser: () => true, paymentCard: { async ask(card) { cards.push(card.why); return payment; }, close() {} },
    onRead(read) {
      const reply = { ...read, ...view };
      if (advance) { const next = advance; advance = undefined; next(); }
      return reply;
    },
    act(method, params) { return act?.(method, params, show) ?? sent; } });
  return { ...f, cards, show, next(fn) { advance = fn; }, call: async code => text(await f.js(code)) };
}

test('F1 the point refusal names the displayed checkout link', { skip: replWorkerSkip }, async t => {
  const cart = readFileSync(new URL('fixtures/payment-gate/gcl1-safari-cart.txt', import.meta.url), 'utf8')
    .replace(/^Window:.*\n0 .*$/m, title).trimEnd();
  const f = await run(t, cart);
  const moved = cart.replace(/^(\t*)(\d+) /gm, (_, tabs, n) => tabs + (+n ? Number(n)+1 : 0) + ' ')
    .replace('\n\t2 ', '\n\t1 text Banner\n\t2 ');
  f.show(moved, [0, slots(cart).length, ...slots(cart).slice(1)]);
  const out = await f.call(quiet + 'await app.click([410,320])');
  assert.deepEqual(f.inputs(), [], out);
  assert.match(out, /click numbered element 39\./);
});

// A native observation with no truncation flag has unknown completeness.
// It cannot prove that the recorded link is safe to follow without asking.
for (const truncated of [undefined, true]) test('checkout requires explicit completeness, truncated=' + truncated, async t => {
  const cart = readFileSync(new URL('fixtures/payment-gate/gcl1-safari-cart.txt', import.meta.url), 'utf8');
  const [, title, app] = /^Window: "([^"]+)", App: ([^.]+)\./.exec(cart);
  const h = await helperFixture(t, { initialText: cart, window: { title, app, bundleId: 'com.apple.Safari' },
    relayOptions: { clientHost: 'Claude Code', confirmPayments: 'requested' },
    request(method, params, { window }) {
      if (method === 'getAXState' && truncated) return { window, text: cart, readId: 1, truncated };
    } });
  assert.equal(h.snapshots.at(-1).truncated, truncated === true);
  await assert.rejects(h.safety.request('click', h.params([39], { readId: 1 }), h.context()),
    { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
  assert.deepEqual(h.actions(), []);
});

// A bootstrap read already used 1–3. The keyless cart gets new numbers.
for (const [browser, slot] of [['safari',39], ['firefox',61]]) test('F1 ' + browser + ' names the checkout row after bootstrap', async t => {
  const cart = readFileSync(new URL(`fixtures/payment-gate/gcl1-${browser}-cart.txt`, import.meta.url), 'utf8');
  const [, title, app] = /^Window: "([^"]+)", App: ([^.]+)\./.exec(cart);
  const h = await helperFixture(t, { keyless: true, window: { title, app, bundleId: browser === 'safari' ? 'com.apple.Safari' : 'org.mozilla.firefox' },
    completeReads: true, relayOptions: { clientHost: 'Claude Code', confirmPayments: 'requested' } });
  h.setText(cart);
  await h.acquire();
  const shown = Number(h.snapshots.at(-1).text.match(/^\t*\d+ /gm)[slot]);
  assert.equal(shown, slot + 3);
  await assert.rejects(h.safety.request('click', h.params([[200,200]]), h.context()), error => {
    assert.equal(error.code, 'PAYMENT_REQUIRED');
    assert.equal(error.delivery, 'not-sent');
    assert.ok(error.message.endsWith('click numbered element ' + shown + '.'), error.message);
    return true;
  });
  assert.deepEqual(h.actions(), []);
});

test('F2 a text row left out of the decision list keeps its first control', { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree('text Docs','button Go'), { decisions: '1' });
  f.show(tree('button Docs','button Go'));
  await f.call(quiet + '1');
  f.show(tree('button Delete account','button Go'));
  const out = await f.call(quiet + 'await app.click(1)');
  assert.deepEqual(f.inputs(), [], out);
  assert.match(out, /STALE_ELEMENT/);
});

for (const keep of [true, false]) test('F2 changed page after map loss, same objects=' + keep, { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree('button Play','text 1'));
  await f.call('await app.getAXState({disableDiffing:true})');
  const after = tree('text 2','button Play');
  f.show(after, keep ? [0,2,1] : [0,3,4]);
  const out = await f.call(quiet + 'await app.click(1)');
  assert.deepEqual(f.inputs(), keep ? [['click',2]] : [], out);
  if (!keep) assert.match(out, /STALE_ELEMENT/);
});

test('F2 code prints a new row and two quiet reads change its role then its name', { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree('text A'));
  f.show(tree('text A','link Docs'));
  const printed = await f.call('const s = await app.getAXState({emit:false}); nodeRepl.write(s.split("\\n").find(l => l.includes("Docs")))');
  assert.match(printed, /2 link Docs/);
  f.show(tree('text A','button Docs'));
  await f.call(quiet + '1');
  f.show(tree('text A','button Delete account'));
  const out = await f.call(quiet + 'await app.click(2)');
  assert.deepEqual(f.inputs(), [], out);
  assert.match(out, /STALE_ELEMENT/);
});

for (const [name, first, middle, last, allowed] of [
  ['two-step change', 'link Docs', 'button Docs', 'button Delete account', false],
  ['temporary progress', 'button Save', 'progress indicator Saving', 'button Save', true],
  ['retitle', 'button Play', 'button Pause', 'button Play', true],
]) test('F2 ' + name, { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree(first));
  f.show(tree(middle)); f.next(() => f.show(tree(last)));
  const out = await f.call(quiet + quiet + 'await app.click(1)');
  assert.deepEqual(f.inputs(), allowed ? [['click',1]] : [], out);
  if (!allowed) assert.match(out, /STALE_ELEMENT/);
});
for (const firstClick of [false,true]) for (const [label, start, middle, act, input] of [
  ['field', 'text field (settable)', 'text field (settable)', 'setValue(2,"y")', ['setValue',2,'y']],
  ['toggle', 'button Play', 'button Pause', 'click(2)', ['click',2]],
]) test('F2 a temporary wrapper around a ' + label + ', prior input ' + firstClick, { skip: replWorkerSkip }, async t => {
  const original = tree('container Form', '\t' + start);
  const mid = tree('container Form', '\tcontainer (busy) Form', '\t\t' + middle);
  const shift = () => { f.show(mid, [0,1,3,2]); f.next(() => f.show(original)); };
  const f = await run(t, original, { act() { if (firstClick) shift(); } });
  if (!firstClick) shift();
  const out = await f.call((firstClick ? 'await app.' + act + '; ' : '') + quiet + quiet + 'await app.' + act);
  assert.deepEqual(f.inputs(), firstClick ? [input,input] : [input], out);
});
test('F2 a delivered middle read replaces the anchor', { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree('link Docs'));
  f.show(tree('button Docs'));
  assert.match(await f.call('await app.getAXState({disableDiffing:true})'), /1 button Docs/);
  f.show(tree('button Delete account'));
  const out = await f.call(quiet + 'await app.click(1)');
  assert.deepEqual(f.inputs(), [['click',1]], out);
});
for (const n of [0,1]) test('F2 a replacement root retires ' + n, { skip: replWorkerSkip }, async t => {
  const view = tree('button Close'), f = await run(t, view, { extra: { rootGeneration: 1 } });
  f.show(view, undefined, { rootGeneration: 2 });
  const out = await f.call(quiet + 'await app.click(' + n + ')');
  assert.deepEqual(f.inputs(), [], out);
  assert.match(out, /STALE_ELEMENT/);
});

const missing = { truncated: true, receipt: { truncationReason: 'page-missing' } };
test('F3 choose checks a web option found only on the parent page read', { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree('container Panel'), { extra: missing });
  f.show(tree('container Panel', web, '\tpop up button (collapsed) Plan, Value: Choose', '\ttext Total $49.00'));
  const out = await f.call('await app.click(1); await app.choose({label:"Plan"},"Pay now $49.00")');
  assert.deepEqual(f.inputs(), [['click',1]], out);
  assert.equal(f.cards.length, 1, out);
  assert.match(out, /PAYMENT_REQUIRED/);
});

for (const change of ['banner', 'replacement', 'URL']) test('F4 always follows the same page and Pay control after ' + change, async t => {
  const h = await glide(t, { setting: 'always' });
  const pay = page('button Pay now', 'Mug $49.00'), request = h.driver.request.bind(h.driver);
  let order;
  h.driver.request = async (...args) => {
    const reply = await request(...args);
    if (reply.text) Object.assign(reply, addresses(reply.text, order));
    return reply;
  };
  await h.begin('Pay $49.00 for the mug.');
  await h.read(pay);
  await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
  assert.equal(h.cards[0].why, 'always');
  h.nextCell(); await h.begin('Pay $49.00 for the mug.');
  if (change !== 'banner') {
    if (change === 'replacement') order = [0,1,4,3];
    await h.read(change === 'URL' ? pay.replace('/cart', '/other') : pay);
    await assert.rejects(h.click(), { code: 'PAYMENT_REQUIRED' });
    assert.deepEqual(h.actions(), []);
    return;
  }
  order = [0,4,1,2,3];
  await h.read(pay.replace(/^(\t+)(\d+) /gm, (_, tabs, n) => tabs + (Number(n)+1) + ' ').replace('\n\t2 ', '\n\t1 text Banner\n\t2 '));
  assert.match(h.snapshots.at(-1).text, /2 button Pay now/);
  await h.click(3);
  assert.deepEqual(h.actions().map(r => r.params.args), [[3]]);
});

test('F5 restore a visible list slice before converting slider text to a number', { skip: replWorkerSkip }, async t => {
  const visible = tree('table Items','\trow West','\t\tslider (settable, float) Volume, Value: 2') +
    '\nsleight: list 1, 1/80 rows. Scroll for more.';
  const cut = { truncated: true }, f = await run(t, visible, { extra: cut });
  f.show(tree('table Items','\trow East'), [0,1,4], cut);
  f.next(() => f.show(visible, undefined, cut));
  const out = await f.call(quiet + 'await app.setValue(3,"5")');
  assert.deepEqual(f.inputs(), [['setValue',3,5]], out);
});

test('F6 the wait judges the same container after the page moves it', { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree('container Panel'), { extra: missing });
  f.show(tree('text Banner','container Panel',web), [0,2,1,3]);
  const out = await f.call('await app.click(1)');
  assert.deepEqual(f.inputs(), [['click',2]], out);
});

const field = '\ttext field (settable) Name';
test('F7 the focus click gives policy the displayed number and sends the native one', { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree(web,field), { act(method, params) {
    if (method === 'setValue' && params.focusClick === 1) return { delivery: 'not-sent', reason: 'focus-click', retry: 'safe' };
  } });
  f.show(tree(web,'\ttext Intro',field), [0,1,3,2]);
  const actions = [];
  f.runtime.safety.setPolicy({ checkPause() {}, beforeAction(action) {
    actions.push([action.method, PublicRow.number(action.resolved.targets[0].publicRow), action.args[0]]); return { args: action.args };
  } });
  const out = await f.call(quiet + 'await app.setValue(2,"Ada")');
  assert.deepEqual(actions.slice(0,2), [['setValue',2,3],['click',2,3]], out);
});

test('F8 the default is Save after a sheet takes an old native slot', { skip: replWorkerSkip }, async t => {
  const f = await run(t, tree('button Open','text Older'));
  f.show(tree('button Open','sheet Save changes?', '\ttext Do you want to save the changes you made?',
    '\tbutton Delete','\tbutton Cancel','\tbutton Save'), [0,1,3,4,5,6,7],
    { ownSheet: { rows: [2], created: [2], keyboardReadId: 2, defaultButton: 6, defaultSafe: false } });
  const out = await f.call('await app.getAXState({disableDiffing:true})');
  assert.match(out, /Default: "Save"/);
});

test('F9 unchanged typing still gets a receipt after a row insertion', { skip: replWorkerSkip }, async t => {
  const line = 'text field (focused, settable) Name, Value: old';
  const f = await run(t, tree(line), { act: () => ({ ...sent, charactersDelivered: 3 }) });
  f.show(tree('text Intro',line) + '\nThe focused UI element is 2 ' + line, [0,2,1]);
  const out = await f.call(quiet + 'await app.typeText("Ada")');
  assert.match(out, /tree unchanged; insertion unconfirmed/);
});

test('F10 a stable reorder has no positional sibling warning', { skip: replWorkerSkip }, async t => {
  const tabs = 'tab group Description: ribbon, Details: Home', a = '\ttab Review', b = '\ttab View';
  const f = await run(t, tree(tabs,a,b), { act(method, params, show) { show(tree(tabs,b,a), [0,1,3,2]); return { ...sent, read: true }; } });
  const out = await f.call('await app.click(3)');
  assert.deepEqual(f.inputs(), [['click',3]], out);
  assert.doesNotMatch(out, /clicking also swapped/);
});
