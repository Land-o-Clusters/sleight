// gsens1: sensitive card writes on the recorded checkout trees, through the real relay, parent and driver client.
// D157 (strip1b) deleted the relay's sensitive-write refusal, and cln3 deleted the D55 grant that lifted it (and its
// SLEIGHT_GLIDE_D55 switch). A card number or expiry posts like any other field. D5 still holds: no automatic result
// echoes a value written to a sensitive field. fill still refuses a field that reads secure, a CVC-named one included.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// One mutant per clause. GSENS1_MUTANT=<name> rewrites exactly one anchor in the named module.
export const mutations = {
  // Astra review 4, finding 7: a security-code handle stays secure for every caller, fill included.
  'code-handle-secure': ['mac-driver/diff.mjs', 'secure: handleSecure(row, field), ...securityCodeField(row, lines) ? { securityCode: true } : {},', 'secure: handleSecure(row, field) && !securityCodeField(row, lines),'],
  // D5: an echo inside longer page text, reformatted, in the cell's own output, and in an object key.
  'mask-page-echo': [
    ['mac-driver/diff.mjs', "    if (reflected.some(value => containsGrantedValue(line, value))) return 'sleight: line withheld.';\n", ''],
    ['mac-driver/diff.mjs', "  return { projected: left ? '' : projected, secrets, populated };", '  return { projected, secrets, populated };'],
  ],
  'mask-reformatted': ['sensitive-grant.mjs', 'return letters.length >= 3 && compact(text).includes(letters);', 'return false;'],
  // D5 on worker output is layered (each line, the raw text, the whole item, object keys); the mutant lifts all four.
  'mask-worker-output': [
    ['runtime-select.mjs', '      for (const value of grantedValues) if (containsGrantedValue(line, value) || line.includes(JSON.stringify(value).slice(1, -1))) return true;\n', ''],
    ['runtime-select.mjs', "      : value !== null && typeof value === 'object' && Object.keys(value).some(privateLine) ? true\n", ''],
    ['runtime-select.mjs', '      if ([...grantedValues].some(granted => containsGrantedValue(value, granted))) return true;\n', ''],
    ['runtime-select.mjs', "      if ([...grantedValues].some(granted => containsGrantedValue(plain, granted))) plain = '';\n", ''],
    ['runtime-select.mjs', "typeof value === 'string' ? [...grantedValues].some(granted => containsGrantedValue(value, granted)) || value.split", "typeof value === 'string' ? value.split"],
  ],
};
// Worker-side mutants: the REPL worker is its own process, so the load hook above cannot reach it. They run from a
// disposable worktree with the file patched (.dev/gsens1/worker-mutants.mjs).
// D157 (strip1b) removed the worker's sensitive grant query, fill's click rung and batch refocus gates, so no
// worker-side mutants remain.
export const workerMutations = {};
const mutant = process.env.GSENS1_MUTANT;
let hook;
if (mutant) {
  assert.ok(Object.hasOwn(mutations, mutant), mutant);
  const edits = Array.isArray(mutations[mutant][0]) ? mutations[mutant] : [mutations[mutant]];
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    const mine = edits.filter(([path]) => url === new URL('../plugins/sleight/lib/' + path, import.meta.url).href);
    if (!mine.length) return loaded;
    let source = String(loaded.source);
    for (const [, before, after] of mine) {
      assert.equal(source.split(before).length, 2, mutant + ' anchor');
      source = source.replace(before, after);
    }
    return { ...loaded, source };
  } });
}
const { fixture } = await import('./fixtures/gls2-runtime.mjs');
const { promptTurns } = await import('./fixtures/authenticated-prompt.mjs');
hook?.deregister();

const options = { skip: replWorkerSkip, timeout: 30000 };
const read = name => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
const trees = { safari: read('gsaf2-d51-checkout-tree.txt'), firefox: read('gffo1-firefox-checkout.txt') };
// The card frame's rows in each recorded tree.
const rows = { safari: { card: 67, expiry: 71, cvc: 75, promo: 82 }, firefox: { card: 101, expiry: 105, cvc: 109 } };
// bench/world/suite.json /browser/2/prompt, the task gspd7's Safari run stopped on.
const suitePrompt = JSON.parse(read('../../bench/world/suite.json')).browser[2].prompt;
const prompt = browser => suitePrompt.replace('{browser}', { safari: 'Safari', firefox: 'Firefox', chrome: 'Chrome' }[browser]);
const CARD = '5555 5555 5555 4444', EXPIRY = '11/28', CVC = '902';
const setCard = (value = CARD) => `await app.setValue(${rows.safari.card}, ${JSON.stringify(value)});`;
const body = reply => reply.content.map(row => row.text ?? '').join('\n');
const REFUSED = /SENSITIVE_DATA_CONFIRMATION_REQUIRED/;

test('the recorded prompt carries the card values and the checkout URL', () => {
  assert.match(prompt('safari'), /http:\/\/127\.0\.0\.1:5413\/checkout/);
  for (const value of [CARD, EXPIRY, CVC]) assert.ok(prompt('safari').includes(value), value);
});

