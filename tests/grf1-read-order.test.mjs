import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// Recorded Glide cells exercise target binding, Stop and the safety-core policies.
const MATCH = 'function matchTarget(delivered, current, target, evidence) {\n';
const mutations = {
  position: ['mac-driver/diff.mjs', MATCH, MATCH + '  if (current[target]) return { to: target };\n'],
  role: ['mac-driver/diff.mjs', MATCH, MATCH + '  { const hit = current.find(row => row.role === delivered[target]?.role); if (hit) return { to: hit.index }; }\n'],
  label: ['mac-driver/diff.mjs', MATCH, MATCH + '  { const label = row => identityText(row.body).slice(row.role.length); const d = delivered[target];' +
    ' const hit = d && current.find(row => label(row) === label(d)); if (hit) return { to: hit.index }; }\n'],
  focus: ['mac-driver/diff.mjs', '    if (matchTarget(delivered.lines, current.lines, from, actions).to !== now.index) return false;\n', ''],
  keymark: ['mac-driver/diff.mjs', '    actions.keyFocus = { from, readId: entry.snapshot.readId };\n',
    "    actions.keyFocus = { from, readId: entry.snapshot.readId };\n    if (method === 'pressKey') { actions.acted.add(from); actions.focus = from; }\n"],
  keyTwin: ['mac-driver/diff.mjs', '    if (fingerprint(now) !== identity || fingerprintCount(delivered.lines, identity) !== 1 ||\n        fingerprintCount(current.lines, identity) !== 1) return false;\n', ''],
  textTakeover: ['repl/client.mjs', 'if (action && cell.facts.textTakeover)', 'if (false)'],
};
let hook;
if (process.env.GRF1_MUTANT) {
  assert.ok(Object.hasOwn(mutations, process.env.GRF1_MUTANT), 'known broken variant');
  const [file, ...pairs] = mutations[process.env.GRF1_MUTANT];
  const target = new URL('../plugins/sleight/lib/' + file, import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== target) return result;
    let source = String(result.source);
    for (let i = 0; i < pairs.length; i += 2) {
      assert.ok(source.includes(pairs[i]), 'mutation anchor');
      source = source.replace(pairs[i], pairs[i + 1]);
    }
    return { ...result, source };
  } });
}
const { createMacReadState } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const { TREES, text, GROUP_O, SETTLE, recorded, RUNTIME, fixture, connect, notDone, SURVEY, surveyAct } =
  await import('./fixtures/grf1-runtime.mjs');
hook?.deregister();

const SURVEY_BATCH = 'await app.setValue(44, "p10");\nawait app.setValue(48, "eli.vasquez-park@example.org");\nawait app.click(70);\n' +
  'await app.click(85);\nawait app.click(102);\nawait app.click(113);\nawait app.click(149);\nawait app.click(167);\n' +
  'const radio = 182; await app.click(radio);\nawait app.setValue(187, "Love the new onboarding. The pricing page could be clearer about seats.");\nawait app.getAXState();';

