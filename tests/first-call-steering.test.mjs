// Loss study 2026-10-19, fix 4 (FS2), default since the race A/B: a browser getApp result whose tab strip shows its
// selected tab names the keyboard route for a new tab.
// Shapes come from race-1017 b10: firefox-sleight-b10-r1/mdn (getState first, then getApp, then a click on "+" and a read)
// and safari-sleight-b10-r2/form-checkout (one tab, no tab strip; Cmd+T stopped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { compactJsDescription, engineJsVariant, COMPUTER_JS_HASH, BROWSER_JS_HASH } from '../plugins/sleight/lib/tool-description.mjs';
import * as toolDescription from '../plugins/sleight/lib/tool-description.mjs';
import { KEYBOARD_TAB_SENTENCE, TAB_URL_SENTENCE,
  rewriteBrowserInstructions } from '../plugins/sleight/lib/engine-app-docs.mjs';
import { selectedTabShown, splitMenuActions, tabRefusal } from '../plugins/sleight/lib/menu-continuation.mjs';
import { jsDescriptionResult } from '../bench/compat/contract.mjs';
import { fixture as glideFixture } from './fixtures/gls2-runtime.mjs';
import { MAC_JS_DESCRIPTION } from '../plugins/sleight/lib/runtime-api.mjs';
import { MAC_FIRST_GUIDE } from '../plugins/sleight/lib/repl/client.mjs';
import { MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

test('Glide first-call adapter delivers the short guide before the initial UI once', { skip: replWorkerSkip }, async t => {
  const f = await glideFixture(t, { wireClient: true });
  const first = await f.js('let app = await cua.getApp("Calculator");');
  assert.equal(first.isError, false, JSON.stringify(first));
  const texts = first.content.filter(item => item.type === 'text').map(item => item.text);
  const rules = MAC_FIRST_GUIDE;
  assert.ok(texts.every(text => text !== ''));
  // gturns1: the curated reference shows once, before the initial UI. The direct arm ships none.
  assert.equal(texts.filter(text => /^## Computer Use$/m.test(text)).length, MAC_REPL_DOCS === null ? 0 : 1);
  if (MAC_REPL_DOCS !== null) assert.ok(texts.indexOf(MAC_REPL_DOCS) >= 0 &&
    texts.indexOf(MAC_REPL_DOCS) < texts.findIndex(text => text.startsWith('Window:')));
  assert.equal(texts.filter(text => text === rules).length, 1);
  assert.ok(texts.indexOf(rules) < texts.findIndex(text => text.startsWith('Window:')));
  const second = await f.js('await app.getAXState();');
  assert.ok(!second.content.some(item => /^## Computer Use$/m.test(item.text) || item.text === rules));
  assert.match(MAC_JS_DESCRIPTION, /^getApp: let app = await cua\.getApp/m);
  assert.ok(f.calls.every(call => call.method !== 'getState'));
  assert.match(MAC_JS_DESCRIPTION, /windowId/);
  assert.doesNotMatch(MAC_JS_DESCRIPTION, /launch/);
});

const engine = readFileSync(new URL('fixtures/engine-js-description.txt', import.meta.url), 'utf8').trimEnd();
// An engine description no pin matches gets only its first-call rule rewritten (batchingDescription). A changed first line
// stands in for such wording.
const live = engine.replace('Prefer purpose-built skills, connectors,', 'Prefer purpose-built connectors,');
const count = (text, part) => text.split(part).length - 1;
test('AO4: browser_open first-call guidance appears only with browser core, for live and compact descriptions', async t => {
  for (const description of [live, engine]) {
    const plain = await harness(t, { engineBrowserOpen: false }).jsDescription(description);
    const on = await harness(t, { engineBrowserOpen: true }).jsDescription(description);
    const sentence = 'For a web page in a named browser, call browser_open first; it returns the window.';
    assert.equal(count(on, sentence), 1);
    assert.equal(on.replace(' ' + sentence, ''), plain);
    if (description === engine) assert.ok(on.length <= 2048, String(on.length));
  }
});
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(t, options = {}) {
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const replies = [], traces = [];
  clientOut.on('data', bytes => replies.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false, firstCallBatch: true,
    trace: (direction, msg) => traces.push({ direction, ...msg }), ...options });
  t.after(() => { relay.dispose(); for (const s of [clientIn, clientOut, serverIn, serverOut]) s.destroy(); });
  return {
    traces,
    async jsDescription(description = live) {
      clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 'list', method: 'tools/list' }) + '\n');
      await tick();
      serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: 'list', result: { tools: [{ name: 'js', description }] } }) + '\n');
      await tick();
      return replies.find(row => row.id === 'list').result.tools.find(tool => tool.name === 'js').description;
    },
    async getApp(id, ...texts) {
      clientIn.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'js', arguments: { code: 'let app = await cua.getApp("Browser")' } } }) + '\n');
      await tick();
      serverOut.write(JSON.stringify({ jsonrpc: '2.0', id, result: { content: texts.map(text => ({ type: 'text', text })) } }) + '\n');
      await tick();
      return replies.find(row => row.id === id).result.content.map(item => item.text ?? '').join('\n');
    },
  };
}
// firefox-sleight-b10-r1/mdn turn 2, condensed: one tab, selected, in the window's own strip.
const INSTRUCTIONS = '<app_specific_instructions>\n## Browser Computer Use\n\nWhen navigating to a new website or starting a separate web task, prefer opening a new tab instead of reusing the current tab; reuse the current tab only when the user explicitly asks to continue there or when the current page is clearly the right place to continue the existing workflow.\n</app_specific_instructions>\n';
const FIREFOX = 'Window: "Sleight Gate 06b2", App: Firefox.\n0 standard window Sleight Gate 06b2, Secondary Actions: Raise\n\t1 container Sleight Gate 06b2\n' +
  '\t\t2 toolbar Browser tabs\n\t\t\t3 tab group\n\t\t\t\t4 tab (selected) Value: Sleight Gate 06b2, Sleight Gate 06b2\nClose tab\n\t\t\t\t5 button Open a new tab (⌘T)\n' +
  '\t\t8 toolbar Navigation\n\t\t\t14 container\n\t\t\t\t17 combo box (settable) Description: Search with Google or enter address, Value: data:text/html,x\n' +
  '\t\t25 scroll area\n\t\t\t26 HTML Content Sleight Gate 06b2\n\t\t\t\t27 heading 0\n\nThe focused UI element is 1 container Sleight Gate 06b2';