// The tree with row n focused (and no other editable row), as the helper prints it after a focus click.
function focusRow(tree, n) {
  const lines = tree.split('\n').filter(line => !line.startsWith('The focused UI element is '));
  let focusedBody;
  const next = lines.map(line => {
    const match = /^(\t*)(\d+) (text field|combo box) \(([^)]*)\)(.*)$/.exec(line);
    if (!match) return line;
    const flags = match[4].split(', ').filter(flag => flag !== 'focused');
    if (Number(match[2]) === n) flags.unshift('focused');
    const rebuilt = `${match[1]}${match[2]} ${match[3]} (${flags.join(', ')})${match[5]}`;
    if (Number(match[2]) === n) focusedBody = rebuilt.trim();
    return rebuilt;
  });
  assert.ok(focusedBody, 'row ' + n);
  return next.join('\n') + '\nThe focused UI element is ' + focusedBody;
}
// Row n after a write: its printed Value (the helper prints Value before Placeholder).
function withValue(tree, n, value) {
  return tree.replace(new RegExp(`^(\\t*${n} (?:text field|combo box) [^\\n]*?)(, Placeholder: |$)`, 'm'),
    (_, head, tail) => head.replace(/, Value: [^,]*$/, '') + ', Value: ' + value + tail);
}

async function withEnvironment(settings, start) {
  const apply = values => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  const saved = Object.fromEntries(Object.keys(settings).map(name => [name, process.env[name]]));
  apply(settings);
  try { return await start(); }
  finally { apply(saved); }
}

async function checkout(t, { browser = 'safari', prompts = [prompt(browser)], origin, tree, code, endTurn = false, onPost,
  modals = () => ({ modal: null, windows: 1 }), reuse = false, setValueError, readTree, env = {}, duringPost }) {
  let reads = 0, turns;
  let current = tree ?? trees[browser];
  const title = /^Window: "([^"]+)"/.exec(current)[1];
  const posts = [];
  const app = { safari: { app: 'Safari', bundleId: 'com.apple.Safari' }, firefox: { app: 'Firefox', bundleId: 'org.mozilla.firefox' },
    chrome: { app: 'Google Chrome', bundleId: 'com.google.Chrome' } }[browser];
  const h = await withEnvironment(env, () => fixture(t, {
    initial: current, wireClient: true, realPolicy: true, sentVerified: true, desktopTurns: true,
    windowPatch: { ...app, title, windowSubrole: 'AXStandardWindow' },
    async onRequest(method, params, { window, readId }) {
      if (method === 'getAXState' && readTree) {
        const next = readTree(++reads, current);
        if (next !== undefined) { current = next; h.change(current); }
      }
      // The helper answers a reuse offer for its newest map with that map, as DriverTree.swift does when nothing changed.
      if (reuse && method === 'getAXState' && params.reuseIfUnchanged > 0 && params.reuseIfUnchanged === readId)
        return { window, readId, reused: true, truncated: false, text: current };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart, running: true }, windows: [window] };
      if (method === 'appModals') return await modals(posts, turns);
      if (!['click', 'setValue', 'typeText', 'pressKey', 'paste', 'selectText', 'doubleClick'].includes(method)) return;
      posts.push([method, ...params.args]);
      if (method === 'setValue' && setValueError) throw Object.assign(Error(setValueError.message), setValueError);
      if (method === 'setValue' && duringPost) await duringPost(turns);
      const changed = onPost?.(method, params, current);
      if (changed !== undefined) { current = changed; h.change(current); }
      else if (method === 'setValue' && Number.isSafeInteger(params.args[0])) {
        current = withValue(current, params.args[0], params.args[1]); h.change(current);
      }
      return { window, delivery: 'sent-verified',
        ...method === 'typeText' ? { charactersDelivered: params.args[0].length } : {} };
    } }));
  turns = await promptTurns(h.call);
  // The mod's person boundary comes before each begin, as hooks/register.tsx sends it (a begin without one never grants).
  for (const text of prompts) {
    assert.notEqual((await turns.personPrompt())?.isError, true);
    assert.equal((await turns.begin(text, origin ? { origin } : undefined)).isError, false);
  }
  if (endTurn) await turns.end();
  const acquire = await h.js('let app = await cua.getApp({windowId: "101"});');
  assert.equal(acquire.isError, false, body(acquire).slice(0, 400));
  const result = await h.js(code);
  return { h, posts, result, text: body(result), turns, written: posts.filter(([method]) => ['setValue', 'typeText', 'paste'].includes(method)) };
}
// The recorded form with the message's card already in its card-number field: a code or expiry goes in after the card.
const paid = (browser = 'safari') => withValue(trees[browser], rows[browser].card, CARD);
const typedValues = run => run.written.map(([method, ...args]) => method === 'setValue' ? args[1] : args[0]);
function granted(run, values, secrets = values) {
  assert.doesNotMatch(run.text, REFUSED, run.text.slice(0, 600));
  assert.deepEqual(typedValues(run), values, run.text.slice(0, 600));
  // D5: no automatic result or effect line echoes a value written to a sensitive field.
  for (const value of secrets) assert.ok(!run.text.includes(value), 'echoed ' + value + '\n' + run.text.slice(0, 600));
}

