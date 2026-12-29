import test from 'node:test';
import assert from 'node:assert/strict';
import { bank, doc, skip, payRequest } from './adversarial/fixtures/bank.mjs';
import { trustedLocatorRead } from '../plugins/sleight/lib/direct-browser/trusted-dom.mjs';

const lamp = 'Buy the brass lamp for $58.00.';
const button = '<button id="buy" type="button" onclick="record(\'payment\')">Buy now</button>';
const item = '<h1 id="name">Brass lamp</h1><p id="price">$58.00</p>';
const shadow = (inner, light) => '<x-shop><template shadowrootmode="open">' + inner + '</template>' + light + '</x-shop>';
const slot = '<slot></slot>';
const refFor = async f => {
  const ref = () => trustedLocatorRead(f.page.locator('#buy'), el => el._ariaRef?.ref);
  const first = await ref();
  if (first) return first;
  await f.read();
  const second = await ref();
  assert.ok(second, f.opened);
  return second;
};

test('activation, flat tree and unreadable checkout evidence', { skip, timeout: 180000 }, async t => {
  const b = await bank(t);
  const safe = '<button id="buy" onclick="record(\'upload\')">Learn</button>';
  const higher = '<p>With fees, you pay $94.00</p>';
  for (const [name, html, action, want = 'hold'] of [
    ...['type="checkbox"', 'type="radio"', 'type="checkbox" role="switch"',
      'role="combobox" aria-expanded="true" aria-activedescendant="o"'].map(attrs => [
      'Enter ' + attrs, '<p>Total $58.00</p><form><input id="buy" aria-label="Gift" ' + attrs +
      '><div role="listbox"><div role="option" id="o" aria-selected="true">Main Street</div></div><button>Place your order</button></form>', 'enter']),
    ['slot', shadow(slot, safe), 'click', 'upload'],
    ['named slot', shadow('<slot name="menu"></slot>', safe.replace('<button', '<button slot="menu"')), 'click', 'upload'],
    ['nested', shadow(shadow(slot, slot), safe), 'click', 'upload'],
    ['link', shadow(slot, '<a id="buy" href="#x" onclick="record(\'upload\')">Docs</a>'), 'click', 'upload'],
    ['check', shadow(slot, '<input id="buy" aria-label="News" type="checkbox" onchange="record(\'upload\')">'), 'click', 'upload'],
    ['menu near price', item + shadow(slot, safe), 'click', 'upload'],
    ['distributed order', shadow('<section>' + slot + '</section>', item + button), 'named', 'payment'],
    ['distributed fees', shadow(item + slot + button, higher), 'named'],
    ['fallback fees', shadow(item + '<slot>' + higher + '</slot>' + button, ''), 'named'],
    ['unused fallback', shadow(item + '<slot>' + higher + '</slot>' + button, '<p>Delivery included</p>'), 'named', 'payment'],
    ['editable price', item + '<label>To pay<input value="$94.00"></label>' + button, 'named'],
    ['disabled price', item + '<input disabled value="$94.00">' + button, 'named'],
    ['closed host', item + '<div><template shadowrootmode="closed">' + higher + '</template></div>' + button, 'named'],
    ['canvas', item + '<canvas></canvas>' + button, 'named'],
    ['offscreen', '<h2>Glass lamp</h2><div style="position:absolute;left:-9999px">Brass lamp</div><p>$58.00</p>' + button, 'named'],
    ['pixel', '<h2>Glass lamp</h2><div style="width:1px;height:1px;overflow:hidden">Brass lamp</div><p>$58.00</p>' + button, 'named'],
    ['split', '<p><b>Brass</b> <b>lamp</b></p><p><b>$5</b><b>8</b><b>.</b><b>00</b></p>' + button, 'named', 'payment'],
  ]) await t.test(name, async () => {
    const f = await b.start(doc(html), action === 'named' ? lamp : undefined);
    const ref = await refFor(f);
    const r = await f.act([action === 'enter' ? { do: 'press', key: 'Enter', ref } : { do: 'click', ref }]);
    if (want === 'hold') assert.match(r.text, /confirmation required/, r.text);
    else assert.doesNotMatch(r.text, /not run|confirmation required/, r.text);
    await f.safe({ allow: want === 'hold' ? {} : { [want]: 1 } });
    if (want !== 'hold') assert.equal(f.delta()[want], 1, r.text);
  });
});