const TRAVEL = { app: 'Safari', title: 'sleight benchmark — Book a trip · Skyway', bundleId: 'com.apple.Safari', tree: 'travelShown' };
const travelAct = ({ moveFocus = false, keyDelivery = 'sent-verified' } = {}) => (method, params, tree) => {
  if (method === 'click') { tree.focus(params.args[0], 'text field'); return { delivery: 'sent-verified' }; }
  if (method === 'pressKey') {
    if (moveFocus) tree.focus(38, 'text field');
    return { delivery: keyDelivery, ...keyDelivery === 'sent-unverified' ? { retry: 'read-first' } : {}, requiresRead: true };
  }
  tree.edit(35, line => line.replace('Value: Mira Okonk', 'Value: Mira Okonkow-Hale'));
  if (tree.lines.at(-1).includes(' 35 ')) tree.lines[tree.lines.length - 1] = 'The focused UI element is ' + tree.lines[tree.at(35)].trim();
  return { delivery: 'sent-unverified', retry: 'read-first' };
};
// D157 (strip1b) resolves numbers against the newest map, so the stale-row stop, D2's shown-tree rule after a turn
// end, the acted-field drift rule for keyFocus and the ambiguous-basis refusal are gone.
test('End then typeText goes on into the field the model clicked or was shown focused', { skip: replWorkerSkip }, async t => {
  for (const [code, expected] of [
    ['await app.click(35);\nawait app.pressKey("End");\nawait app.typeText("ow-Hale");', [['click', 35], ['pressKey', 'End'], ['typeText', 'ow-Hale']]],
    ['await app.pressKey("End");\nawait app.typeText("ow-Hale");', [['pressKey', 'End'], ['typeText', 'ow-Hale']]]]) {
    const f = await fixture(t, { ...TRAVEL, act: travelAct() });
    const out = text(await f.js(code));
    assert.deepEqual(f.inputs(), expected, out);
    assert.doesNotMatch(out, GROUP_O, out);
    assert.deepEqual(notDone(out), [], out);
  }
});
// The Sonnet review's S4 copies the recorded Full name group before the
// original and focuses the empty twin. Number the copied rows as the helper does.
function focusTravelTwin(tree) {
  const start = tree.at(33), group = tree.lines.slice(start, start + 3);
  group[2] = group[2].replace(/, Value: .*$/, '');
  tree.lines.splice(start, 0, ...group);
  for (let i = 1; i < tree.lines.length - 1; i++)
    tree.lines[i] = tree.lines[i].replace(/^(\t*)\d+ /, (_, tabs) => `${tabs}${i - 1} `);
  tree.focus(35, 'text field');
}

function travelReadState(tree) {
  const window = { windowId: '39424', processStart: '100.25', pid: 120, bundleId: TRAVEL.bundleId, app: TRAVEL.app,
    title: TRAVEL.title, identityVerified: true, onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 900 } };
  const binding = { windowId: window.windowId, processStart: window.processStart };
  const reads = createMacReadState({ shift: true });
  const first = reads.read({ window, text: tree.text(), readId: 1 });
  reads.endCell([{ type: 'text', text: tree.text() }], [first]);
  reads.read({ window, text: tree.text(), readId: 2 });
  return { reads, binding };
}

test('grf1b review F-1: an already-shown twin still defeats key focus identity', () => {
  const tree = recorded('travelShown');
  focusTravelTwin(tree);
  const { reads, binding } = travelReadState(tree);
  assert.equal(reads.keyFocus(binding, 1, 'typeText'), false);
});

test('grf1b review F-3 (S1m): a missing shown number preserves the refusal before absorption', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { ...SURVEY, act: () => ({ delivery: 'sent-verified', requiresRead: true }) });
  const out = text(await f.js('await app.click(70);\ntry { await app.click(999); } catch (e) { console.log("rebind=" + e.rebind); throw e; }'));
  assert.deepEqual(f.inputs(), [['click', 70]], out);
  assert.match(out, /^rebind=undefined$/m, out);
});