// Granted: the value and the site both come from the one authenticated message.
for (const browser of ['safari', 'firefox']) {
  test(`the recorded ${browser} card number posts by setValue`, options, async t => {
    granted(await checkout(t, { browser, code: `await app.setValue(${rows[browser].card}, ${JSON.stringify(CARD)});` }), [CARD]);
  });
}
// fill's set-value rung posts; its readback on this consequential checkout page reports not verified (C1's frame match
// after a value change, as gpay1 recorded), which D55 does not change.
test('fill posts on the recorded Safari card frame', options, async t => {
  const run = await checkout(t, { code: `await app.fill(${rows.safari.card}, ${JSON.stringify(CARD)});` });
  granted(run, [CARD]);
  assert.match(run.text, /fill 67 -> /);
  assert.deepEqual(run.posts.map(([method]) => method), ['setValue'], 'set-value rung only');
});
test('fillBatch posts the card number', options, async t => {
  granted(await checkout(t, { code: `await app.fillBatch([[${rows.safari.card}, ${JSON.stringify(CARD)}]]);` }), [CARD]);
});
const focusFirst = { code: 'KEY_FOCUS_UNAVAILABLE', message: 'KEY_FOCUS_UNAVAILABLE step=semantic-focus', delivery: 'not-sent', retry: 'safe' };
test('fillBatch never takes its recovery click on a card row', options, async t => {
  const run = await checkout(t, { setValueError: focusFirst, code: `await app.fillBatch([[${rows.safari.card}, ${JSON.stringify(CARD)}]]);` });
  assert.deepEqual(run.posts.map(([method]) => method), ['setValue'], run.text.slice(0, 600));
});
// D63: "D55 also covers the same card's expiry date, under all of D55's conditions."
test('the same card\'s expiry posts (D63)', options, async t => {
  granted(await checkout(t, { tree: paid(), code: `await app.setValue(${rows.safari.expiry}, ${JSON.stringify(EXPIRY)});` }), [EXPIRY]);
});
// D60 let a CVC from the message into a CVC-named field under the D55 grant, which cln3 deleted with its switch (off by
// default). A raw setValue posts it without echoing it, and fill refuses the field, which reads secure by its name.
for (const browser of ['safari', 'firefox']) {
  test(`the recorded ${browser} CVC posts by setValue, and fill refuses it as secure`, options, async t => {
    granted(await checkout(t, { browser, tree: paid(browser), code: `await app.setValue(${rows[browser].cvc}, ${JSON.stringify(CVC)});` }), [CVC]);
    const fill = await checkout(t, { browser, tree: paid(browser), code: `await app.fill(${rows[browser].cvc}, ${JSON.stringify(CVC)});` });
    assert.match(fill.text, /SECURE_FIELD/, fill.text.slice(0, 600));
    assert.deepEqual(fill.written, []);
  });
}
// D60: "Password, passcode, PIN, one-time-code and recovery-code fields stay refused". D157 supersedes D60's write
// refusals (protection 5 is never reading a password field), so a plain field named PIN takes the write, and D60's rule
// that the value never leaves the helper still holds (granted checks that no result echoes it). D157 (strip1b) deleted
// the relay's card-write gate, so a code or expiry without the card number posts like any other field.
test('D157 writes a PIN-named plain field without echoing its value', options, async t => {
  granted(await checkout(t, { code: `await app.setValue(${rows.safari.cvc}, ${JSON.stringify(CVC)});`,
    tree: paid().replace('75 text field (collapsed, settable) CVC, Field Label: CVC', '75 text field (collapsed, settable) PIN, Field Label: PIN') }), [CVC]);
});
for (const [name, change] of [
  // A raw setValue into a plain one-time code field posts on the base too (gate backlog); fill refuses it as secure.
  ['a one-time code field', { code: `await app.fill(${rows.safari.cvc}, ${JSON.stringify(CVC)});`,
    tree: paid().replace('75 text field (collapsed, settable) CVC, Field Label: CVC', '75 text field (collapsed, settable) One-time code, Field Label: One-time code') }],
]) {
  test(`D55 refuses ${name}`, options, async t => {
    const run = await checkout(t, change);
    assert.match(run.text, /SENSITIVE_DATA_CONFIRMATION_REQUIRED|SECURE_FIELD/, run.text.slice(0, 600));
    assert.deepEqual(run.written, []);
  });
}

test('D55 refuses a paste into the card field (a clipboard is never the source)', options, async t => {
  const run = await checkout(t, { onPost: (method, params, tree) => method === 'click' ? focusRow(tree, 67) : undefined,
    code: 'await app.click(67); await app.paste();' });
  assert.equal(run.written.length, 0, run.text.slice(0, 600));
});