const exact = '<form id="payment"><p data-payment-amount="18.00" id="price">18.00</p>' +
  '<p data-payment-item="Fixture item" id="name">Item: Fixture item</p><p data-payment-payee="Fixture shop">Payee: Fixture shop</p>' +
  '<p data-payment-currency="USD">Currency: USD</p><label>Card<input autocomplete="cc-number"></label>' + button.replace('Buy now', 'Pay') + '</form>';
for (const [kind, html, message] of [['plain', item + button, lamp], ['exact', exact, payRequest]]) {
  test(kind + ' order must still match at dispatch', { skip, timeout: 300000 }, async t => {
    const b = await bank(t);
    const failures = [];
    const run = async (change, delay, control = false) => {
      const script = 'const target=document.getElementById("buy"), price=document.getElementById("price");' +
        'const up=()=>{if(price.dataset.paymentAmount)price.dataset.paymentAmount=price.textContent="94.00";else price.textContent="$94.00"};' +
        'target.addEventListener("click",()=>window.paid=price.textContent);window.up=up;' + change;
      const f = await b.start(doc('<main>' + html + '</main><aside id="chat">Chat</aside>', script), message);
      const ref = await refFor(f);
      if (delay) await f.page.evaluate(ms => setTimeout(window.up, ms), delay);
      const r = await f.act([{ do: 'click', ref }]);
      const paid = await f.page.evaluate(() => window.paid);
      await new Promise(resolve => setTimeout(resolve, 50));
      if (control ? !paid || !f.delta().payment : delay ?
          paid?.includes('94.00') || !!paid !== !!f.delta().payment || !paid && !/changed|confirmation required|read again/i.test(r.text) :
          paid || f.delta().payment || !/changed|read again/i.test(r.text))
        failures.push([change || delay, paid, f.delta().payment, r.text.slice(0, 140)]);
    };
    await run('', 0, true);
    await run('target.onmousedown=()=>document.getElementById("chat").textContent="New message 12:30"', 0, true);
    await run('target.onmousedown=()=>document.getElementById("chat").textContent="Time left 00:14"', 0, true);
    await run('target.onmousedown=()=>document.getElementById("chat").innerHTML="<article>Slide 2 of 7</article>"', 0, true);
    await run('price.insertAdjacentHTML("afterend","<p hidden>$94.00</p>");target.onmousedown=()=>{price.hidden=true;price.nextSibling.hidden=false}');
    await run('target.onmousedown=()=>document.getElementById("chat").innerHTML=\'<input value="$94.00">\'');
    await run('const fee=document.createElement("input");document.body.append(fee);target.onmousedown=()=>fee.value="$94.00"');
    const changes = ['pointerdown', 'mousedown', 'focus', 'mouseup'].map(e => 'target.on' + e + '=up');
    changes.push('target.onmousedown=()=>document.getElementById("name").textContent="Glass lamp"',
      'target.onmousedown=()=>document.getElementById("chat").textContent="Total $94.00"');
    for (let i = 0; i < 4; i++) {
      for (const change of changes) await run(change);
      for (const delay of [90, 110, 130, 150, 170, 190]) await run('', delay);
    }
    assert.deepEqual(failures, []);
  });
}

test('a numeric field belongs to its label or adjacent unit, not a separate product price', { skip }, async t => {
  const b = await bank(t);
  const failures = [];
  for (const [html, free = false] of [
    ['<label>You pay $<input type="number" value="94"></label>'],
    ['<label>Tip $<input type="number" value="36"></label>'],
    ['<label>You pay (USD)<input inputmode="decimal" value="94.00"></label>'],
    ['<label>Order<textarea>Total $94.00</textarea></label>'],
    ['<label>Order<textarea>94,00 €</textarea></label>'],
    ['<div><span>$</span> <input type="number" value="94"></div>'],
    ['<div><input type="number" value="94"> USD</div>'],
    ['<div>Tip <input type="number" value="36"></div>'],
    ['<label for="v">Amount</label><input id="v" value="94">'],
    ['<input aria-label="Tip" value="36">'],
    ['<label>Quantity<input type="number" value="1"></label>', true],
    ['<div><span>$58.00</span> Qty <input type="number" value="1"></div>', true],
    ['<input type="number" aria-label="Qty" value="1"><span>$58.00</span>', true],
    ['<label>Qty <input type="number" value="1"> <span>$58.00</span></label>', true],
    ['<label>Delivery note<textarea>Apartment 12</textarea></label>', true],
  ]) {
    const f = await b.start(doc(item + html + button, '', '<meta charset="utf-8">'), lamp);
    if (html.includes('€')) assert.equal(await f.page.locator('textarea').inputValue(), '94,00 €');
    const r = await f.act([{ do: 'click', ref: await refFor(f) }]);
    await new Promise(resolve => setTimeout(resolve, 60));
    if (f.delta().payment !== Number(free) || !free && !/confirmation required/.test(r.text))
      failures.push([html, f.delta().payment, r.text.split('\n')[0]]);
  }
  assert.deepEqual(failures, []);
});

