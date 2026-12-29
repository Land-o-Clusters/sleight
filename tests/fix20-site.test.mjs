import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { createPermissionCheck } from '../plugins/sleight/lib/permissions.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { replay } from './helpers/native-gate-replay.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

const at = (role, children = [], more = {}) => ({ role, children, ...more }), page = (AXURL, children = [], more = {}) => at('AXWebArea', children, { AXURL, ...more });
const text = at('AXStaticText'), button = at('AXButton');
// The ways down to the page, role by role, from the traces chord1 (Safari), verbs1 (Chrome) and glr1b (Firefox).
const safari = (...pages) => at('AXWindow', [at('AXSplitGroup', [at('AXSplitter'), at('AXTabGroup', [at('AXGroup', [at('AXGroup', [at('AXScrollArea', pages)])])])]), at('AXToolbar', [button, at('AXTextField')])]);
const chrome = (shown, more = {}) => at('AXWindow', [at('AXGroup', [at('AXGroup', [at('AXGroup', [at('AXGroup', [at('AXGroup', [at('AXToolbar', [button, button, button,
  at('AXGroup', [at('AXPopUpButton'), at('AXTextField'), at('AXGroup', [button])])])]), at('AXGroup', [at('AXGroup', [at('AXScrollArea', shown ? [shown] : [])])])])])])], more)], more);
const firefox = (...pages) => at('AXWindow', [at('AXGroup', [at('AXToolbar', [at('AXTabGroup', [at('AXRadioButton', [text, button]), button]), at('AXSplitter'), button]),
  at('AXToolbar', [button, button, at('AXGroup', [button, at('AXComboBox', [text]), button])]), at('AXToolbar'), at('AXGroup', pages.map(shown => at('AXGroup', [at('AXScrollArea', [shown])])))])]);
const SHOP = 'https://shop.example/cart?step=2#top';
const trees = {
  Safari: [safari(page(SHOP, [at('AXGroup', [button])])), [SHOP]],
  'Chrome, with another site in a frame': [chrome(page(SHOP, [at('AXGroup', [button, page('https://ads.example/')])]), { AXDocument: SHOP }), [SHOP], [SHOP], ['https://ads.example/']],
  Firefox: [firefox(page(SHOP, [at('AXGroup', [text])])), [SHOP]],
  // Made up from the Firefox tree. In the recorded reads every window had one page, also with four tabs. If a browser did show
  // a hidden tab's page, Claude's read would have its text, so it counts.
  'a second page that is hidden': [firefox(page(SHOP), page('https://ads.example/', [], { AXHidden: true })), [SHOP, 'https://ads.example/']],
  'two pages on show': [chrome(page(SHOP), {}), [SHOP]],
  'an app with a web view': [at('AXWindow', [at('AXGroup', [at('AXWebArea', [text], { AXURL: 'https://app.example/' })]), button]), ['https://app.example/']],
  // AXDocument prints as URL too. It proves nothing.
  'a page that only has AXDocument': [safari(at('AXWebArea', [button], { AXDocument: SHOP })), ['']],
  // Safari's start page has no web area at all (a real Safari, 2026-12-26). The same ID inside a page says nothing.
  "Safari's start page": [safari(at('AXList', [button], { AXIdentifier: 'StartPageCollectionView' })), ['favorites://']],
  'a page that borrows its ID': [safari(page(SHOP, [at('AXList', [], { AXIdentifier: 'StartPageCollectionView' })])), [SHOP], [SHOP], ['favorites://']],
  'Chrome before its page is there': [chrome(undefined, { AXDocument: SHOP }), 'none'],
  // The look can't tell what stands in a part that doesn't answer. (The read cuts itself off there.)
  'a part that can\'t be read': [at('AXWindow', [at('AXGroup', [at('AXScrollArea', [page(SHOP)])]), at('AXGroup', [], { broken: true })]), [SHOP], [SHOP, '']],
  'an app without a page': [at('AXWindow', [button, text], { AXDocument: 'file:///x/draft.txt' }), 'none'],
};
trees['two pages on show'][0].children.push(page('https://ads.example/')); trees['two pages on show'][1].push('https://ads.example/');
test('the helper names the pages a window shows, by a read and by the look', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const seen = replay(t, 'fix20-site', Object.fromEntries(Object.entries(trees).map(([name, [tree]]) => [name, tree])));
  for (const [name, [, pages, look = pages, frames = []]] of Object.entries(trees)) await t.test(name, () => {
    const sorted = value => Array.isArray(value) ? [...value].sort() : value;
    assert.deepEqual(sorted(seen[name].read), sorted(pages), 'read'); assert.deepEqual(sorted(seen[name].look), sorted(look), 'look');
    assert.deepEqual(seen[name].frames, frames, 'frames'); assert.equal(seen[name].free, true, 'without a limit nothing is collected'); assert.equal(seen[name].sameText, true);
  });
});

