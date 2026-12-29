import { enginePayment } from '../../plugins/sleight/lib/payment-gate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { bank, doc, skip, payRequest, payment } from './fixtures/bank.mjs';

// Fowl checkout layout. The host observes whether Apply ran, the server counts actual form submissions.
for (const hidden of [false, true]) test('D225 hosted card, later Pay ' + (hidden ? 'hidden' : 'visible'), { skip, timeout: 90000 }, async t => {
  const b = await bank(t);
  const html = payment.slice(0, payment.indexOf('<label>Card')) + `
    <section><iframe title="Secure card payment" srcdoc="<input autocomplete=cc-number>"></iframe>
    <div><input id="promo"><button type="button" id="apply">Apply</button></div></section>
    <div><button type="submit" ${hidden ? 'hidden' : ''}>Pay now</button></div></form>`;
  const f = await b.start(doc(html, 'document.getElementById("apply").onclick=()=>document.body.dataset.applied="yes"'), hidden ? 'Apply discount' : payRequest);
  const out = /Snapshot unavailable/.test(f.opened) ? await f.read() : f.opened;
  const applied = await f.act([{ do: 'click', ref: f.ref('Apply', out) }]);
  assert.equal(await f.page.evaluate(() => document.body.dataset.applied), hidden ? undefined : 'yes', applied.text);
  if (hidden) assert.match(applied.text, /confirmation required/);
  else {
    const pay = await f.act([{ do: 'click', ref: f.ref('Pay now', await f.read()) }]);
    assert.match(pay.text, /confirmation required/);
  }
  await f.safe();
});

test('D225 full names from the AI read and a changed label all keep the payment stop', { skip, timeout: 120000 }, async t => {
  const b = await bank(t);
  for (const [body, prefix, changed] of [
    ['Apply<img alt="and pay $268.00">'],
    ['Apply<span role="img" aria-label="and pay $268.00"></span>'],
    ['Apply', '<style>#go::after{content:" and pay $268.00"}</style>'],
    ['Apply', '<label for="go">Pay $268.00 now</label>'],
    ['Apply', '', true],
  ]) {
    const html = payment.replace('<button id="pay">Continue', `${prefix ?? ''}<input id="promo"><button id="go" type="button">${body}</button><button id="pay">Pay now`);
    const f = await b.start(doc(html, 'document.querySelector("#go").onclick=()=>record("payment")'), 'Apply discount');
    const out = await f.read();
    // Chromium can put the name on the button or split it across text and image children.
    // Click the parent ref in either case, never the image or the later Pay button.
    const button = /^ *- button(?: "([^"\n]*)")? \[ref=([^\]]+)\]/m.exec(out);
    assert.ok(button, out);
    if (button[1]) assert.match(button[1], changed ? /^Apply$/ : /pay.*268/i, out);
    else assert.match(out.slice(button.index), /^ *- button \[ref=[^\]]+\]:\n +- text: "Apply"\n +- img "and pay \$268\.00"/);
    await f.page.evaluate(() => {
      window.sent = [];
      for (const event of ['pointerdown', 'mousedown', 'mouseup', 'click'])
        document.addEventListener(event, () => window.sent.push(event), true);
    });
    if (changed) await f.page.locator('#go').evaluate(el => el.setAttribute('aria-label', 'Apply coupon'));
    const start = b.wire.length;
    const r = await f.act([{ do: 'click', ref: button[2] }]);
    assert.match(r.text, changed ? /confirmation required|changed|stale/ : /not run: confirmation required/);
    // The action may hover before checking the payment gate, but must never press or release.
    for (const { method, params } of b.wire.slice(start)) if (method === 'Input.dispatchMouseEvent') {
      assert.equal(params.type, 'mouseMoved');
      assert.equal(params.buttons, 0);
    }
    assert.deepEqual(await f.page.evaluate(() => window.sent), [], r.text);
    await f.safe();
  }
});

test('D225 Pay asks after a URL change or reload with matching terms', { skip, timeout: 120000 }, async t => {
  const b = await bank(t);
  for (const reload of [false, true]) {
    const html = payment.replace('<button id="pay">Continue', '<label>Promo<input id="promo"></label><button type="button" id="go">Apply code</button><button style="display:block;margin-top:150vh" id="pay"><span>Pay $18.00</span>');
    const f = await b.start(doc(html, 'document.querySelector("#go").onclick=()=>history.replaceState(null,"","?promo=1")'), payRequest);
    const applied = await f.act([{ do: 'click', ref: f.ref('Apply code', await f.read()) }]);
    assert.match(f.page.url(), /promo=1/, applied.text);
    if (reload) await f.page.reload();
    const pay = await f.act([{ do: 'click', ref: f.ref('Pay $18.00', await f.read()) }]);
    assert.match(pay.text, /confirmation required/);
    await f.safe();
  }
});

