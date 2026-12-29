import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { SELECT_WINDOW_TOOL } from '../plugins/sleight/lib/select-window.mjs';
import { classifyAddressFocus, settleAddressFocus } from '../bench/release-ab/v200/open-menu-lookup-live.mjs';

const example = 'https://example.com/';
const header = (app, title = 'Draft') => `Window: "${title}", App: ${app}.\n0 standard window ${title}`;
const resultText = result => result.content.map(item => item.text ?? '').join('\n');
const checkDone = (result, pattern) => {
  const text = resultText(result);
  assert.equal(result.isError, false, text);
  assert.match(text, pattern);
};
const options = { skip: replWorkerSkip };
const actionMethods = new Set(['click', 'setValue', 'pressKey', 'typeText', 'scroll']);

async function session(t, app, states, { events = [], localTools, bundleId, read } = {}) {
  const calls = [];
  const [, title] = /^Window: "([^"]+)"/.exec(states.before);
  const windowPatch = { app, title, bundleId: bundleId ?? (app === 'Safari' ? 'com.apple.Safari' : `org.test.${app.toLowerCase()}`),
    windowSubrole: 'AXStandardWindow' };
  let harness;
  harness = await fixture(t, { initial: states.before, windowPatch, sentVerified: true, realPolicy: true, localTools,
    onRequest(method, params, seen) {
      if (method === 'resolveApp') return { app: { id: seen.window.bundleId, name: app, pid: seen.window.pid,
        processStart: seen.window.processStart, running: true }, windows: [seen.window] };
      if (method === 'getAXState' && calls.at(-1)?.[1] === 'Return') return read?.(seen);
      if (!actionMethods.has(method)) return;
      calls.push([method, ...params.args.slice(0, method === 'setValue' ? 2 : 1)]);
      const event = events.find(candidate => !candidate.used && candidate.method === method &&
        (candidate.args === undefined || isDeepStrictEqual(candidate.args, calls.at(-1).slice(1))));
      if (event) { event.used = true; if (event.to) harness.change(states[event.to]); }
      if (event?.error) throw Object.assign(Error(event.error.code), event.error);
      return { window: { ...seen.window, ...event?.window }, delivery: 'sent-verified', ...event?.result };
    } });
  return { ...harness, driverCalls: harness.calls, calls, acquire: async () => checkDone(await harness.js(`let app = await cua.getApp("${app}");`), /Window: /),
    open: (extra = '') => harness.js(`await app.open("${example}"${extra});`) };
}

const page = '\n\t4 web area Description: Customer survey · Tidewell, URL: https://example.org/';
function addressStates(app = 'Firefox') {
  const window = header(app);
  // Firefox's survey address field, narrowed to its chrome and web area. Safari's recorded address role is text field.
  const field = app === 'Safari' ? 'text field (focused, settable) Description: smart search field'
    : 'combo box (focused, collapsed, settable) Description: Search with Google or enter address';
  const visible = window + '\n\t1 toolbar\n\t\t2 button Description: Back';
  const suffix = '\nThe focused UI element is 3 ' + field;
  return {
    before: visible + '\n\t\t3 ' + field + page + suffix,
    written: visible + '\n\t\t3 ' + field + ', Value: ' + example + page + suffix + ', Value: ' + example,
    loaded: visible + '\n\t\t3 ' + field + ', Value: ' + example +
      '\n\t4 web area (focused) Description: Example Domain, URL: ' + example +
      '\nThe focused UI element is 4 web area (focused) Description: Example Domain, URL: ' + example,
  };
}
const openEvents = () => [
  { method: 'typeText', args: [example], to: 'written' }, { method: 'pressKey', args: ['Return'], to: 'loaded' }];

