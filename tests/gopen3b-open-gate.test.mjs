import assert from 'node:assert/strict';
import test from 'node:test';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';

const SHOP = 'http://127.0.0.1:5420/t/smoke-red/shop/';
const TARGET = 'http://127.0.0.1:5420/t/shipping-link/shop/';
const safariTree = ({ value = SHOP.replace('http://', ''), focused = false, url = SHOP, loaded = true, sheet = false } = {}) => [
  'Window: "sleight benchmark — Tidewell Demo Shop", App: Safari.',
  '0 standard window sleight benchmark — Tidewell Demo Shop, ID: SafariWindow?IsSecure=false',
  '\t1 toolbar',
  `\t\t2 text field (${focused ? 'focused, ' : ''}settable) Description: smart search field, Value: ${value}, ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD` +
    (focused && value ? ', Selected text: `' + value + '`' : ''),
  '\t3 tab group',
  `\t\t4 container ID: BrowserView?IsPageLoaded=${loaded}`,
  `\t\t\t5 web area Description: Tidewell Demo Shop, URL: ${url}`,
  ...sheet ? ['\t6 sheet Description: Leave page?'] : [],
  ...focused ? ['The focused UI element is 2 text field'] : [],
].join('\n');
const firefoxTree = ({ value = SHOP.replace('http://', ''), focus = 4, selected, url = SHOP } = {}) => [
  'Window: "Shop — Mozilla Firefox", App: Firefox.',
  '0 standard window Shop — Mozilla Firefox',
  '\t1 toolbar Description: Navigation',
  `\t\t2 combo box (${focus === 2 ? 'focused, ' : ''}settable) Description: Search with Google or enter address, Value: ${value}` +
    (selected === undefined ? '' : `, Selected text: \`${selected}\``),
  '\t\t3 button Description: Reload',
  `\t4 web area Description: Shop, URL: ${url}`,
  `The focused UI element is ${focus} ${focus === 2 ? 'combo box' : 'web area'}`,
].join('\n');

const SAFARI = 'com.apple.Safari', FIREFOX = 'org.mozilla.firefox';
// A scripted window: `trees` is the read sequence before the first act; `after` maps an act key to the reads that act
// produces (the last one repeats). `refuse` maps an act key to the error it throws.
function harness(createVerbs, { bundleId, start, after = {}, refuse = {}, envelopes = {}, tabCount, firefoxOpenTab = 'ready', displayOpen,
  hold = { begin: { held: true, attempted: true }, end: { held: false, restored: true } } }) {
  const calls = [], reads = [], sleeps = [], writes = [];
  let current = [start], clock = 0, rearms = 0;
  const key = (method, args) => [method, ...args.map(arg => typeof arg === 'object' ? 'handle' : arg)].join(' ');
  const verbs = createVerbs({
    gatedOpen: true, displayOpen,
    read: async () => {
      const text = current.length > 1 ? current.shift() : current[0];
      reads.push(calls.length);
      if (text instanceof Error) throw text;
      if (typeof text === 'object') return { bundleId, ...text };
      return { text, bundleId };
    },
    openHandle: async (number, purpose) => ({ handle: `h${number}`, row: number, purpose }),
    handles: async rows => rows.map(row => ({ handle: `h${row}`, row })),
    act: async (method, ...args) => {
      const name = key(method, args);
      calls.push(['act', name]);
      if (refuse[name]) {
        const entry = refuse[name], error = Array.isArray(entry) ? entry.shift() : entry;
        if (error) throw Object.assign(Error(error.code), error);
      }
      if (after[name]) current = [...after[name]];
      return { delivery: 'sent-verified', ...name === 'pressKey super+l' ? { keysDelivered: 1 } : {},
        ...name === 'pressKey super+t' ? { keysDelivered: 1, tabCount, firefoxOpenTab } : {} };
    },
    envelope: async (rung, options) => {
      calls.push(['envelope', rung, options ?? null]);
      const answer = envelopes[rung];
      return typeof answer === 'function' ? answer(options) : answer ?? null;
    },
    scope: (_name, _args, run) => run(),
    sleep: async ms => { sleeps.push(ms); clock += ms; },
    now: () => clock,
    writeEffect() {},
    write(line) { writes.push(line); },
    // gopen5 (sleight-arch ruling 1): the Firefox enhanced-UI hold through the parent's renderer lease.
    rendererHold: async phase => {
      calls.push(['hold', phase]);
      const answer = hold[phase];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    rearm() { rearms++; },
  });
  return { open: verbs.open, calls, reads, sleeps, writes, rearms: () => rearms };
}

const acts = h => h.calls.filter(call => call[0] === 'act').map(call => call[1]);
const envs = h => h.calls.filter(call => call[0] === 'envelope').map(call => [call[1], call[2]]);
const startCall = ['open-start', { field: 2, url: TARGET }];
const loadedSafari = [safariTree({ url: TARGET, value: TARGET })];
const focusedFirefox = firefoxTree({ focus: 2, selected: SHOP.replace('http://', '') });

test('D124 Safari focuses by fixed Cmd+L before any URL input', async () => {
  const h = harness(createIntentVerbs, { bundleId: SAFARI, start: safariTree(), after: {
    'pressKey super+l': [safariTree({ focused: true, value: '' })], 'pressKey Return': loadedSafari,
  } });
  const result = await h.open(TARGET);
  assert.deepEqual(acts(h), ['pressKey super+l', `typeText ${TARGET}`, 'pressKey Return']);
  assert.equal(result.done, true, result.effect);
});

test('Safari new-tab sends Cmd+T once regardless of tab count', async () => {
  for (const tabCount of [[1, 2], [1, 3]]) {
    const h = harness(createIntentVerbs, { bundleId: SAFARI, start: safariTree(), tabCount, after: {
      'pressKey super+t': [safariTree({ focused: true, value: '' })], 'pressKey Return': loadedSafari,
    } });
    const result = await h.open(TARGET, { newTab: true });
    assert.equal(result.done, true);
    assert.deepEqual(acts(h), ['pressKey super+t', `typeText ${TARGET}`, 'pressKey Return']);
  }
});

for (const code of ['USER_STOPPED', 'PERSON_TOOK_OVER']) {
  test('open halts on ' + code + ' before Return and during the landing read', async () => {
    const error = { code, parentSafety: true, delivery: 'not-sent' };
    const h = harness(createIntentVerbs, { bundleId: FIREFOX, start: firefoxTree(), refuse: { [`typeText ${TARGET}`]: error } });
    await assert.rejects(h.open(TARGET), { code });
    assert.deepEqual(acts(h), ['pressKey super+l', `typeText ${TARGET}`]);
    const landing = harness(createIntentVerbs, { bundleId: FIREFOX, start: firefoxTree(),
      after: { 'pressKey Return': [Object.assign(Error(code), error)] } });
    await assert.rejects(landing.open(TARGET), { code });
    assert.deepEqual(acts(landing), ['pressKey super+l', `typeText ${TARGET}`, 'pressKey Return']);
  });
}