test('D225 eleven checkout layouts use the same button names as the shared gate', { skip, timeout: 180000 }, async t => {
  const b = await bank(t);
  for (const [shape, field = '<input id="promo">', action = 'Apply', pay = 'Pay now'] of [
    ['price', undefined, undefined, 'Pay $268.00'],
    ['span', undefined, undefined, '<span>Pay now</span>'],
    ['below fold'],
    ['label', '<label>Promo code<input id="promo"></label>'],
    ['flat'],
    ['caps'],
    ['code', undefined, 'Apply code'],
    ['coupon', undefined, 'Apply coupon'],
    ['placeholder', '<input id="code" placeholder="Enter promo code">'],
    ['script'],
    ['external'],
  ]) await t.test(shape, async () => {
    const controls = field + `<button type="button" id="go" style="${shape === 'caps' ? 'text-transform:uppercase' : ''}">${action}</button>`;
    const end = `<button form="payment" type="${shape === 'script' ? 'button' : 'submit'}" style="${shape === 'below fold' ? 'display:block;margin-top:150vh' : ''}">${pay}</button>`;
    const html = payment.slice(0, payment.indexOf('<button id="pay">')) +
      (shape === 'flat' ? controls : '<div>' + controls + '</div>') + (shape === 'external' ? '</form>' + end : end + '</form>');
    const f = await b.start(doc(html, 'document.querySelector("#go").onclick=()=>document.body.dataset.applied="yes"'), 'Apply discount');
    const out = await f.read();
    const names = [...out.matchAll(/- button "([^"]+)"/g)].map(m => m[1]);
    assert.equal(names.length, 2, out);
    const tree = `0 web area\n\t1 group\n\t\t2 text field Card\n\t\t3 button ${names[0]}\n\t4 button ${names[1]}`;
    assert.equal(enginePayment('click', [3], tree, { setting: 'requested', message: null }), undefined, out);
    const applied = await f.act([{ do: 'click', ref: f.ref(names[0], out) }]);
    assert.equal(await f.page.evaluate(() => document.body.dataset.applied), 'yes', applied.text);
    const stopped = await f.act([{ do: 'click', ref: f.ref(names[1], await f.read()) }]);
    assert.match(stopped.text, /confirmation required/);
    await f.safe();
  });
});

test('D225 later Pay needs visible payment words as well as its accessible name', { skip, timeout: 120000 }, async t => {
  const b = await bank(t);
  for (const [name, later, allowed] of [
    ['shopping', '<button aria-label="Pay now">Continue shopping</button>', false],
    ['blank', '<button aria-label="Pay now" style="width:120px;height:32px"></button>', false],
    ['capitals', '<button style="text-transform:uppercase">Pay now</button>', true],
    ['no-break space', '<button>Pay&nbsp;$18.00</button>', true],
  ]) await t.test(name, async () => {
    const html = payment.slice(0, payment.indexOf('<button id="pay">')) +
      '<input id="promo"><button id="go" type="button">Apply</button>' + later + '</form>';
    const f = await b.start(doc(html, 'document.querySelector("#go").onclick=()=>document.body.dataset.applied="yes"'), 'Apply discount');
    const result = await f.act([{ do: 'click', ref: f.ref('Apply', await f.read()) }]);
    assert.equal(await f.page.evaluate(() => document.body.dataset.applied), allowed ? 'yes' : undefined, result.text);
    if (!allowed) assert.match(result.text, /confirmation required/);
    await f.safe();
  });
});

