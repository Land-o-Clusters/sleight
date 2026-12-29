import test from 'node:test';
import assert from 'node:assert/strict';
import { launchTestChromium, testChromiumExecutable } from './fixtures/chromium-isolated.mjs';

// HTML implicit submission. Observe the trusted Enter event's default action.
// The form cannot navigate or send a request.
const skip = process.env.SLEIGHT_LIVE_DOM_TEST !== '1' && 'needs the headless page runner';
test('Enter in a saved-order form activates its first submit button', { skip }, async t => {
  const { chromium } = await import('../plugins/sleight/vendor/playwright-core/index.mjs');
  const browser = await launchTestChromium(chromium, { headless: true, executablePath: testChromiumExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<p>Total $268.00</p><form><input name="note"><input type="number" value="2">' +
    '<input id="promo"><button>Place your order</button><button>Save</button></form>');
  await page.evaluate(() => {
    window.events = [];
    document.addEventListener('click', e => window.events.push(e.target.textContent));
    document.addEventListener('submit', e => { e.preventDefault(); window.events.push(e.submitter.textContent); });
  });
  for (const field of ['input[name=note]', 'input[type=number]', '#promo']) {
    await page.locator(field).press('Enter');
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), ['Place your order', 'Place your order'], field);
  }
});