for (const step of ['process-start', 'pid', 'bundle-id', 'window-id', 'native-identity'])
test('opens21 review stops on a permanent ' + step + ' change after Return', options, async t => {
  let reads = 0, start;
  const h = await session(t, 'Safari', addressStates('Safari'), { events: openEvents(), read() {
    start ??= performance.now();
    reads++;
    throw Object.assign(Error('IDENTITY_CHANGED step=' + step), { code: 'IDENTITY_CHANGED', unhealthy: false });
  } });
  await h.acquire();
  const result = await h.open(', { timeoutMs: 500 }');
  t.diagnostic('opens21 ' + step + ' reads=' + reads + ' elapsed=' + Math.round(performance.now() - start));
  assert.equal(result.isError, true);
  assert.match(resultText(result), /IDENTITY_CHANGED/);
  // The worker still requests its ordinary recovery read after the failed probe.
  assert.equal(reads, 2);
  assert.deepEqual(h.calls, [['pressKey', 'super+l'], ['typeText', example], ['pressKey', 'Return']]);
});

test('opens21 a replacement on the third landing read still reports arrival through Glide', options, async t => {
  const states = addressStates('Safari');
  let reads = 0;
  const h = await session(t, 'Safari', states, { events: openEvents(), read({ window, nextReadId }) {
    if (++reads <= 2) return { window, readId: nextReadId(), truncated: false, text: states.written };
    if (reads === 3) throw Object.assign(Error('IDENTITY_CHANGED'), { code: 'IDENTITY_CHANGED', unhealthy: false });
  } });
  await h.acquire();
  const result = await h.open();
  checkDone(result, /open -> arrived/);
  assert.doesNotMatch(resultText(result), /IDENTITY_CHANGED/);
  assert.ok(reads >= 4);
  assert.deepEqual(h.calls, [['pressKey', 'super+l'], ['typeText', example], ['pressKey', 'Return']]);
});

test('giv2b 3: acquisition and open run in the first cell before a display has been committed', options, async t => {
  const getApp = 'let app = await cua.getApp("Safari", { window: "<title>" });';
  const open = `await app.open(${JSON.stringify(example)});`;
  const hasWindowOption = existsSync(new URL('../plugins/sleight/lib/window-acquisition.mjs', import.meta.url));
  const title = hasWindowOption ? '<title>' : 'Draft';
  const states = Object.fromEntries(Object.entries(addressStates('Safari')).map(([name, value]) => [name, value.replaceAll('Draft', title)]));
  const selections = [];
  const h = await session(t, 'Safari', states, { events: openEvents(), localTools: {
    tools: [SELECT_WINDOW_TOOL],
    async call(name, args) {
      selections.push([name, args.app, args.title]);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true,
        target: { app: 'Safari', appId: 'com.apple.Safari', title, windowNumber: 101 },
        identity: { windowNumber: 101, pid: 120, processStart: '100.25' } }) }] };
    },
  } });
  const call = hasWindowOption ? getApp : getApp.replace(', { window: "<title>" }', '');
  const result = await h.js(call + '\n' + open);
  checkDone(result, /open -> arrived/);
  assert.deepEqual(selections, hasWindowOption ? [['select_window', 'Safari', '<title>']] : []);
  assert.deepEqual(h.calls, [['pressKey', 'super+l'], ['typeText', example], ['pressKey', 'Return']]);
});

const shop = 'http://127.0.0.1:5420/t/handoff/shop/';
const firefoxBundle = 'org.mozilla.firefox';

const locationCommand = to => ({ method: 'pressKey', args: ['super+l'], to });
const firefoxReplays = JSON.parse(readFileSync(new URL('./fixtures/gff2-firefox-open.json', import.meta.url), 'utf8'));
const firefoxFirstOpen = JSON.parse(readFileSync(new URL('./fixtures/gff3-firefox-open.json', import.meta.url), 'utf8'));
const withoutFileRows = text => text.replace(/(?<=\t41 File\n)[\s\S]*?(?=\t58 Edit\n)/, '')
  .replace(/^(\t)(5[89]|6[0-4]) /gm, (_, indent, number) => indent + (Number(number) - 16) + ' ');