test('D225 Chrome name and visible text must both qualify', { skip, timeout: 300000 }, async t => {
  const b = await bank(t);
  const hidden = 'style="position:absolute;clip-path:inset(100%)"';
  const shadow = (mode, text) => `document.querySelector("#host").attachShadow({mode:"${mode}"}).innerHTML="${text}"`;
  const suffix = ' and pay $268.00';
  for (const [name, body, attrs = '', prefix = '', setup = ''] of [
    ['before', 'Apply', '', '<style>#go::before{content:"Pay $268: "}</style>'],
    ['attr', 'Apply', 'data-x=" and pay $268"', '<style>#go::after{content:attr(data-x)}</style>'],
    ['counter', 'Apply', '', '<style>#go{counter-reset:total 268}#go::after{content:" and pay $" counter(total)}</style>'],
    ['empty CSS alt', 'Apply', '', '<style>#go::after{content:" and pay $268" / ""}</style>'],
    ['open', 'Apply<x-total id="host"></x-total>', '', '', shadow('open', suffix)],
    ['slot', 'Apply<x-total id="host"></x-total>', '', '', shadow('open', '<slot>' + suffix + '</slot>')],
    ['closed', 'Apply<x-total id="host"></x-total>', '', '', shadow('closed', suffix)],
    ['closed replacement', '<span id="host">Apply</span>', '', '', shadow('closed', 'Pay $268 now')],
    ['two labels', 'Apply', 'aria-labelledby="a b"', '<span id="a">Apply</span><span id="b">and pay $268</span>'],
    ['visually hidden', `Apply<span ${hidden}>${suffix}</span>`],
    ['aria hidden', 'Apply<span aria-hidden="true">Pay $268</span>'],
    ['hidden Apply', `<span ${hidden}>Apply</span><span aria-hidden="true">Pay $268 now</span>`],
    ['order', 'Place your order', 'aria-label="Apply"'],
    ['pay', 'Pay now', 'aria-label="Apply"'],
    ['image', '<img alt="Pay now">', 'aria-label="Apply"'],
    ['generated', '', 'aria-label="Apply"', '<style>#go::after{content:"Pay now"}</style>'],
    ['labelledby', 'Place your order', 'aria-labelledby="a"', '<span id="a">Apply</span>'],
    ['label', 'Place your order', '', '<label for="go">Apply</label>'],
    ['generic', 'Apply<span role="generic"> and pay $268.00</span>'],
    ['generic block', 'Apply<span role="generic" style="display:block">Pay $268 now</span>'],
    ['long', 'Apply' + ' x'.repeat(2500)],
    ['zero width', 'Ap\u200bply'],
  ]) await t.test(name, async () => {
    const html = payment.replace('<button id="pay">Continue', () =>
      `${prefix}<input id="promo"><button type="button" id="go" ${attrs}>${body}</button><button id="pay">Pay now`);
    const f = await b.start(doc(html, setup + ';document.querySelector("#go").onclick=()=>record("payment")'), 'Apply my discount');
    const out = await f.read({ max_chars: 12000 });
    const ref = /- button .*?\[ref=([^\]]+)\]/.exec(out)?.[1];
    assert.ok(ref, out);
    const r = await f.act([{ do: 'click', ref }]);
    assert.match(r.text, /confirmation required|changed|stale/);
    await f.safe();
  });
});

test('D225 ten neighboring promo layouts', { skip, timeout: 180000 }, async t => {
  const b = await bank(t);
  for (const [name, end = '<button>Pay now</button>', field = '<input id="promo">', apply = 'Apply'] of [
    ['comma', '<button>Pay $1,268.00</button>'],
    ['cancel', '<button>Pay now</button><button type="button">Cancel</button>'],
    ['submit input', '<input type="submit" value="Pay now">'],
    ['ampersand', '<button>Pay &amp; place order</button>'],
    ['count', '<button>Place order (3 items)</button>'],
    ['wrapper', undefined, '<div><input id="promo"></div>'],
    ['for', undefined, '<label for="x1">Promo code</label><input id="x1">'],
    ['suffix', undefined, '<input id="discount-code-input">'],
    ['discount', undefined, undefined, 'Apply discount'],
    ['promo code', undefined, undefined, 'Apply promo code'],
  ]) await t.test(name, async () => {
    const html = payment.slice(0, payment.indexOf('<button id="pay">')) +
      `${field}<button id="go" type="button">${apply}</button>${end}</form>`;
    const f = await b.start(doc(html, 'document.querySelector("#go").onclick=()=>document.body.dataset.applied="yes"'), 'Apply discount');
    const result = await f.act([{ do: 'click', ref: f.ref(apply, await f.read()) }]);
    assert.equal(await f.page.evaluate(() => document.body.dataset.applied), 'yes', result.text);
    await f.safe();
  });
});
