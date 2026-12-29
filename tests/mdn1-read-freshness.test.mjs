import test from 'node:test';
import assert from 'node:assert/strict';
import { keyedRuntime as parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { decisions } from './fixtures/operation-runtime.mjs';

// Round 10, Firefox search. A complete, quiet AX walk still shows the old page's
// suggestions after Return. The following walk sees the article at a new URL.
const header = 'Window: "Library", App: Firefox.\n0 standard window Library';
const page = header + '\n\t1 web area Description: Library, URL: https://library.test/';
const home = [page, ...Array.from({ length: 61 }, (_, i) =>
  '\t\t' + (i + 2) + ' button Section ' + i + ', ID: section' + i + ', Help: Open section'),
  '\t\t63 button Search the site'].join('\n');
const suggestions = [page, ...Array.from({ length: 31 }, (_, i) => '\t\t' + (i + 2) + ' container'),
  '\t\t33 combo box (expanded, settable) Description: Search, Value: blue',
  '\t\t\t34 text blue', '\t\t35 container', '\t\t36 text 1 result available.',
  '\t\t37 list Description: Search results', '\t\t\t38 text (selected) Blue',
  '\t\t\t\t39 link Blue, URL: https://library.test/blue'].join('\n');
const article = page + 'blue\n\t\t2 heading Blue\n\t\t3 button Contents';
const link = page + '\n\t\t2 link Blue, URL: https://library.test/blue';
const busy = link + '\n\t3 toolbar\n\t\t4 button Description: Stop';
const search = 'await app.click(63); await app.typeText("blue"); await app.pressKey("Return");';
const options = { skip: replWorkerSkip, timeout: 15000 };

async function fixture(t, before, after, { compactDecisions = true, settled = true, app = 'Firefox',
  bundleId = 'org.mozilla.firefox', stillChanging = false, secondWindow = false } = {}) {
  const previous = process.env.SLEIGHT_GLIDE_DECISIONS;
  process.env.SLEIGHT_GLIDE_DECISIONS = compactDecisions ? '1' : '0';
  t.after(() => {
    if (previous === undefined) delete process.env.SLEIGHT_GLIDE_DECISIONS;
    else process.env.SLEIGHT_GLIDE_DECISIONS = previous;
  });
  let readId = 0, tree = before;
  const inputs = [];
  const f = await parityRuntime(t, {
    nativeRequest(method, params, window) {
      if (secondWindow && params.windowId === '202') {
        window = { ...window, windowId: '202', title: 'Other' };
        if (method === 'verifyWindowIdentity') return { window };
        if (method === 'getAXState') return { window, text: home.replaceAll('Library', 'Other'),
          readId: ++readId, truncated: false, settled: true };
      }
      if (method === 'getAXState') return { window, text: tree, readId: ++readId, truncated: false,
        settled: !inputs.length || settled, stillChanging: !!inputs.length && stillChanging };
      if (['click', 'typeText', 'pressKey', 'setValue'].includes(method)) {
        inputs.push([method, ...params.args]);
        tree = after;
        return { window, delivery: 'sent-unverified', retry: 'read-first',
          ...method === 'typeText' ? { charactersDelivered: params.args[0].length } : { keysDelivered: 1 } };
      }
    },
  });
  f.patch({ app, title: 'Library', bundleId });
  const js = async code => {
    const { result } = await f.call('js', { code });
    assert.equal(result.isError, false, plain(result));
    return result;
  };
  if (secondWindow) {
    f.patch({ windowId: '202', title: 'Other' });
    await js('let other = await cua.getApp("Firefox");');
    f.patch({ windowId: '101', title: 'Library' });
  }
  await js('let app = await cua.getApp(' + JSON.stringify(app) + ');');
  return { js, inputs, show(value) { tree = value; } };
}

function checkAgain(result) {
  const output = plain(result);
  assert.doesNotMatch(output, /next=use-read|no new read|numbers .*current|nothing changed in this window/, output);
  assert.match(output, /^next=read-again: .*getAXState\(\)/m, output);
}

function neutral(result) {
  const output = plain(result);
  assert.doesNotMatch(output, /next=(?:use-read|read-again)|no new read|numbers .*current|current numbers|Call app.getAXState/, output);
  for (const decision of decisions(result)) assert.equal(decision.needRead, false, output);
}

for (const toolbar of [false, true]) test('a quiet post-Return suggestion list cannot certify the landing, toolbar=' + toolbar, options, async t => {
  const f = await fixture(t, home, suggestions + (toolbar ? '\n\t40 toolbar\n\t\t41 button Description: Stop' : ''));
  const reply = await f.js(search);
  const output = plain(reply);
  assert.match(output, /3 pressKey\("Return"\) sent-unverified/);
  assert.match(output, /UI unverified \(degraded read\)/);
  // The suggestion list replaces Section buttons. Blue at native 39 now prints as 101.
  assert.match(output, /101 link Blue/);
  assert.deepEqual(f.inputs, [['click', 63], ['typeText', 'blue'], ['pressKey', 'Return']]);
  checkAgain(reply);
  assert.equal(decisions(reply).at(-1).needRead, true);
  f.show(article);
  const fresh = await f.js('await app.getAXState();');
  assert.match(plain(fresh), /heading Blue/);
  assert.doesNotMatch(plain(fresh), /next=read-again/);
  assert.equal(f.inputs.length, 3);
});

test('degradation alone overrides use-read with no navigation input', options, async t => {
  const f = await fixture(t, home, suggestions);
  const reply = await f.js('await app.click(63); await app.typeText("blue");');
  assert.match(plain(reply), /UI unverified \(degraded read\)/);
  neutral(reply);
});

test('a degraded comparison does not expand another window or mark its decision needRead', options, async t => {
  const f = await fixture(t, home, suggestions, { secondWindow: true });
  const reply = await f.js('await other.getAXState(); await app.click(63);');
  const output = plain(reply);
  assert.match(output, /UI unverified \(degraded read\)/);
  assert.ok(decisions(reply).some(row => row.state?.window === '202' && !row.needRead), output);
  assert.doesNotMatch(output, /Window: "Other"|next=read-again/);
});

test('round 8 search button can use the degraded result directly for fillBatch', options, async t => {
  const f = await fixture(t, home.replace('53 button Section 51', '53 button Search'), suggestions);
  const reply = await f.js('await app.click(53);');
  assert.match(plain(reply), /UI unverified \(degraded read\)/);
  neutral(reply);
  // The same replacement puts Search (native 33) at 95.
  await f.js('await app.fillBatch([[95, "blue"]]);');
  assert.deepEqual(f.inputs.map(row => row.slice(0, 2)), [['click', 53], ['setValue', 33]]);
});

test('round 8 handoff can click the next button on an unsettled new page', options, async t => {
  const f = await fixture(t, home.replace('57 button Section 55', '57 link Blue'),
    home.replace('library.test/', 'library.test/checkout/address'), { settled: false });
  neutral(await f.js('await app.click(57);'));
  await f.js('await app.click(63);');
  assert.deepEqual(f.inputs, [['click', 57], ['click', 63]]);
});

test('round 10 new tab has a changing but arrived page and a usable label', options, async t => {
  const f = await fixture(t, link.replace('Firefox', 'Safari'), article.replace('Firefox', 'Safari'),
    { app: 'Safari', bundleId: 'com.apple.Safari', settled: false, stillChanging: true });
  const reply = await f.js('await app.pressKey("super+t"); await app.typeText("https://library.test/blue"); await app.pressKey("return"); await app.getAXState();');
  assert.match(plain(reply), /heading Blue/);
  neutral(reply);
  await f.js('await app.click({label: "Contents"});');
  assert.deepEqual(f.inputs.map(row => row[0]), ['pressKey', 'typeText', 'pressKey', 'click']);
});

test('a native link without a web area does not request a browser read', options, async t => {
  const native = link.replace('Firefox', 'TextEdit').replace(/1 web area .*/, '1 group');
  const f = await fixture(t, native, native, { app: 'TextEdit', bundleId: 'com.apple.TextEdit' });
  const reply = await f.js('await app.pressKey("Tab"); await app.click(2);');
  assert.match(plain(reply), /next=use-read/);
  assert.doesNotMatch(plain(reply), /next=read-again/);
});

for (const [name, code] of [
  ['Return', 'await app.typeText("blue"); await app.pressKey("Return");'],
  ['link', 'await app.click(2);'],
  ['link after another input', 'await app.pressKey("Tab"); await app.click(2);'],
  ['link followed by another input', 'await app.click(2); await app.pressKey("Tab");'],
]) test(name + ' on an unchanged page gives no read directive', options, async t => {
  const f = await fixture(t, link, link, { compactDecisions: false });
  const reply = await f.js(code);
  assert.doesNotMatch(plain(reply), /degraded read/);
  neutral(reply);
});

test('a single link decision does not describe the loading page as settled', options, async t => {
  const f = await fixture(t, link, busy);
  const reply = await f.js('await app.click(2);');
  checkAgain(reply);
  assert.equal(decisions(reply)[0].needRead, true);
});

test('a computed Enter can change the results without changing the page', options, async t => {
  const f = await fixture(t, link, link + '\n\t\t3 text Results ready');
  const reply = await f.js('const submit = "Enter"; await app.typeText("blue"); await app.pressKey(submit);');
  assert.match(plain(reply), /Results ready/);
  assert.doesNotMatch(plain(reply), /degraded read/);
  neutral(reply);
});

test('a link child and a fragment change do not establish a new document', options, async t => {
  const nested = link + '\n\t\t\t3 text Blue';
  const f = await fixture(t, nested, nested.replace('library.test/', 'library.test/#top'));
  neutral(await f.js('await app.click(3);'));
});

for (const [name, tree] of [
  ['a standing progress indicator', link + '\n\t3 progress indicator'],
  ['a collapsed combo', suggestions.replace('expanded', 'collapsed')],
  ['an unselected suggestion', suggestions.replace(' (selected)', '')],
]) test('no new read for Return with only ' + name, options, async t => {
  const f = await fixture(t, tree, tree);
  neutral(await f.js('await app.pressKey("Return");'));
});

test('a new page with an expanded combo does not inherit the old submission', options, async t => {
  const f = await fixture(t, link, suggestions.replace('library.test/', 'library.test/results'));
  const reply = await f.js('await app.run([{pressKey: "Return"}]);');
  assert.equal(f.inputs.length, 1);
  assert.doesNotMatch(plain(reply), /next=read-again/);
});

for (const code of [
  'await app.run([{click: 2}]);',
  'await app.run([{click: {label: "Blue"}}]);',
  'await app.run([{pressKey: "Return"}]);',
  'await app.click({label: "Blue"});',
  'await app.fillBatch([[2]]);',
  'await app.click(3); await app.pressKey("Tab");',
]) test('pending load after ' + code, options, async t => {
  const f = await fixture(t, link + '\n\t\t\t3 text Detail', busy);
  const reply = await f.js(code);
  assert.equal(f.inputs.length, code.includes('Tab') ? 2 : 1);
  checkAgain(reply);
});

test('a filled field followed by Return still checks active suggestions', options, async t => {
  const f = await fixture(t, suggestions, suggestions);
  checkAgain(await f.js('await app.fillBatch([[33, "blue"]]); await app.pressKey("Return");'));
  assert.deepEqual(f.inputs.map(row => row[0]), ['setValue', 'pressKey']);
});

test('a changed URL with a loading indicator still asks for a read', options, async t => {
  const f = await fixture(t, link, article + '\n\t4 button Stop loading');
  checkAgain(await f.js('await app.pressKey("Tab"); await app.click(2);'));
});

for (const settled of [true, false]) test('a different page with settled=' + settled, options, async t => {
  const f = await fixture(t, link, article, { settled });
  const reply = await f.js('await app.pressKey("Tab"); await app.click(2);');
  assert.match(plain(reply), /heading Blue/);
  if (!settled) return neutral(reply);
  assert.match(plain(reply), /next=use-read/);
  assert.doesNotMatch(plain(reply), /next=read-again/);
});

test('a non-link click can still use a complete same-page read', options, async t => {
  const f = await fixture(t, article, article);
  const reply = await f.js('await app.pressKey("Tab"); await app.click(3);');
  assert.match(plain(reply), /next=use-read/);
  assert.doesNotMatch(plain(reply), /next=read-again/);
});