// speed3-verbs as3-safari-survey-p09-G-r1 call 7: a fill ended ACTION_UNCONFIRMED (delivery unknown) with no
// complete read delivered, and the next call's click met READ_FIRST_REQUIRED. Here the read after the fill is cut
// (truncated), so nothing recovers the outcome. Direct also records unknown delivery in the verification latch.
// The next call ends with one not-done line and its fresh tree. That delivered tree lets the call after it act.
test('secure fields, clipboard rows and person takeover still stop a batch', { skip: replWorkerSkip }, async t => {
  // gint25-run1 firefox-haiku-handoff-E-r1 tool result 8: Email 37, the secure Password 40.
  const handoff = { app: 'Firefox', title: 'Sign in to continue · Checkout', bundleId: 'org.mozilla.firefox', tree: 'handoffSignin' };
  const clickFocus = role => (method, params, tree) => {
    if (method === 'click') { tree.focus(params.args[0], role); return { delivery: 'sent-verified', requiresRead: true, read: true }; }
    return { delivery: 'sent-verified' };
  };
  // The secure Password row stays blocked after input to either the label or the Email field.
  let f = await fixture(t, { ...handoff, act: () => ({ delivery: 'sent-verified', requiresRead: true, read: true }) });
  let out = text(await f.js('await app.click(36);\nawait app.setValue(40, "hunter2");\nawait app.click(41);'));
  assert.deepEqual(f.inputs(), [['click', 36]], out);
  assert.match(out, /SECURE_FIELD|STALE_READ/, out);
  assert.doesNotMatch(out, /hunter2/, out);
  f = await fixture(t, { ...handoff, act: clickFocus('text field') });
  out = text(await f.js('await app.click(37);\nawait app.setValue(40, "hunter2");\nawait app.click(41);'));
  assert.deepEqual(f.inputs(), [['click', 37]], out);
  assert.match(out, /SECURE_FIELD|STALE_READ/, out);
  assert.doesNotMatch(out, /hunter2/, out);

  // gint27-run1 firefox-haiku-mdn-E-r1 tool result 4: the address combo box 17, a code block's Copy button 89.
  f = await fixture(t, { app: 'Firefox', title: "418 I'm a teapot - HTTP | MDN", bundleId: 'org.mozilla.firefox', tree: 'mdnCopy', act: clickFocus('combo box') });
  out = text(await f.js('await app.click(17);\nawait app.click(89);\nawait app.click(17);'));
  assert.deepEqual(f.inputs(), [['click', 17]], out);
  assert.match(out, /This action would overwrite the clipboard/, out);
  assert.doesNotMatch(out, /TARGET_CHANGED/, out);

  // The second click reaches the native gate, which reports the person's input and stops the cell.
  f = await fixture(t, { ...SURVEY, act: (method, params, tree) => {
    if (method === 'click' && params.args[0] === 85)
      throw Object.assign(Error('fixture refusal'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent', retry: 'read-first', personTookOver: true });
    return surveyAct(method, params, tree);
  } });
  out = text(await f.js('await app.click(70);\nawait app.click(85);\nawait app.click(102);'));
  assert.deepEqual(f.inputs(), [['click', 70], ['click', 85]], out);
  assert.match(out, /PERSON_TOOK_OVER/, out);
});

const unread = () => ({ delivery: 'sent-verified', requiresRead: true });

// End to end through the relay's own native policy (no stub). The checkout tree is recorded in race-1017
// (tests/fixtures/payment-gate/firefox-checkout-luna.txt, 2026-10-19): Pay now 86, its cookie notice's Accept all 90.
const CHECKOUT = { app: 'Firefox', title: 'Checkout · Northbound Supply', bundleId: 'org.mozilla.firefox' };
TREES.checkoutLuna = { text: readFileSync(new URL('./fixtures/payment-gate/firefox-checkout-luna.txt', import.meta.url), 'utf8')
  .trimEnd().replace('87 container Cookie notice', '87 dialog Cookie consent') };
// D157 (strip1b) deleted Glide's cookie-consent refusal, so only the payment ask (protection 3) is checked here.
test('real policy: Pay now asks after earlier input',
  { skip: replWorkerSkip }, async t => {
    for (const target of [86]) {
      const asks = [];
      const paymentCard = { ask: request => { asks.push(request); return Promise.resolve(undefined); }, close() {} };
      const f = await fixture(t, { ...CHECKOUT, tree: 'checkoutLuna', act: unread, realPolicy: true, paymentCard });
      const out = text(await f.js(`await app.click(57);\nawait app.click(${target});\nawait app.click(81);`));
      assert.deepEqual(f.inputs(), [['click', 57]], out);
      assert.match(out, target === 86 ? /PAYMENT_REQUIRED/ : /accepting cookies is blocked/i, out);
      assert.equal(asks.length, target === 86 ? 1 : 0, out);
    }
  });

test('real policy: Stop and Escape prevent every later post in the cell',
  { skip: replWorkerSkip }, async t => {
    // Stop: the person stops while click 70's unread outcome is pending.
    let f;
    f = await fixture(t, { ...SURVEY, realPolicy: true, act: (method, params, tree) => {
      if (params.args[0] === 70) f.runtime.safety.stop();
      return surveyAct(method, params, tree);
    } });
    let out = text(await f.js('await app.click(70);\nawait app.click(85);\nawait app.click(102);'));
    assert.deepEqual(f.inputs(), [['click', 70]], out);
    assert.match(out, /USER_STOPPED/, out);
    // Escape can reach the helper before the host hook. A worker catch cannot resume input in either order.
    for (const hostHook of [true, false]) {
      f = await fixture(t, { ...SURVEY, realPolicy: true, act: (method, params, tree) => {
        if (params.args[0] !== 70) return surveyAct(method, params, tree);
        if (hostHook) f.runtime.safety.stop({ by: 'escape' });
        throw Object.assign(Error('stopped'), { code: 'USER_STOPPED', next: 'stop-tell-user', delivery: 'sent-unverified', retry: 'read-first' });
      } });
      out = text(await f.js('try { await app.click(70); } catch {}\nawait app.click(85);\nawait app.click(102);'));
      assert.deepEqual(f.inputs(), [['click', 70]], out);
      assert.match(out, /USER_STOPPED/, out);
      assert.doesNotMatch(out, /^click 102/m, out);
    }
  });

// gcell1: the cell rule is the default. There is no absorb switch: with the old variable set to '0' and the direct
// flag unset, the recorded batch runs to its end.
// Nit: a key keyFocus admitted marks its field acted only once the key is sent. Recorded travel tree, shown focus
// on Full name (35); its value changes by itself before the next key.

// The recorded score click inserts the why field ahead of the support question.

for (const parentOnly of [undefined, 'PERSON_TOOK_OVER']) test('a witnessed partial text stop fences the cell across windows' +
  (parentOnly ? ' (parent alone)' : ''), { skip: replWorkerSkip }, async t => {
  const [call, receipt] = readFileSync(new URL('./fixtures/gpt1-form-travel.jsonl', import.meta.url), 'utf8')
    .trim().split('\n').map(JSON.parse);
  const code = call.message.content.find(item => item.type === 'tool_use').input.code;
  const typed = JSON.parse(/app\.typeText\(("(?:[^"\\]|\\.)*")\)/.exec(code)[1]);
  const delivered = Number(/typeText\(\) unknown, (\d+) of/.exec(receipt.message.content[0].content)[1]);
  const f = await fixture(t, { ...TRAVEL, secondWindow: true, parentOnly, act: (method, params, tree) => {
    if (method === 'typeText') throw Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER',
      delivery: 'unknown', retry: 'read-first', personTookOver: true, charactersDelivered: delivered });
    return travelAct()(method, params, tree);
  } });
  const acquired = await f.js('let other = await cua.getApp({windowId: 39425});');
  assert.equal(acquired.isError, false, text(acquired));
  const out = text(await f.js(`await app.click(38); try { await app.typeText(${JSON.stringify(typed)}); } catch {}
    try { await other.getAXState(); console.log("Fresh read"); } catch (e) { console.log("Read", e.code); }
    try { await other.click(35); } catch (e) { console.log("Next", e.code); }`));
  assert.deepEqual(f.inputs(), [['click', 38], ['typeText', typed]], out);
  assert.match(out, /PERSON_TOOK_OVER/);
  assert.match(out, parentOnly ? /Fresh read/ : /Read USER_STOPPED/);
  assert.match(out, parentOnly ? /Next PERSON_TOOK_OVER/ : /Next USER_STOPPED/);
});