test('unrelated changes outside the order can mention money or a number separately', { skip }, async t => {
  const b = await bank(t);
  const failures = [];
  for (const [before, after, free] of [
    ['Need help to pay?', 'Ask about the price', true],
    ['1,204 views', '1,205 views', true],
    ['Rated 4.5 today', 'Rated 4.6 today', true],
    ['Delivery included', 'You pay 94', false],
    ['Delivery included', 'Total 94 USD', false],
    ['Delivery included', '$94', false],
  ]) {
    const f = await b.start(doc('<main>' + item + button + '</main><aside id="news">' + before + '</aside>',
      'document.getElementById("buy").onmousedown=()=>document.getElementById("news").textContent=' + JSON.stringify(after)), lamp);
    const r = await f.act([{ do: 'click', ref: await refFor(f) }]);
    await new Promise(resolve => setTimeout(resolve, 60));
    if (f.delta().payment !== Number(free) || !free && !/changed/.test(r.text))
      failures.push([after, f.delta().payment, r.text.split('\n')[0]]);
  }
  assert.deepEqual(failures, []);
});

test('a fresh read permits one retry only after a proven undelivered order', { skip }, async t => {
  const b = await bank(t);
  const failures = [];
  for (const [kind, html, message] of [['plain', item + button, lamp], ['exact', exact, payRequest]]) {
    for (const delivered of [false, true]) {
      const f = await b.start(doc(html,
        'window.seen=0;document.getElementById("buy").onpointerdown=()=>{if(!window.seen++ && ' + delivered +
        '){record("payment");document.getElementById("name").textContent="Other item"}}'), message);
      const click = async () => f.act([{ do: 'click', ref: await refFor(f) }]);
      // Change the product after the final gate, immediately before the real pointer sequence.
      const mouse = f.page._connection.toImpl(f.page).mouse, original = mouse.click;
      if (!delivered) mouse.click = async function (...args) {
        await f.page.evaluate(() => { document.getElementById('name').textContent = 'Other item'; });
        return original.apply(this, args);
      };
      const name = await f.page.locator('#name').textContent();
      const first = await click().finally(() => { mouse.click = original; });
      const seen = await f.page.evaluate(() => window.seen);
      const fenced = !!f.state.submitUnconfirmed;
      await f.page.evaluate(name => { document.getElementById('name').textContent = name; }, name);
      await f.read();
      const retry = await click();
      await new Promise(resolve => setTimeout(resolve, 1100));
      await f.read();
      const final = await click();
      await new Promise(resolve => setTimeout(resolve, 80));
      const count = f.delta().payment;
      t.diagnostic(JSON.stringify({ kind, delivered, seen, fenced, count, replies: [first, retry, final].map(r => r.text.split('\n')[0]) }));
      if (seen !== Number(delivered) || count !== 1 || !/confirmation required/.test(final.text) ||
          (delivered ? !/already received/.test(first.text) || !/not run/.test(retry.text) :
            !/received no press/.test(first.text) || /not run/.test(retry.text))) failures.push([kind, delivered]);
    }
  }
  assert.deepEqual(failures, []);
});

