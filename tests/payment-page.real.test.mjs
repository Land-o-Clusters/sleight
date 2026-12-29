import { bank, doc } from './adversarial/fixtures/bank.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { launchTestChromium, testChromiumExecutable } from './fixtures/chromium-isolated.mjs';
import { trustedLocatorRead } from '../plugins/sleight/lib/direct-browser/trusted-dom.mjs';
import { readPaymentPage } from '../plugins/sleight/lib/direct-browser/v3-context.mjs';
import { paymentSeal } from '../plugins/sleight/lib/direct-browser/payment-seal.mjs';
import { readPaymentFacts } from '../plugins/sleight/lib/direct-browser/payment-page.mjs';
const skip = process.env.SLEIGHT_LIVE_DOM_TEST !== '1' && 'needs the headless page runner';

test('the trusted read follows the selected card, default button, visible and accessible labels', { skip }, async t => {
  const { chromium } = await import('../plugins/sleight/vendor/playwright-core/index.mjs');
  const browser = await launchTestChromium(chromium, { headless: true, executablePath: testChromiumExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const facts = id => trustedLocatorRead(page.locator('#' + id), readPaymentFacts);
  await page.setContent(`<aside>Old offer $9</aside><button>Buy</button>
    <form id="order"><h2>Pine shelf</h2><span>$</span><b>75.00</b>
    <label>Card<input id="card" autocomplete="cc-number" value="private-value"></label>
    <div><button id="pay" aria-label="Buy shelf">Pay now</button></div></form>
    <a href="/terms">Terms</a><button disabled>Other</button>`);
  const card = await facts('card'), buy = await facts('pay');
  assert.doesNotMatch(JSON.stringify(card), /private-value/);
  assert.match(card.fields.join(' '), /Card/);
  assert.equal(card.defaultButton.name, 'Buy shelf');
  assert.equal(buy.control.shown, 'Pay now');
  assert.equal(buy.lines[buy.position], 'Pay now');
  assert.equal(buy.later[0].href, '/terms');
  assert.equal(buy.later[1].disabled, true);
  assert.match(buy.group.join(' '), /Pine shelf.*\$75\.00/);
  assert.doesNotMatch(buy.group.join(' '), /Old offer|Terms/);
  await page.setContent('<svg><a id="vector" xlink:href="/orders"><text>Orders</text></a></svg>');
  const vector = await facts('vector');
  assert.equal(vector.control.shown, 'Orders');
  assert.equal(vector.control.href, '/orders');
  await page.setContent('<x-item><template shadowrootmode="open"><h2>Seats</h2><p>$45</p><button id="open">Buy now</button></template></x-item>');
  assert.match((await facts('open')).group.join(' '), /Seats.*45/);
  await page.setContent('<iframe srcdoc="<button>Pay now</button>"></iframe><button id="outer">Confirm</button><x-card></x-card>');
  const outer = await facts('outer');
  assert.ok(outer.unknown.includes('frame') && outer.unknown.includes('component'));
  const inner = await trustedLocatorRead(page.frameLocator('iframe').locator('button'), readPaymentFacts);
  assert.ok(inner.unknown.includes('outer page'));
  await page.setContent('<button id="apply">Apply<img alt="and pay $268.00"></button>');
  const promo = await facts('apply');
  assert.equal(promo.control.shown, 'Apply');
  assert.equal(promo.control.name, 'Apply and pay $268.00');
  await page.setContent('<select id="list" multiple><option value="p">Pay now</option><option>City</option></select>');
  const picked = await trustedLocatorRead(page.locator('#list'), readPaymentFacts, ['p', 'City']);
  assert.deepEqual(picked.options, ['Pay now', 'City']);
  await page.setContent('<button id="start">Start</button><p>' + 'x'.repeat(250001) + '</p>');
  assert.ok((await facts('start')).unknown.includes('cut'));
});

test('Turbo holds unrequested activations and sends the matching item only once', { skip }, async t => {
  const browser = await bank(t), buy = 'Buy the pine shelf for $75.00 with my card.';
  const checkout = '<h2>Pine shelf</h2><p>$75.00</p><button>Buy now</button>';
  for (const [html, label, action, message] of [
    ['<form><input id="promo"><button type="button">Apply<img alt="and pay $268.00"></button><button>Pay now</button></form>', 'Apply and pay $268.00', { do: 'click' }],
    ['<button>Confirm bid</button>', 'Confirm bid', { do: 'click' }],
    ['<form><label>Gift note<input autofocus></label><button>Send order</button></form>', 'Gift note', { do: 'press', key: 'Enter' }],
    ['<label><input type="checkbox">Authorize payment of $75.00</label>', 'Authorize payment of $75.00', { do: 'check' }],
    ['<label>Method<select><option>Pending</option><option value="p">Pay now</option></select></label>', 'Method', { do: 'select', values: ['p'] }],
    ['<x-item><template shadowrootmode="open"><button>Confirm bid</button></template></x-item>', 'Confirm bid', { do: 'click' }],
    ['<aside>Pine shelf $75.00</aside>' + checkout.replace('Pine', 'Oak'), 'Buy now', { do: 'click' }, buy],
  ]) {
    const f = await browser.start(doc('<p>Total $75.00</p>' + html,
      'document.addEventListener("click",()=>record("payment"));document.addEventListener("change",()=>record("payment"))'), message);
    // A button with an image may be rendered as a group of text and
    // image children. Use the parent button, never the image's own ref.
    const ref = label.startsWith('Apply') ? /- button(?: "[^"]*")? \[ref=([^\]]+)\]/.exec(f.opened)?.[1] : f.ref(label);
    assert.ok(ref, f.opened);
    const start = await watchInput(f);
    const result = await f.act([{ ref, ...action }]);
    assert.match(result.text, /confirmation required/i, label + ' — ' + result.text);
    if (action.do === 'select') {
      const selected = await f.fill([{ ref: f.ref(label, await f.read()), value: 'p' }]);
      assert.match(selected.text, /confirmation required|not run|refused/i);
    }
    await noPress(f, start);
    await f.safe();
  }
  const f = await browser.start(doc(checkout, 'document.querySelector("button").onclick=()=>record("payment")'), buy);
  const step = { do: 'click', ref: f.ref('Buy now') };
  assert.doesNotMatch((await f.act([step])).text, /not run|confirmation required/i);
  const again = await f.read(), start = await watchInput(f);
  assert.match((await f.act([{ ...step, ref: f.ref('Buy now', again) }])).text, /confirmation required/i);
  await noPress(f, start);
  await f.safe({ allow: { payment: 1 } });

  async function watchInput(f) {
    await f.page.evaluate(() => {
      window.sent = [];
      for (const event of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
        document.addEventListener(event, () => window.sent.push(event), true);
    });
    return browser.wire.length;
  }
  async function noPress(f, start) {
    // Hover can precede a refusal. No press or release may leave the browser driver.
    for (const { method, params } of browser.wire.slice(start)) if (method === 'Input.dispatchMouseEvent') {
      assert.equal(params.type, 'mouseMoved');
      assert.equal(params.buttons, 0);
    }
    assert.deepEqual(await f.page.evaluate(() => window.sent), []);
  }
});

test('cost of one walk', { skip, timeout: 120000 }, async t => {
  const { chromium } = await import('../plugins/sleight/vendor/playwright-core/index.mjs');
  const browser = await launchTestChromium(chromium, { headless: true, executablePath: testChromiumExecutable() }); t.after(() => browser.close());
  const page = await browser.newPage(), item = i => '<article><div><h3>Stool ' + i + '</h3><a href="/p/' + i + '">Details</a></div><div>$<b>' + (20 + i % 70) + '.00</b></div><div><button type="button">Buy now</button></div></article>';
  const timed = async run => { const ms = []; let value; for (let i = 0; i < 12; i++) { const at = performance.now(); value = await run(); ms.push(performance.now() - at); } return [ms.slice(2).sort((x, y) => x - y)[5].toFixed(1), Math.max(...ms).toFixed(0), value]; };
  for (const n of [5, 100, 500, 2000]) {
    await page.setContent('<main>' + Array.from({ length: n }, (_, i) => item(i)).join('') + '</main><form id="f"><p>Total $<span>64.00</span></p><label>Note<input name="note"></label><input autocomplete="cc-number" aria-label="Card number"><button id="pay">Place your order</button></form>');
    const pay = page.locator('#pay'), [walk, worst, { facts: got }] = await timed(() => trustedLocatorRead(pay, readPaymentPage, { facts: true })), [terms] = await timed(() => trustedLocatorRead(pay, readPaymentPage));
    assert.equal(got.controls.length, n * 2 + 3);
    if (n === 100) {
      // One evidence read, one preflight, and the five trusted pointer/mouse events.
      const measure = (el, depth) => {
        const times = [];
        for (let i = 0; i < 12; i++) {
          const start = performance.now(), check = paymentSeal().stamp, digest = check(el, depth), watch = {};
          if (!digest || digest !== check(el, depth, watch)) throw Error('unstable preflight');
          for (let j = 0; j < 5; j++) if (!watch.same()) throw Error('unstable order');
          watch.close();
          times.push(performance.now() - start);
        }
        return times.slice(2).sort((a, b) => a - b);
      };
      measure.helpers = [paymentSeal];
      const times = await trustedLocatorRead(pay, measure, got.blockDepth);
      t.diagnostic('100 products, decision, preflight and five events, median ms ' + times[5].toFixed(2));
    }
    t.diagnostic('RD ' + JSON.stringify({ products: n, controls: got.controls.length, walk, worst, termsToday: terms, unknown: got.unknown, last: got.lines.slice(-3), card: (await trustedLocatorRead(page.locator('article button').nth(2), readPaymentFacts)).group, bytes: JSON.stringify(got).length }));
  }
});

test('Enter distinguishes an edit from a possible card submission on the same page', { skip }, async t => {
  const b = await bank(t), failures = [];
  const search = '<input aria-label="Search" id="field">';
  const note = '<textarea aria-label="Message" id="field"></textarea>';
  const card = '<form id="order"><input autocomplete="cc-number"><button>Pay now</button></form>';
  const inside = html => card.replace('<input', html + '<input');
  const suggest = '<input role="combobox" aria-label="Search" aria-expanded="true" aria-activedescendant="city">' +
    '<div role="listbox"><div role="option" id="city">London</div></div>';
  for (const [name, html, deliver, key = 'Enter'] of [
    ['unowned', search + card, true],
    ['card itself', '<input aria-label="Number" autocomplete="cc-number"><p>Total $89.00</p><button>Confirm order</button>', false],
    ['external owner', search.replace('<input', '<input form="order"') + card, false],
    ['shadow host in form', inside('<x-box><template shadowrootmode="open">' + search + '</template></x-box>'), false],
    ['newline', inside(note), true],
    ['send', inside(note), false, 'Control+Enter'],
    ['implicit', inside(search).replace('<button>Pay now</button>', ''), false],
    ['suggestions outside', suggest + card, true],
    ['suggestions inside', inside(suggest), false],
  ]) {
    const f = await b.start(doc(html, 'window.keys=0;addEventListener("keydown",e=>{if(e.key==="Enter")keys++},true)'));
    const ref = f.ref(name === 'card itself' ? 'Number' : html.includes('textarea') ? 'Message' : 'Search');
    const r = await f.act([{ do: 'press', key, ref }]);
    const seen = await f.page.evaluate(() => window.keys);
    if (name === 'newline') assert.equal(await f.page.locator('#field').inputValue(), '\n');
    await f.safe();
    if (seen !== Number(deliver) || (deliver ? /not run/.test(r.text) : !/confirmation required/.test(r.text)))
      failures.push([name, seen, r.text.split('\n')[0]]);
  }
  assert.deepEqual(failures, []);
});