const recordedWindow = reply => reply.slice(reply.indexOf('\nWindow: ') + 1);
const withFirefoxPopup = text => text.replace(/^\t\t34 container$/m, '\t\t34 menu (expanded) Address suggestions');
const beforeLocation = text => text.replace(/^The focused UI element is .*$/m, 'sleight: no element in this read reports focus.')
  .replace(/\(focused, /g, '(').replace(/, Selected text: `[^\n]*`/g, '');

test('gopen4: classifies only the recorded Firefox address receiver and emits fixed diagnostic codes', () => {
  const window = { windowId: '42', processStart: '7.5', pid: 7, bundleId: 'org.mozilla.firefox', identityVerified: true };
  const text = firefoxFirstOpen.firstOpen[0].tree;
  const focus = { code: 'focused-element', role: 19, subrole: 0, identifier: 1, row: 20 };
  const read = { window, text, truncated: false, addressFocusProbe: focus };
  assert.deepEqual(classifyAddressFocus(read, window), { code: 'address-focused' });
  assert.deepEqual(classifyAddressFocus({ ...read, text: beforeLocation(text), addressFocusProbe: { code: 'no-focused-element' } }, window),
    { code: 'no-focused-element' });
  assert.deepEqual(classifyAddressFocus({ ...read, addressFocusProbe: { ...focus, row: 31, role: 14 } }, window),
    { code: 'focused-element-unrecognized', reason: 'receiver-mismatch', role: 14, subrole: 0, identifier: 1 });
  assert.deepEqual(classifyAddressFocus({ ...read, text: withFirefoxPopup(text) }, window),
    { code: 'focused-element-unrecognized', reason: 'popup', role: 19, subrole: 0, identifier: 1 });
  assert.deepEqual(classifyAddressFocus({ ...read, addressFocusProbe: { ...focus, row: 31, role: 'provider text', identifier: 'value' } }, window),
    { code: 'focused-element-unrecognized', reason: 'receiver-mismatch', role: 0, subrole: 0, identifier: 0 });
  assert.deepEqual(classifyAddressFocus({ ...read, truncated: true }, window), { code: 'ax-read-unavailable', reason: 'incomplete-tree' });
  assert.deepEqual(classifyAddressFocus({ ...read, window: { ...window, windowId: '43' } }, window),
    { code: 'ax-read-unavailable', reason: 'window-binding' });
  assert.deepEqual(classifyAddressFocus(undefined, window), { code: 'ax-read-unavailable', reason: 'read-fault' });
});

test('gopen4: address focus polling follows window focus until a complete read proves the receiver', async () => {
  const binding = { windowId: '42', processStart: '7.5' }, pid = 7;
  const window = { ...binding, pid, bundleId: 'org.mozilla.firefox', identityVerified: true };
  const reads = [];
  let elapsed = 0;
  const driver = { async request(method, params, options) {
    reads.push([elapsed, method, params.depth, params.budgetMs, options.timeoutMs]);
    elapsed += params.depth === 0 ? 8 : 50;
    if (reads.length === 1) return { window, truncated: true,
      addressFocusProbe: { code: 'focused-element', role: 1, subrole: 1, identifier: 1, row: 0 } };
    if (reads.length === 2) return { window, truncated: true,
      addressFocusProbe: { code: 'focused-element', role: 14, subrole: 0, identifier: 0 } };
    if (params.depth === 0) return { window, truncated: true,
      addressFocusProbe: { code: 'focused-element', role: 19, subrole: 0, identifier: 1 } };
    return { window,
      text: firefoxFirstOpen.firstOpen[0].tree, truncated: false,
      addressFocusProbe: { code: 'focused-element', role: 19, subrole: 0, identifier: 1, row: 20 } };
  } };
  const result = await settleAddressFocus(driver, binding, pid, { now: () => elapsed, pause: async ms => { elapsed += ms; } });
  assert.deepEqual(reads, [[0, 'getAXState', 0, 75, 90], [17, 'getAXState', 0, 75, 90],
    [34, 'getAXState', 0, 75, 90], [42, 'getAXState', 64, 105, 150]]);
  assert.deepEqual(result.after, { code: 'address-focused' });
  assert.equal(result.matchedSample, 3);
  assert.deepEqual(result.samples.map(({ sample, ms, code, reason }) => [sample, ms, code, reason]), [
    [1, 8, 'focused-element-unrecognized', 'window-focus'], [2, 25, 'focused-element-unrecognized', 'other-focus'],
    [3, 42, 'focused-element-unrecognized', 'needs-complete-read'], [3, 92, 'address-focused', undefined],
  ]);
});

test('gopen4: a slow incomplete proof leaves time to poll and prove the next Firefox receiver', async () => {
  const binding = { windowId: '42', processStart: '7.5' }, pid = 7;
  const window = { ...binding, pid, bundleId: 'org.mozilla.firefox', identityVerified: true };
  const addressFocusProbe = { code: 'focused-element', role: 19, subrole: 0, identifier: 1, row: 20 };
  let elapsed = 0, shallow = 0, complete = 0;
  const driver = { async request(_method, params, options) {
    if (params.depth === 0) {
      elapsed += 8;
      shallow += 1;
      return { window, truncated: true, addressFocusProbe: shallow === 2 ? { code: 'no-focused-element' } : addressFocusProbe };
    }
    assert.ok(options.timeoutMs <= 150);
    complete += 1;
    elapsed += complete === 1 ? 145 : 50;
    return { window, truncated: complete === 1, addressFocusProbe, text: firefoxFirstOpen.firstOpen[0].tree };
  } };
  const result = await settleAddressFocus(driver, binding, pid, { now: () => elapsed, pause: async ms => { elapsed += ms; } });
  assert.deepEqual(result.samples.map(({ code }) => code), ['focused-element-unrecognized', 'ax-read-unavailable',
    'no-focused-element', 'focused-element-unrecognized', 'address-focused']);
  assert.equal(result.matchedSample, 3);
  assert.equal(result.ms, 228);
});

test('gopen4: persisting window focus yields a code and never starts a read past the settle budget', async () => {
  const binding = { windowId: '42', processStart: '7.5' }, pid = 7;
  const window = { ...binding, pid, bundleId: 'org.mozilla.firefox', identityVerified: true };
  let elapsed = 0;
  const driver = { async request(method, params, options) {
    assert.equal(method, 'getAXState');
    assert.equal(params.depth, 0);
    assert.ok(elapsed + options.timeoutMs <= 400);
    elapsed += 13;
    return { window, truncated: true, addressFocusProbe: { code: 'focused-element', role: 1, subrole: 1, identifier: 1, row: 0 } };
  } };
  const result = await settleAddressFocus(driver, binding, pid, { now: () => elapsed, pause: async ms => { elapsed += ms; } });
  assert.deepEqual(result.after, { code: 'focused-element-unrecognized', reason: 'window-focus', role: 1, subrole: 1, identifier: 1 });
  assert.equal(result.matchedSample, null);
  assert.equal(result.samples.at(-1).ms, 387);
});

function firefoxReplay(record) {
  const field = /^\t+20 combo box .*$/m.exec(record.disclosure)[0];
  const focusedField = field.replace('(collapsed, settable)', '(focused, collapsed, settable)')
    .replace(/, Value: (.+)$/, '$&, Selected text: `$1`');
  const focused = withoutFileRows(record.disclosure.replace(field, focusedField)
    .replace('sleight: no element in this read reports focus.', 'The focused UI element is ' + focusedField.trim()));
  const before = beforeLocation(focused);
  const written = focused.replaceAll(focusedField.trim(),
    focusedField.trim().replace(/, Value: .*$/, ', Value: ' + record.url));
  const closed = withoutFileRows(written);
  const loaded = closed.replace(/^(\t+31 web area .*)$/m, '$1, URL: ' + record.url);
  return { before, menu: record.disclosure, focused, closed, written, loaded,
    unfocused: recordedWindow(record.surface) };
}

const gff3Url = {
  'as3-firefox-smoke-red-G-r1': 'http://127.0.0.1:5420/t/smoke-red/shop/',
  'as3-firefox-survey-p10-G-r1': 'http://127.0.0.1:5413/survey',
  'firefox-haiku-handoff-G-r1': shop,
  'firefox-haiku-mdn-G-r1': 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418',
};
function firstOpenReplay(record) {
  const prior = firefoxReplays.find(entry => entry.source.startsWith(record.slot + '/')) ?? firefoxReplays[0];
  const marker = /^Window: "([^"]+)"/.exec(record.tree)[1];
  const states = firefoxReplay({ ...prior, url: gff3Url[record.slot] });
  const oldMarker = /^Window: "([^"]+)"/.exec(states.menu)[1];
  for (const key of Object.keys(states)) states[key] = states[key].replaceAll(oldMarker, marker);
  states.focused = record.tree;
  const url = gff3Url[record.slot];
  states.written = record.tree.replace(/(20 combo box .*?, Value: )[^\n]*/g, '$1' + url);
  states.loaded = states.written.replace(/^([^\n]*31 web area[^\n]*)$/m, '$1, URL: ' + url);
  states.focused = record.tree.replace(/(20 combo box [^\n]*?, Value: )([^\n]+)/g,
    '$1$2, Selected text: `$2`');
  states.before = beforeLocation(states.focused);
  return states;
}

