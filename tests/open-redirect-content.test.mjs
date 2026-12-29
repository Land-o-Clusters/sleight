// open() on an address that redirects shows the page after it settled. Showing the read that confirmed the landing saved 0.58 s,
// and it also showed old totals and empty results (reviews of 2026-12-26).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeFixture, target, worker } from './fixtures/operation-runtime.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';

const page = (title, url, body) => [`Window: "${title}", App: Safari.`, `0 standard window ${title}, ID: SafariWindow?IsSecure=false`, '\t1 toolbar',
  `\t\t2 text field (settable) Description: smart search field, Value: ${url}, ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD`, '\t3 tab group',
  '\t\t4 container ID: BrowserView?IsPageLoaded=true', `\t\t\t5 web area Description: ${title}, URL: ${url}`, `\t\t\t\t6 text ${body}`, 'The focused UI element is 5 web area'].join('\n');

const firefoxPage = (title, url, body) => [`Window: "${title} — Mozilla Firefox", App: Firefox.`, `0 standard window ${title} — Mozilla Firefox`, '\t1 toolbar Description: Navigation',
  `\t\t2 combo box (settable) Description: Search with Google or enter address, Value: ${url}`, '\t\t3 button Description: Reload',
  `\t4 web area Description: ${title}, URL: ${url}`, `\t\t5 text ${body}`, 'The focused UI element is 4 web area'].join('\n');

// `after(reads, full)` is the page after Return, given how many reads came since and how many of them were full: [title, address,
// body], or undefined for the old page. `then` is code that runs after open in the same call.
async function open(t, after, options = '', then = '', firefox = false) {
  const show = firefox ? firefoxPage : page, tail = firefox ? ' — Mozilla Firefox' : '';
  let control, sent = false, reads = 0, full = 0, now;
  const f = await runtimeFixture(t, { firefox, beforePost(value, n) { control = value; }, create(config) {
    const respond = config.driver.respond.bind(config.driver);
    config.driver.respond = async (method, params, request) => {
      if (method === 'getAXState' && sent) { now = after(reads++, full); if (params.depth === undefined) full++; if (now) control.replace({ title: now[0] + tail }); }
      const reply = await respond(method, params, request);
      if (method === 'pressKey' && params.args[0] === 'Return') sent = true;
      // A shallow probe is cut off, as the real driver's is.
      if (method === 'getAXState' && params.depth !== undefined) reply.truncated = true;
      if (method === 'getAXState' && sent) reply.text = now ? show(...now) : show('Shop', 'https://example.test/start', 'old page');
      return reply;
    };
    return createOwnRuntime(config);
  } });
  const reply = await f.js(`await app.open("${target}"${options}); ${then}`);
  assert.equal(reply.isError, false);
  const walks = f.calls.slice(f.calls.findLastIndex(row => row.method === 'pressKey') + 1).filter(row => row.method === 'getAXState' && row.params.depth === undefined);
  return { text: reply.content.map(item => item.text ?? '').join('\n'), walks: walks.length, settled: walks.at(-1).params.read === 'full' };
}
// A page can fill in after its address is final: a checkout its total, a search its rows.
for (const [name, address, first, last] of [
  ['a checkout', 'https://example.test/Checkout/1', 'Total pending', 'Total $268.00'],
  ['a payment page', 'https://example.test/pay/1', 'Total pending', 'Total $268.00'],
  ['any page', 'https://example.test/reference/418', 'first content', 'new content'],
]) test('a redirect to ' + name + ' shows what the page settled on', worker, async t => {
  for (const firefox of [false, true]) {
    const r = await open(t, (n, full) => ['Landing', address, full ? last : first], '', '', firefox);
    assert.match(r.text, /open -> arrived/); assert.ok(r.text.includes(last), r.text); assert.ok(!r.text.includes(first), r.text);
  }
});
test('a second hop shows the last page, not the one before it', worker, async t => {
  const r = await open(t, n => n < 2 ? ['Moved', 'https://example.test/moved', 'on the way'] : ['Teapot', 'https://example.test/reference/418', 'short and stout']);
  assert.match(r.text, /short and stout/); assert.doesNotMatch(r.text, /on the way/);
});
test('an address seen once is settled and read again for the display', worker, async t => {
  const r = await open(t, () => ['Moved', 'https://example.test/moved', 'on the way'], ', { timeoutMs: 0 }');
  assert.match(r.text, /destination unconfirmed/); assert.equal(r.settled, true);
});
test('the old page never stands for a landing', worker, async t => {
  const r = await open(t, () => undefined, ', { timeoutMs: 400 }');
  assert.match(r.text, /destination unconfirmed/); assert.equal(r.settled, true);
});
// Astra's review of the first version, 2026-12-23: an open that never confirmed its arrival handed the old page to the next read.
const readNow = 'const s = await app.getAXState(); nodeRepl.write("code sees new content: " + String(s).includes("new content"));';
const later = ['Teapot', 'https://example.test/final', 'new content'];
test('a read after an open that timed out on the starting address gets the page as it is now', worker, async t => {
  const r = await open(t, (n, full) => full ? later : ['Teapot', 'https://example.test/start', 'first content'], ', { timeoutMs: 350 }', readNow);
  assert.match(r.text, /destination unconfirmed/); assert.match(r.text, /code sees new content: true/);
});
test('the same in Firefox after a timeout', worker, async t => {
  const r = await open(t, (n, full) => full ? later : ['Teapot', 'https://example.test/start', 'first content'], ', { timeoutMs: 350 }', readNow, true);
  assert.match(r.text, /destination unconfirmed/); assert.match(r.text, /code sees new content: true/);
});
test('code that reads after a confirmed redirect gets its own fresh read', worker, async t => {
  const r = await open(t, (n, full) => full ? ['Teapot', 'https://example.test/reference/418', 'new content'] : ['Teapot', 'https://example.test/reference/418', 'first content'], '', readNow);
  assert.match(r.text, /open -> arrived/); assert.match(r.text, /code sees new content: true/);
});