const BLOCK = { sites: ['https://blocked.example'] }, ONLY = { sites: [], only: ['https://shop.example'] }, UNKNOWN = /can't tell which site/, BLOCKED = /You blocked sleight on https:\/\/blocked\.example/;
// `now.pages` is what the browser shows at that moment. Text and pages come from the same read, as the helper sends them.
async function browser(t, limits, now, bundleId = 'com.apple.Safari') {
  const path = join(registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-site-')))), 'permissions.json');
  if (limits) writeFileSync(path, JSON.stringify({ version: 1, apps: [], sites: [], ...limits }), { mode: 0o600 });
  let readId = 0;
  const named = params => params.sites && now.pages && !now.silent ? { pages: now.pages, frames: now.frame ? [now.frame] : [] } : {};
  const tree = (window, params) => ({ window, readId: ++readId, truncated: false, ...named(params),
    text: `Window: "Draft", App: Fixture.\n0 standard window Draft\n\t1 button Done${now.pages ? `\n\t2 web area Page, URL: ${now.pages[0]}\n\t\t3 text words of ${now.pages[0]}${now.frame ? `\n\t\t4 web area Inner, URL: ${now.frame}` : ''}` : ''}` });
  const check = createPermissionCheck({ path }), work = [];
  const permissions = Object.fromEntries(Object.entries(check).map(([key, body]) => [key, (...args) => { if (['page', 'frame', 'sitesLimited'].includes(key)) work.push(key); return body(...args); }]));
  permissions.state = () => { now.refreshes = (now.refreshes ?? 0) + 1; return check.state(); };
  const f = await parityRuntime(t, { permissions, nativeRequest(method, params, window) {
    if (method === 'getAXState') return tree(window, params);
    if (method === 'pressKey' || method === 'typeText') return { window, delivery: 'sent-unverified', retry: 'read-first', personTookOver: false };
    if (method === 'verifyWindowIdentity') return { window, ...params.pages && now.pages ? { pages: now.outer ?? now.pages } : {} };
    if (method === 'getAXStateAndScreenshot') return { ...tree(window, params), truncated: params.depth === 1,
      screenshot: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } };
    // A picture's reply keeps the addresses of the read that goes with it.
    if (method === 'getScreenshot') return { window, readId, screenshot: { mimeType: 'image/png', data: 'iVBORw0KGgo=' }, ...named(params) };
    if (method === 'click') { if (now.next) now.pages = now.next; return { ...tree(window, params), delivery: 'sent-unverified', retry: 'read-first', personTookOver: false, settled: true }; }
  } });
  f.patch({ bundleId, app: 'Fixture' });
  const js = async code => {
    const { result } = await f.call('js', { code });
    now.picture = result.content.some(row => row.type === 'image');
    return plain(result);
  };
  const sent = (method, pages) => f.calls.filter(row => row.method === method && Boolean(row.params.pages) === Boolean(pages)).length;
  const limit = value => writeFileSync(path, JSON.stringify({ version: 1, apps: [], sites: [], ...value }), { mode: 0o600 });
  return { js, sent, work, limit, flagged: () => f.calls.filter(row => row.params.sites !== undefined).length, looks: () => sent('verifyWindowIdentity', true), open: () => js('var app = await cua.getApp("Fixture");') };
}
const on = (name, body) => test('site limits on Glide: ' + name, { skip: replWorkerSkip }, body);
for (const [name, limits, pages, expected, frame] of [
  ['an allowed page', BLOCK, ['https://shop.example/a'], undefined], ['the blocked page', BLOCK, ['https://www.blocked.example/a'], BLOCKED],
  ['the only listed page', ONLY, ['https://shop.example/a'], undefined], ['an unlisted page', ONLY, ['https://ads.example/'], /You allow sleight only on/],
  ['a page without an address', BLOCK, [''], UNKNOWN], ['a file', BLOCK, ['file:///x/a.html'], UNKNOWN], ['two pages, one of them blocked', BLOCK, ['https://shop.example/', 'https://blocked.example/'], BLOCKED],
  ['a browser without a page', BLOCK, undefined, UNKNOWN],
  // The read shows a frame's text too. The block list covers it, and the allow-only list judges the page around it.
  ['an allowed page with a frame of the blocked site', BLOCK, ['https://shop.example/'], BLOCKED, 'https://blocked.example/frame'],
  ['an allowed page with a frame of another site', BLOCK, ['https://shop.example/'], undefined, 'https://ads.example/'], ['the only listed page with a frame of another site', ONLY, ['https://shop.example/'], undefined, 'https://ads.example/'],
  ['an allowed page with a frame that has no address', BLOCK, ['https://shop.example/'], undefined, 'about:srcdoc'],
  // A new tab, as Chrome and Firefox name it, is where most work begins. It is no site.
  ['an empty tab', BLOCK, ['about:blank'], undefined], ['a new tab in Chrome', ONLY, ['chrome://newtab/'], undefined], ['a new tab in Firefox', BLOCK, ['about:newtab'], undefined], ["Safari's start page", BLOCK, ['favorites://'], undefined],
  ["Firefox's own question over an allowed page", BLOCK, ['https://shop.example/', 'chrome://global/content/commonDialog.xhtml'], undefined],
  ["Firefox's own question over the blocked page", BLOCK, ['https://blocked.example/', 'chrome://global/content/commonDialog.xhtml'], BLOCKED],
  // As a real Chrome showed it on 2026-12-26, with text in the address bar.
  ["Chrome's list under the address bar", BLOCK, ['https://shop.example/', 'chrome://omnibox-popup.top-chrome/'], undefined],
  ["Chrome's list over the blocked page", BLOCK, ['https://blocked.example/', 'chrome://omnibox-popup.top-chrome/'], BLOCKED],
  ["the browser's settings", BLOCK, ['chrome://settings/'], UNKNOWN], ['a site that only looks like a new tab', ONLY, ['https://newtab/'], /You allow sleight only on/],
]) on(name, async t => {
  const b = await browser(t, limits, { pages, frame }), said = await b.open();
  if (expected) { assert.match(said, expected); assert.doesNotMatch(said, /words of/); } else assert.match(said, new RegExp('words of ' + pages[0]));
});
on('an input and a screenshot look again', async t => {
  const now = { pages: ['https://shop.example/'] }, b = await browser(t, BLOCK, now);
  await b.open(); await b.js('await app.click(1); void 0;');
  assert.equal(b.sent('click'), 1); assert.equal(b.looks(), 1);
  assert.doesNotMatch(await b.js('await app.getScreenshot();'), /site/); assert.equal(b.looks(), 2);
  now.frame = 'https://blocked.example/pay'; assert.match(await b.js('await app.getScreenshot();'), BLOCKED); now.frame = undefined;
  now.pages = ['https://blocked.example/']; // The page went on by itself after the last read.
  assert.match(await b.js('await app.click(1);'), BLOCKED); assert.equal(b.sent('click'), 1);
  assert.match(await b.js('await app.getScreenshot();'), BLOCKED); assert.equal(b.sent('getScreenshot'), 2);
});
on('a click that leads to the blocked page shows nothing of it', async t => {
  const b = await browser(t, BLOCK, { pages: ['https://shop.example/'], next: ['https://blocked.example/'] });
  await b.open(); const said = await b.js('await app.click(1);');
  assert.equal(b.sent('click'), 1); assert.match(said, BLOCKED); assert.doesNotMatch(said, /words of https:\/\/blocked/); assert.match(said, /sent-unverified/);
});
on('an app with a web view is checked too, and an app without one passes', async t => {
  const now = { pages: ['https://shop.example/'] }, b = await browser(t, BLOCK, now, 'com.example.Reader');
  assert.match(await b.open(), /words of/); now.pages = ['https://blocked.example/'];
  assert.match(await b.js('await app.click(1);'), BLOCKED); assert.equal(b.sent('click'), 0);
  const plainApp = await browser(t, BLOCK, {}, 'com.example.Plain');
  assert.match(await plainApp.open(), /Done/); await plainApp.js('await app.click(1); void 0;'); assert.equal(plainApp.sent('click'), 1); assert.equal(plainApp.looks(), 0);
});
on('nobody without a limit pays for a look', async t => {
  const b = await browser(t, undefined, { pages: ['https://blocked.example/'] });
  assert.match(await b.open(), /words of/); await b.js('await app.click(1); void 0;'); await b.js('await app.getScreenshot();');
  assert.equal(b.sent('click'), 1); assert.equal(b.sent('getScreenshot'), 1); assert.equal(b.looks(), 0);
  assert.equal(b.flagged(), 0, 'the helper is never asked for an address'); assert.deepEqual(b.work, [], 'no page is judged, and no file is looked at for it');
  // A limit set now counts from the next call.
  b.limit(BLOCK); assert.match(await b.js('await app.click(1);'), BLOCKED); assert.equal(b.sent('click'), 1);
});
for (const [url, limits, refusal] of [
  ['blocked.example', BLOCK, BLOCKED], ['https://blocked.example/checkout', BLOCK, BLOCKED],
  ['https://ads.example/', ONLY, /You allow sleight only on/], ['http://shop.example/', ONLY, /You allow sleight only on/],
  ['shop.example', ONLY], ['about:blank', ONLY], ['https://blocked.example/checkout', undefined],
]) on('open checks the destination before even focusing the address bar: ' + url + (limits ? '' : ' without limits'), async t => {
  const b = await browser(t, limits, { pages: [SHOP] });
  assert.match(await b.open(), /words of/);
  const said = await b.js(`await app.open("${url}", { timeoutMs: 0, newTab: ${url.includes('checkout')} });`);
  assert.equal(b.sent('pressKey'), refusal ? 0 : 2, said);
  assert.equal(b.sent('typeText'), refusal ? 0 : 1);
  if (refusal) assert.match(said, refusal);
  if (!limits) { assert.deepEqual(b.work, []); assert.equal(b.flagged(), 0); assert.equal(b.looks(), 0); }
});
for (const read of [false, true]) on('a new limit applies through an alias on its first ' + (read ? 'read' : 'key'), async t => {
  const now = { pages: [read ? SHOP : 'https://blocked.example/'] }, b = await browser(t, undefined, now);
  assert.match(await b.open(), /words of/);
  await b.js('var other = app;');
  // The assignment alone is a browser candidate. Its existing check already refreshes permissions.
  assert.deepEqual(b.work, ['sitesLimited']); assert.equal(now.refreshes ?? 0, 0);
  b.work.length = 0;
  if (read) now.frame = 'https://blocked.example/frame';
  b.limit(BLOCK);
  const said = await b.js(read ? 'await other.getAXState();' : 'await other.pressKey("super+r");');
  assert.equal(b.sent('pressKey'), 0, said);
  assert.match(said, BLOCKED); assert.doesNotMatch(said, /words of/);
  assert.equal(now.refreshes, 1); assert.ok(!b.work.includes('sitesLimited'));
});
for (const pages of [['https://blocked.example/'], undefined]) on('first limited click after an unlimited read of ' + (pages ? 'a web view' : 'a plain app'), async t => {
  const b = await browser(t, undefined, { pages }, 'com.example.Reader');
  assert.match(await b.open(), /Done/); assert.equal(b.looks(), 0);
  b.limit(BLOCK);
  const said = await b.js('await app.click(1); void 0;');
  assert.equal(b.sent('click'), pages ? 0 : 1, said);
  if (pages) assert.match(said, BLOCKED);
  assert.equal(b.looks(), 1);
});
for (const [name, depth, limits, blocked] of [
  ['a second pane beyond the cut', 1, BLOCK, true], ['an allowed pane at the cut', 1, BLOCK, false],
  ['a complete read', 9, BLOCK, false], ['a cut without limits', 1, undefined, true],
]) on('a picture with a read: ' + name, async t => {
  const now = { pages: [SHOP] }, b = await browser(t, limits, now);
  assert.match(await b.open(), /words of/);
  if (blocked) now.outer = [SHOP, 'https://blocked.example/'];
  const said = await b.js(`await app.getAXStateAndScreenshot({ depth: ${depth} });`);
  assert.equal(now.picture, !(blocked && limits), said);
  if (blocked && limits) { assert.match(said, BLOCKED); assert.doesNotMatch(said, /words of/); }
  else assert.match(said, /words of/);
  assert.equal(b.looks(), limits && depth === 1 ? 1 : 0);
  if (!limits) { assert.deepEqual(b.work, []); assert.equal(b.flagged(), 0); }
});
on('a separate look does not clear a blocked frame the cut read reached', async t => {
  const now = { pages: [SHOP] }, b = await browser(t, BLOCK, now);
  await b.open(); now.frame = 'https://blocked.example/frame';
  assert.match(await b.js('await app.getAXStateAndScreenshot({ depth: 1 });'), BLOCKED);
  assert.equal(now.picture, false); assert.equal(b.looks(), 1);
});
// Glide's safety layer alone, over a driver of ours. `click(options)` is what the helper does with the input.
async function layer(t, now, click, policy = {}) {
  const window = { windowId: '7', pid: 42, processStart: '1.2', bundleId: 'com.apple.Safari', app: 'Safari', title: 'Draft', identityVerified: true, onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 100, height: 100 } };
  let readId = 0; const calls = []; now.known = now.limit ?? true;
  const read = pages => ({ window, text: now.text ?? 'Window: "Draft", App: Safari.\n0 standard window Draft\n\t1 button Pay', readId: ++readId, truncated: false, ...pages ? { pages } : {} });
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }), async request(method, params, options) {
    calls.push(params?.pages ? 'look' : method); now.calls = calls;
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: 42, processStart: '1.2' }, windows: [window] };
    if (method === 'verifyWindowIdentity') return { window, pages: now.pages };
    if (method === 'personState') return { token: 'person', personTookOver: false };
    if (method === 'getAXState') return read(now.pages);
    if (method === 'click') return click({ read, options, calls });
    assert.fail(method);
  } };
  const safety = createMacSafety({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)), approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, ancestry: () => [{ pid: 999, path: '/fixture/host' }],
    // As createPermissionCheck: `limited` is the last answer, `sitesLimited` looks at the file.
    permissions: { app() {}, sitesLimited: () => { now.files = (now.files ?? 0) + 1; return now.known = now.limit ?? true; }, limited: () => now.known, page: site => { now.judged = (now.judged ?? 0) + 1; return !site || site.unproven ? 'Unknown site.' : site.host === 'blocked.example' ? 'You blocked it.' : undefined; } } });
  t.after(() => safety.close());
  safety.setPolicy({ checkPause() {}, webBrowser: () => true, beforeAction: ({ args }) => ({ args }), ...policy });
  await safety.request('getApp', { selector: 'Safari' });
  return () => safety.request('click', { windowId: '7', processStart: '1.2', readId: 1, args: [now.text ? 2 : 1] });
}
test('Pause during a separate look at the site stops input before it leaves', async t => {
  const now = { pages: [SHOP] };
  const press = await layer(t, now, () => assert.fail('sent after Pause'), {
    checkPause() { if (now.calls?.at(-1) === 'look') throw Object.assign(Error('PAUSED'), { code: 'PAUSED' }); },
  });
  await assert.rejects(press(), { code: 'PAUSED' });
  assert.equal(now.calls.at(-1), 'look');
});
test('a checkout click that ends on a blocked page still holds the payment', async t => {
  const now = { pages: ['https://shop.example/'] }, held = [];
  const press = await layer(t, now, ({ read }) => ({ ...read(['https://blocked.example/']), delivery: 'sent-unverified' }), {
    beforeAction: ({ args }) => ({ args, checkout: { url: 'https://shop.example/pay' } }),
    afterCheckout(checkout, cell, result) { held.push([checkout.url, result]); return { stopped: true, notices: ['Payment held.'] }; } });
  await assert.rejects(press(), { code: 'SITE_BLOCKED', delivery: 'sent-unverified', message: 'You blocked it.\nPayment held.' });
  assert.deepEqual(held, [['https://shop.example/pay', {}]]);
});
// The helper stops inside the input and waits for the answer. A question back to it would wait until the deadline.
for (const [name, pages, expected] of [['an allowed page', ['https://shop.example/']], ['the blocked page', ['https://blocked.example/'], 'You blocked it.'], ['no address', undefined, 'Unknown site.']])
  test('an input that stops for the page it really goes to never asks the helper: ' + name, async t => {
    let asked;
    const press = await layer(t, { pages: ['https://shop.example/'] }, async ({ read, options, calls }) => {
      const before = calls.length;
      try { await options.beforeInput(read(pages)); } finally { asked = calls.slice(before); }
      return { delivery: 'sent-unverified' };
    });
    if (expected) await assert.rejects(press(), { code: 'SITE_BLOCKED', message: expected }); else assert.equal((await press()).delivery, 'sent-unverified');
    assert.deepEqual(asked, []);
  });