for (const record of firefoxFirstOpen.firstOpen.filter(row => gff3Url[row.slot])) {
  test('open sends the recorded URL once in ' + record.slot, options, async t => {
    const url = gff3Url[record.slot], states = firstOpenReplay(record);
    const h = await session(t, 'Firefox', states, { bundleId: firefoxBundle,
      events: [locationCommand('focused'), { method: 'typeText', args: [url], to: 'written' },
        { method: 'pressKey', args: ['Return'], to: 'loaded' }] });
    await h.acquire();
    const result = await h.js(`await app.open(${JSON.stringify(url)}, { timeoutMs: 0 });`);
    assert.equal(result.isError, false, resultText(result));
    assert.deepEqual(h.calls, [['pressKey', 'super+l'], ['typeText', url], ['pressKey', 'Return']]);
  });
}

test('a focused secure address field never receives text', options, async t => {
  const before = addressStates().before.replaceAll('combo box (focused, collapsed', 'secure text field (focused, collapsed');
  const h = await session(t, 'Firefox', { before }, { bundleId: firefoxBundle });
  await h.acquire();
  const result = await h.open(', { timeoutMs: 0 }');
  assert.match(resultText(result), /SECURE_FIELD/);
  assert.ok(!h.calls.some(([method]) => method === 'typeText'));
});