// safari-sleight-b10-r2/form-checkout turn 1, condensed: a single tab shows no tab bar; the content's tab group holds no tabs.
const SAFARI = 'Window: "sleight benchmark — Sleight Gate 7601", App: Safari.\n0 standard window sleight benchmark — Sleight Gate 7601, ID: SafariWindow?IsSecure=false, Secondary Actions: Raise\n' +
  '\t1 split group\n\t\t3 tab group\n\t\t\t4 scroll area\n\t\t\t\t5 HTML content Sleight Gate 7601\n\t8 toolbar\n\t\t14 container\n' +
  '\t\t\t17 text field (settable) Description: smart search field, ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD, Value: data:text/html,x\n' +
  '\t\t20 button Description: New Tab, ID: NewTabButton\n\nThe focused UI element is 5 HTML content Sleight Gate 7601';
// The same Safari window with two tabs (the stop tree after Cmd+T): its tabs say Value: on/off, never selected.
const SAFARI_TABS = SAFARI.replace('\n\nThe focused', '\n\t56 tab group Description: Tab bar, 2 tabs, ID: TabBar?isSeparate=false\n' +
  '\t\t57 tab Sleight Gate 7601, Value: off, Secondary Actions: close tab, ID: TabBarTab?isActive=false\n' +
  '\t\t60 tab Start Page, Value: on, Secondary Actions: close tab, ID: TabBarTab?isActive=true\n\nThe focused');

test('FS2: a selected tab in the window\'s own strip is the shape the tab continuation counts; a page\'s tab list is not', () => {
  assert.equal(selectedTabShown(FIREFOX), true);
  assert.equal(selectedTabShown(SAFARI), false);
  assert.equal(selectedTabShown(SAFARI_TABS), false);
  assert.equal(selectedTabShown(FIREFOX.replace('4 tab (selected)', '4 tab (selectable)')), false);
  assert.equal(selectedTabShown(FIREFOX.replace('\t\t\t\t5 button', '\t\t\t\t5 tab (selected) Value: B, B\nClose tab\n\t\t\t\t6 button')), false, 'two selected tabs');
  const pageTabs = SAFARI.replace('\t\t\t\t5 HTML content Sleight Gate 7601', '\t\t\t\t5 HTML content Sleight Gate 7601\n\t\t\t\t\t6 tab (selected) Value: Page, Page');
  assert.equal(selectedTabShown(pageTabs), false);
  assert.equal(selectedTabShown('no tree'), false);
  assert.equal(selectedTabShown(undefined), false);
});