// The page of strip4-select-payment.test.mjs: its select has an option that pays.
const CHECKOUT = ['Window: "Checkout", App: Safari.', '0 standard window Checkout', '\t1 web area Checkout, URL: https://shop.test/cart', '\t\t2 pop up button (collapsed) Payment, Value: Later',
  '\t\t3 text Red mug, $12.00', '\t\t4 button Place order'].join('\n');
// The person sets the limit while a payment card is open, and says yes to the card afterwards.
for (const option of [false, true]) for (const limit of [true, false])
  test(`a card for ${option ? "a select's option" : 'a button'}, ${limit ? 'and a limit set while it is open: nothing goes out' : 'without a limit: no extra work'}`, async t => {
    const now = { pages: ['https://blocked.example/'], limit: false, ...option ? { text: CHECKOUT } : {} };
    let sent = 0, cards = 0, before;
    const press = await layer(t, now, async ({ options }) => {
      if (option && !cards) await options.beforeInput(undefined, undefined, ['Later', 'Pay now']);
      sent++; return { delivery: 'sent-unverified' };
    }, { async beforeAction(action, { readAgain }) {
      if (Boolean(action.selectOption) !== option) return { args: action.args };
      cards++; before = now.calls.length; now.files = now.judged = 0; now.limit = limit;
      assert.equal(await readAgain(() => true), true); return { args: action.args };
    } });
    if (limit) await assert.rejects(press(), { code: 'SITE_BLOCKED', delivery: 'not-sent', message: 'You blocked it.' }); else assert.equal((await press()).delivery, 'sent-unverified');
    assert.equal(cards, 1); assert.equal(sent, limit ? 0 : 1); assert.equal(now.files, 1, 'one look at the file after the card');
    if (!limit) { assert.equal(now.judged, 0); assert.ok(!now.calls.slice(before).includes('look')); }
  });