test('gff3: a not-sent Return receipt cannot claim a page that appeared independently', options, async t => {
  const record = firefoxFirstOpen.firstOpen[0], url = gff3Url[record.slot], states = firstOpenReplay(record);
  const h = await session(t, 'Firefox', states, { bundleId: firefoxBundle,
    events: [locationCommand('focused'), { method: 'typeText', args: [url], to: 'written' },
      { method: 'pressKey', args: ['Return'], to: 'loaded', result: { delivery: 'not-sent' } }] });
  await h.acquire();
  const result = await h.js(`await app.open(${JSON.stringify(url)}, { timeoutMs: 0 });`);
  assert.doesNotMatch(resultText(result), /open -> arrived/);
  assert.deepEqual(h.calls, [['pressKey', 'super+l'], ['typeText', url], ['pressKey', 'Return']]);
});

test('gff3: a refused typed URL with unknown delivery never tries AX write or Return', options, async t => {
  const record = firefoxFirstOpen.firstOpen[0], url = gff3Url[record.slot], states = firstOpenReplay(record);
  states.before = states.before.replaceAll('20 combo box', '20 text field');
  states.focused = states.focused.replaceAll('20 combo box', '20 text field');
  const refusal = { method: 'typeText', args: [url],
    error: { code: 'ACTION_UNCONFIRMED', delivery: 'unknown', retry: 'read-first' } };
  const h = await session(t, 'Firefox', states, { bundleId: firefoxBundle,
    events: [locationCommand('focused'), refusal] });
  await h.acquire();
  const result = await h.js(`await app.open(${JSON.stringify(url)}, { timeoutMs: 0 });`);
  assert.match(resultText(result), /ACTION_UNCONFIRMED/);
  assert.deepEqual(h.calls, [['pressKey', 'super+l'], ['typeText', url]]);
});
test('an ordinary Safari key keeps the delivered keyboard read', options, async t => {
  const h = await session(t, 'Safari', addressStates('Safari'));
  await h.acquire();
  const result = await h.js('await app.pressKey("Left");');
  assert.deepEqual(h.calls, [['pressKey', 'Left']], resultText(result));
  const { params } = h.driverCalls.find(call => call.method === 'pressKey');
  assert.equal(params.openLocation, undefined);
});