test('FS2: the keyboard sentence replaces the plain one by default when the strip is one the continuation can read', () => {
  assert.equal(KEYBOARD_TAB_SENTENCE, 'Open the tab and send its URL in the same call: `app.pressKey("super+t")`, then `app.typeText(url)` and `app.pressKey("Return")`; the new tab focuses its address field.');
  const block = sentence => `workflow. ${sentence}\n</app_specific_instructions>\n`;
  const keyboard = rewriteBrowserInstructions(INSTRUCTIONS + FIREFOX);
  assert.ok(keyboard.includes(block(KEYBOARD_TAB_SENTENCE)));
  assert.equal(count(keyboard, TAB_URL_SENTENCE), 0);
  assert.equal(rewriteBrowserInstructions(keyboard), keyboard);
  // Safari's trees keep the plain sentence: its Cmd+T stopped 6 of 6 times in b10 to b12, and its ID route ran in one call.
  for (const tree of [SAFARI, SAFARI_TABS]) assert.ok(rewriteBrowserInstructions(INSTRUCTIONS + tree).includes(block(TAB_URL_SENTENCE)));
  // Instructions with no tree after them keep the plain sentence.
  assert.ok(rewriteBrowserInstructions(INSTRUCTIONS).includes(block(TAB_URL_SENTENCE)));
});

test('FS2: only a browser instructions block takes the sentence; a native result with a selected tab is left alone', () => {
  // Native apps with tabs (Finder, Terminal) send no "## Browser Computer Use" block, so what they read doesn't change.
  assert.equal(rewriteBrowserInstructions(FIREFOX), FIREFOX);
  const other = INSTRUCTIONS.replace('## Browser Computer Use', '## Spreadsheet Computer Use') + FIREFOX;
  assert.equal(rewriteBrowserInstructions(other), other);
});

test('FS2: the relay delivers the keyboard sentence in a Firefox-shaped getApp result, and traces the route', async t => {
  const h = harness(t);
  assert.equal(count(await h.getApp(1, INSTRUCTIONS + FIREFOX), KEYBOARD_TAB_SENTENCE), 1);
  assert.equal(count(await h.getApp(2, INSTRUCTIONS + SAFARI), TAB_URL_SENTENCE), 1);
  assert.deepEqual(h.traces.filter(row => row.direction === 'browser-instructions').map(({ status, route }) => ({ status, route })),
    [{ status: 'rewritten', route: 'keyboard' }, { status: 'rewritten', route: 'plain' }]);
  // The b10 engine sent the block and the tree in one text item; a tree in an item of its own counts too.
  assert.equal(count(await h.getApp(3, INSTRUCTIONS, FIREFOX), KEYBOARD_TAB_SENTENCE), 1);
  assert.equal(count(await h.getApp(4, INSTRUCTIONS, SAFARI), TAB_URL_SENTENCE), 1);
});

// The sentence's call shape, from the recorded Firefox tree, passes the tab continuation's structural checks: Cmd+T opened one
// selected tab beside the old one and focused the address field. The native checks (idle, window number, focus) run live only.
test('FS2: the keyboard route from a tree selectedTabShown accepts passes tabRefusal on the stop it leads to', () => {
  const before = Object.fromEntries([...FIREFOX.matchAll(/^(\t*)(\d+) (.*)$/gm)].map(([, tabs, n, line]) => [n, tabs + line]));
  const stop = FIREFOX.replaceAll('Sleight Gate 06b2', 'Mozilla Firefox')
    .replace('4 tab (selected) Value: Mozilla Firefox, Mozilla Firefox', '4 tab (selectable) Value: Sleight Gate 06b2, Sleight Gate 06b2')
    .replace('\t\t\t\t5 button', '\t\t\t\t5 tab (selected) Value: New Tab, New Tab\nClose tab\n\t\t\t\t6 button')
    .replace(/The focused UI element is .*/, 'The focused UI element is 17 combo box (settable) Description: Search with Google or enter address, Value: data:text/html,x');
  const plan = splitMenuActions('await app.pressKey("super+t");\nawait app.typeText("https://developer.mozilla.org/");\nawait app.pressKey("Return");');
  const receipt = { index: 1, prev: { kind: 'key', value: 'super+t' }, root: '0 standard window Mozilla Firefox, Secondary Actions: Raise', windowStop: true };
  const content = [{ type: 'text', text: 'Input lease stopped this action: window or URL changed. Observed {"title":"Mozilla Firefox","app":"Firefox","url":null}\n' + stop }];
  assert.equal(selectedTabShown(FIREFOX), true);
  assert.equal(tabRefusal(plan, receipt, { title: 'Sleight Gate 06b2', app: 'Firefox', url: null }, content, before), undefined);
});