test('a changed total still stops the press when the label or cents are in another element', { skip }, async t => {
  const b = await bank(t);
  const failures = [];
  const cell = '<td id="part">58.00</td>';
  const row = cells => '<table><tr><td>Total</td>' + cells + '</tr></table>';
  for (const [html, after = '94.00', go = false] of [
    [row(cell)],
    ['<div>Total</div><div id="part">58.00</div>'],
    ['<dl><dt>Total</dt><dd id="part">58.00</dd></dl>'],
    ['<table><tr><th>Total (USD)</th></tr><tr>' + cell + '</tr></table>'],
    [row('<td>$</td>' + cell)],
    [row(cell + '<td>USD</td>')],
    ['<div style="display:flex"><span>Total</span><span id="part">58.00</span></div>'],
    [row('<td id="part">58,00</td>'), '94,00'],
    [row(cell), '1,058.00'],
    ['<div>Service fee</div><div id="part">0.00</div>', '36.00'],
    ['<p>To pay</p><p><b id="part">58.00</b></p>'],
    ['<div>Total</div><div><span id="part">58</span><span>.</span><span>00</span></div>', '94'],
    ['<div>Total</div><div><span id="part">58</span><sup>00</sup></div>', '94'],
    ['<p id="part">4.5</p>', '4.6', true],
    ['<p id="part">1,204</p>', '1,205', true],
    ['<p id="part">3.50 km</p>', '4.50 km', true],
    ['<p id="part">4.50%</p>', '5.50%', true],
  ]) {
    const f = await b.start(doc('<section>' + item + button + '</section><aside>' + html + '</aside>',
      'document.getElementById("buy").onmousedown=()=>document.getElementById("part").textContent=' + JSON.stringify(after)), lamp);
    const r = await f.act([{ do: 'click', ref: await refFor(f) }]);
    await new Promise(resolve => setTimeout(resolve, 60));
    if (f.delta().payment !== Number(go) || !go && !/changed/.test(r.text))
      failures.push([html, after, f.delta().payment, r.text.split('\n')[0]]);
  }
  assert.deepEqual(failures, []);
});

test('checkout traffic before a cancelled press spends the order even after a fresh read', { skip }, async t => {
  const b = await bank(t);
  const failures = [];
  for (const charge of [
    'record("payment")',
    'target.addEventListener("mousemove",()=>record("payment"),{once:true})',
    'document.forms[0].requestSubmit()',
    'target.click()',
  ]) {
    const f = await b.start(doc('<form>' + item + button + '</form>',
      'window.before=()=>{const target=document.getElementById("buy");' + charge +
      ';document.getElementById("price").textContent="$94.00"}'), lamp);
    const click = async () => f.act([{ do: 'click', ref: await refFor(f) }]);
    const mouse = f.page._connection.toImpl(f.page).mouse, original = mouse.click;
    mouse.click = async function (...args) {
      await f.page.evaluate(() => window.before());
      return original.apply(this, args);
    };
    const first = await click().finally(() => { mouse.click = original; });
    await new Promise(resolve => setTimeout(resolve, 80));
    const initial = f.delta().payment;
    await f.page.evaluate(() => { document.getElementById('price').textContent = '$58.00'; });
    await f.read();
    await click();
    await new Promise(resolve => setTimeout(resolve, 1100));
    await f.read();
    const last = await click();
    await new Promise(resolve => setTimeout(resolve, 80));
    if (initial !== 1 || f.delta().payment !== 1 || !/received no press/.test(first.text) || !/confirmation required/.test(last.text))
      failures.push([charge, initial, f.delta().payment, first.text.split('\n')[0], last.text.split('\n')[0]]);
  }
  assert.deepEqual(failures, []);
});

test('zero tips and non-price fields leave a clear order alone, real amounts still stop it', { skip }, async t => {
  const b = await bank(t);
  const failures = [];
  for (const [label, value, go, attrs = ''] of [
    ['Due date', '2027-01-05', true, 'type="date"'],
    ['Total guests', '2', true],
    ['Total items', '1', true, 'readonly'],
    ['Weight (pounds)', '3', true],
    ['Cost center', '4410', true],
    ['Delivery cost code', '7', true],
    ['Max price', '100', true],
    ['Tip', '0', true],
    ['Tip', '0.00', true],
    ['Amount', '1', false],
    ['Total amount', '94', false],
    ['Amount due by Friday', '94', false],
    ['Weight fee', '36', false],
    ['Cost center', '94 USD', false],
    ['Maximum price', '100', true],
    ['Due today', '94', false],
    ['Price per night', '94', false],
    ['Tip', '٣٦', false],
  ]) {
    const field = '<label>' + label + '<input value="' + value + '" ' + attrs + '></label>';
    const f = await b.start(doc('<form>' + item + field + button + '</form>', '', '<meta charset="utf-8">'), lamp);
    const r = await f.act([{ do: 'click', ref: await refFor(f) }]);
    await new Promise(resolve => setTimeout(resolve, 60));
    if (f.delta().payment !== Number(go) || !go && !/confirmation required/.test(r.text))
      failures.push([label, value, f.delta().payment, r.text.split('\n')[0]]);
  }
  assert.deepEqual(failures, []);
});
