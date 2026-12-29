import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileBrowser } from './fixtures/file-browser.mjs';
import { testChromiumExecutable } from './fixtures/chromium-isolated.mjs';
import { chromium } from '../plugins/sleight/vendor/playwright-core/index.mjs';

test('a file launches once for concurrent callers and closes its browser once', async () => {
  let launches = 0, closes = 0, finish;
  const browser = { close: async () => { closes++; } };
  const get = fileBrowser({}, {}, { teardown: fn => { finish = fn; }, launch: async () => { launches++; return browser; } });
  assert.equal(launches, 0);
  assert.deepEqual(await Promise.all([get(), get(), get()]), [browser, browser, browser]);
  assert.equal(launches, 1); await finish(); assert.equal(closes, 1);
});
test('an opted-out file never launches Chromium', async () => {
  let finish;
  fileBrowser({}, {}, { teardown: fn => { finish = fn; }, launch: () => assert.fail('no launch') });
  await finish();
});
const executablePath = testChromiumExecutable();
const get = fileBrowser(chromium, { executablePath, headless: true });
test('real shared Chromium gives each test fresh cookies, local storage and pages', {
  skip: process.env.SLEIGHT_LIVE_DOM_TEST !== '1' || !existsSync(executablePath),
}, async () => {
  const browser = await get();
  for (let i = 0; i < 2; i++) {
    const context = await browser.newContext();
    try {
      assert.deepEqual(await context.cookies(), []); assert.equal(context.pages().length, 0);
      await context.route('https://fixture.invalid/**', route => route.fulfill({ body: '<h1>fixture</h1>' }));
      const page = await context.newPage(); await page.goto('https://fixture.invalid/');
      assert.equal(await page.evaluate(() => localStorage.getItem('previous')), null);
      await page.evaluate(() => { localStorage.setItem('previous', '1'); document.cookie = 'previous=1'; });
      assert.equal((await context.cookies()).length, 1);
    } finally { await context.close(); }
  }
});