// The engine's current descriptions (26.1013.40934, 2026-10-19), pinned by hash only: OpenAI's text stays out of the repo.
// ENGINE_JS_COPIES names a folder holding computer.txt and browser.txt, assembled as bench/compat/static.mjs DESCRIPTION_PARTS
// does, for the last test on a Mac.
const copies = process.env.ENGINE_JS_COPIES;
const copy = name => copies && existsSync(`${copies}/${name}.txt`) ? readFileSync(`${copies}/${name}.txt`, 'utf8') : undefined;

test('FS1: the current engine descriptions are pinned by hash, and any other text keeps the engine\'s own', () => {
  assert.equal(COMPUTER_JS_HASH, '80032c9806db2f4e3b35c0862c66367b3756e825f4b555c8f4d449e346e66de9');
  assert.equal(BROWSER_JS_HASH, '57916bfe90ba6ddb278e652624e3f570bfd6e4bf27aeaa4d9caf6d50a5000bd6');
  assert.deepEqual(engineJsVariant(engine), { variant: 'browser' });
  assert.equal(engineJsVariant(live), undefined);
  assert.equal(engineJsVariant(undefined), undefined);
  assert.equal(compactJsDescription(live, true), undefined);
});

test('FS1: the compat check passes the old pin, and warns on other text', () => {
  assert.equal(jsDescriptionResult(engineJsVariant(engine)).status, 'pass');
  const current = jsDescriptionResult({ variant: 'computer', current: true });
  assert.equal(current.status, 'warn');
  assert.match(current.reason, /doesn't cover the engine's current text/);
  assert.equal(jsDescriptionResult(undefined).status, 'warn');
  assert.match(jsDescriptionResult(undefined, 'computer').reason, /for CUA_REPL_ENABLED_SURFACES=computer/);
  assert.ok(Object.isFrozen(engineJsVariant(engine)));
});

test('FS1: with the recorded engine copies, the pins match and the engine\'s text stays', { skip: !(copy('computer') && copy('browser')) && 'no ENGINE_JS_COPIES' }, async t => {
  for (const [name, variant] of [['computer', 'computer'], ['browser', 'browser']]) {
    const text = copy(name);
    assert.equal(engineJsVariant(text)?.variant, variant, name);
    assert.equal(compactJsDescription(text, true), undefined, name);
    const plain = await harness(t).jsDescription(text.trimEnd());
    assert.match(plain, /start with one of the API calls shown below, assigning the app to a variable\. For a Mac app you can name/);
  }
});

// gfirst1: document mode refuses input until the window is approved, so a first call that acts would only be refused
// there. The relay drops the getApp line's first-action sentence in that mode and leaves the rest of the text alone.
test('gfirst1 Glide document mode drops the first-action sentence from the js description', t => {
  const { GLIDE_FIRST_ACTION_CUE } = toolDescription;
  assert.equal(MAC_JS_DESCRIPTION.split(GLIDE_FIRST_ACTION_CUE).length, 2);
  const listed = (approvalScope, nativeMac = true) => {
    const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
    const output = [];
    clientOut.on('data', bytes => output.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
    const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false, approvalScope, nativeMac });
    t.after(() => { relay.dispose(); for (const stream of [clientIn, clientOut, serverIn, serverOut]) stream.destroy(); });
    clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
    serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'js', description: MAC_JS_DESCRIPTION }] } }) + '\n');
    return output.at(-1).result.tools.find(tool => tool.name === 'js').description;
  };
  assert.equal(listed('session'), MAC_JS_DESCRIPTION);
  assert.equal(listed('document'), MAC_JS_DESCRIPTION.replace(GLIDE_FIRST_ACTION_CUE, ''));
  // Only Glide's relay (nativeMac) drops it, so an engine description is never rewritten before its pin lookup.
  assert.equal(listed('document', false), MAC_JS_DESCRIPTION);
});
