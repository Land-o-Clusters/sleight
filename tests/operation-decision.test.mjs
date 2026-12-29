import { assertCurrent } from './fixtures/legacy-read.mjs';
import assert from 'node:assert/strict';
import { parseDecision } from './fixtures/decision-wire.mjs';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createDecisionLedger } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { decisionResult, decisionText, inlineChoice } from '../plugins/sleight/lib/repl/cell-contract.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { decisions, keyedFixture as runtimeFixture, worker } from './fixtures/operation-runtime.mjs';

const recording = JSON.parse(readFileSync(new URL('./fixtures/gspd6-p10-recording.json', import.meta.url)));
const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'org.mozilla.firefox',
  app: 'Firefox', title: 'Customer survey · Tidewell', identityVerified: true };
const read = (reads, text = recording.afterScore.rows.join('\n'), extra = {}) =>
  reads.read({ window, readId: 1, text, truncated: false, ...extra });
const click = (reads, target, readId = 1) => assertCurrent(reads, 'click', {
  windowId: window.windowId, processStart: window.processStart, readId, args: [target] }, 2);
const decision = (snapshot, text, choices) => decisionResult({ op: 'getApp', state: { read: snapshot.readId }, proof: true, choices });
const show = (reads, first, snapshots = [first], options = {}) =>
  reads.prepareDisplay([{ type: 'text', text: first.text }], snapshots, { decision, ...options });

test('recorded reveal lists 186 as a choice and omits 187', () => {
  const reads = createMacReadState(), first = read(reads);
  const display = show(reads, first);
  const answer = parseDecision(display.content[0].text);
  assert.deepEqual(answer.choices.filter(row => [176, 186, 187, 191, 194].includes(row.n)).map(({ n, op, batch }) =>
    [n, op, batch]), [[176, 'setValue', true], [186, 'click', true], [191, 'setValue', true], [194, 'click', false]]);
  assert.equal(answer.choices.find(row => row.n === 186).label, 'No');
  display.commit();
  assert.equal(typeof click(reads, 186), 'function');
});

const header = 'Window: "Customer survey · Tidewell", App: Firefox.\n0 standard window Survey\n';
const envelope = reply => JSON.parse(reply.content.find(item => item.text?.startsWith('{"v":1,')).text);
test('inline formatting preserves standalone private comparisons without publishing internal fields', () => {
  const choices = [{ n: 1, role: 'link', label: 'Item', op: 'click' },
    { n: 2, role: 'radio button', label: 'Yes', op: 'click' }];
  const url = 'https://example.test/item', radio = 'radio button Yes, Value: 0';
  const text = [inlineChoice(choices[0], 'link Item, URL: ' + url), inlineChoice(choices[1], radio)];
  const result = decisionResult({ op: 'getAXState', proof: true, state: { read: 1, text }, choices });
  assert.ok(Object.values(result.choices[0]).includes(url));
  assert.ok(Object.values(result.choices[1]).includes(radio));
  assert.doesNotMatch(decisionText(result), /inlineSource/);
});
test('Firefox links stay with their own price and still bind to the displayed number', worker, async t => {
  const f = await runtimeFixture(t, { firefox: true, title: window.title, tree: header + [
    '\t1 web area Description: Shop, URL: https://example.test/',
    '\t\t2 link Description: Harbor mug, URL: https://example.test/harbor',
    '\t\t3 text blue · $18.00',
    '\t\t4 link Fjord mug, URL: https://example.test/fjord',
    '\t\t5 text blue · $14.00',
    '\t\t6 link (disabled) Unavailable, URL: https://example.test/other',
    '\t\t7 link More',
  ].join('\n') });
  const wire = envelope(f.acquired);
  const i = wire.state.text.indexOf('text blue · $18.00');
  assert.deepEqual(wire.state.text.slice(i - 1, i + 5), [
    '2 click link: Harbor mug\thttps://example.test/harbor', 'text blue · $18.00',
    '4 click link: Fjord mug\thttps://example.test/fjord', 'text blue · $14.00',
    'link (disabled) Unavailable, URL: https://example.test/other', '7 click link: More',
  ]);
  assert.equal(wire.choices, undefined);
  await f.js('await app.click(4)');
  assert.deepEqual(f.posts, [['click', 4]]);
});
test('radio choices carry the batch flag, label, focus and value once in document order', worker, async t => {
  const f = await runtimeFixture(t, { firefox: true, title: window.title, tree: header + [
    '\t1 web area Description: Survey, URL: https://example.test/',
    '\t\t2 text Speed', '\t\t3 radio button Description: Speed: Neutral, Value: 0',
    '\t\t4 text Design', '\t\t5 radio button (focused, checked) Description: Design: Neutral, Value: 1',
    '\t\t6 radio button (disabled) Other, Value: 0', '\t\t7 button Continue',
  ].join('\n') });
  const wire = envelope(f.acquired);
  assert.deepEqual(wire.choices, ['7 click button: Continue']);
  const i = wire.state.text.indexOf('text Speed');
  assert.deepEqual(wire.state.text.slice(i, i + 5), [
    'text Speed', '3 click batch radio button: Speed: Neutral\tValue: 0',
    'text Design', '5 click batch radio button: Design: Neutral\t(focused, checked) Value: 1',
    'radio button (disabled) Other, Value: 0',
  ]);
  await f.js('await app.fillBatch([[3]])');
  assert.deepEqual(f.posts, [['click', 3]]);
});
test('only unchanged browser chrome folds, and each link keeps its own destination', worker, async t => {
  const options = { firefox: true, title: window.title, tree: header + [
    '\t1 toolbar Description: Navigation', '\t\t2 button Back',
    '\t3 web area Description: Shop, URL: https://example.test/',
    '\t\t4 link Shop, URL: https://example.test/one', '\t\t5 link (collapsed) Shop, URL: https://example.test/two',
    '\t\t6 toolbar Description: Page', '\t7 close button', '\t8 minimize button',
  ].join('\n') };
  const f = await runtimeFixture(t, options);
  assert.ok(decisions(f.acquired)[0].state.text.includes('toolbar Description: Navigation'));
  const again = await f.js('await app.getAXState()');
  const [answer] = decisions(again);
  assert.ok(answer.state.text.includes('Browser chrome unchanged.'), JSON.stringify(answer));
  assert.ok(answer.state.text.includes('toolbar Description: Page'));
  assert.ok(!answer.state.text.some(line => line.startsWith('link ') || line === 'toolbar Description: Navigation'));
  assert.deepEqual(answer.choices.map(c => c.n), [2, 4, 5]);
  const wire = envelope(again);
  assert.deepEqual(wire.choices, ['2 click button: Back']);
  assert.deepEqual(wire.state.text.filter(line => line.includes(' click link: ')), ['4 click link: Shop\thttps://example.test/one',
    '5 click link: Shop\t(collapsed) https://example.test/two']);
  options.tree = options.tree.replace('Navigation', 'Changed').replace('4 link Shop', '4 link (focused) Shop');
  const [changed] = decisions(await f.js('await app.getAXState()'));
  assert.ok(changed.state.text.includes('toolbar Description: Changed'));
  assert.ok(changed.state.text.includes('link (focused) Shop, URL: https://example.test/one'));
});
test('worker publication keeps the reference setter and redacts its value from the entire reply', worker, async t => {
  const f = await runtimeFixture(t, { firefox: true, title: window.title, tree: recording.beforeScore.rows.join('\n') });
  const answers = decisions(f.acquired);
  assert.equal(answers.length, 1);
  assert.equal(answers[0].choices.find(row => row.n === 44)?.batch, true);
  assert.doesNotMatch(JSON.stringify(f.acquired), /\bp10\b/);
  assert.deepEqual(f.posts, []);
});
test('a broad label match never grants a private, ambiguous or unnamed control', () => {
  for (const replacement of ['Card security code', 'Account number', 'Password', 'Pay now', '']) {
    const reads = createMacReadState();
    const text = recording.beforeScore.rows.join('\n').replaceAll('Reference code', replacement);
    const first = read(reads, text.replace('44 text field (settable) ,', '44 text field (settable) Description: ,'));
    const result = show(reads, first);
    const choices = parseDecision(result.content[0].text).choices;
    assert.equal(choices.some(row => row.n === 44 && row.batch), false, replacement);
  }
  const reads = createMacReadState(), first = read(reads, header + '\t1 web area URL: https://example.test/\n' +
    '\t\t2 text field (settable) Reference code, Value: one\n\t\t3 text field (settable) Reference code, Value: two');
  assert.deepEqual(parseDecision(show(reads, first).content[0].text).choices, []);
});
test('the recorded reference field lists only its label and admits its own displayed number', () => {
  const reads = createMacReadState(), first = read(reads, recording.beforeScore.rows.join('\n'));
  const display = show(reads, first, [first], { decision(snapshot, text, choices) {
    assert.doesNotMatch(text, /Value: p10\b/);
    assert.match(text, /44 text field .*Reference code, Value: \[value hidden\]/);
    return decision(snapshot, text, choices);
  } });
  const answer = parseDecision(display.content[0].text);
  assert.deepEqual(answer.choices.find(row => row.n === 44),
    { n: 44, role: 'text field', label: 'Reference code', op: 'setValue', batch: true });
  display.commit();
  assert.equal(typeof assertCurrent(reads, 'setValue', { windowId: window.windowId,
    processStart: window.processStart, readId: 1, args: [44, 'next'] }, 2), 'function');
});
test('TextEdit keeps its setter and terminal newline in the document read', () => {
  const recorded = readFileSync(new URL('./fixtures/gturn1a-textedit-close.jsonl', import.meta.url), 'utf8').split('\n');
  const text = JSON.parse(recorded[8]).message.content[0].content.find(row => row.text.startsWith('Window:')).text;
  const reads = createMacReadState(), first = read(reads, text, { window: { ...window,
    app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'b93ed3f8-edit.txt' } });
  const display = show(reads, first, [first], { decision(snapshot, facts, choices) {
    assert.ok(facts.includes('Value: alpha delta gamma\\n, ID: First Text View'));
    return decision(snapshot, facts, choices);
  } });
  assert.deepEqual(parseDecision(display.content[0].text).choices.find(row => row.n === 2),
    { n: 2, role: 'text entry area', label: '', op: 'setValue', batch: false });
});
test('the recorded Finder rename lists the selectable owner and its field separately', () => {
  const text = readFileSync(new URL('./fixtures/gtf15-finder-tree.txt', import.meta.url), 'utf8');
  const reads = createMacReadState(), first = read(reads, text, { window: { ...window,
    title: 'Files-6acaf2db-e6da626707f2f456', bundleId: 'com.apple.finder', app: 'Finder' } });
  const display = show(reads, first), { choices } = parseDecision(display.content[0].text);
  assert.deepEqual(choices.find(row => row.n === 96), { n: 96, role: 'row', label: 'alpha.txt', op: 'fill', batch: false });
  assert.equal(choices.find(row => row.n === 99)?.op, 'setValue');
});
const tree = header + '\t1 button Go\n\t2 text Hidden, ID: omit\n\t3 button Go\n\t4 button (disabled) Stop\n\t5 button\n\t\t6 text Next';
test('distinct twins and owned labels appear in choices', () => {
  const reads = createMacReadState(), first = read(reads, tree);
  const display = show(reads, first);
  assert.deepEqual(parseDecision(display.content[0].text).choices.map(({ n, label }) => [n, label]), [[1, 'Go'], [3, 'Go'], [5, 'Next']]);
  display.commit();
});
test('a sent click returns the observed change and choices in the same decision', worker, async t => {
  const options = {
    tree: ['Window: "Shop", App: Safari.', '0 standard window Shop',
      '\t1 web area Description: Shop, URL: https://example.test/start',
      '\t\t2 checkbox Details, Value: 0'].join('\n'),
    beforePost() { options.tree += '\n\t\t3 text Visible now\n\t\t4 button Next'; },
    result: () => ({ delivery: 'sent-unverified', requiresRead: true }),
  };
  const f = await runtimeFixture(t, options);
  const reply = await f.js('await app.click(2)');
  assert.equal(reply.isError, false);
  const [answer, extra] = decisions(reply);
  assert.equal(extra, undefined);
  assert.equal(answer.op, 'click');
  assert.deepEqual(answer.steps, [[1, 2, 'sent']]);
  assert.ok(answer.state.read > answer.basis);
  assert.equal(answer.state.settled, true);
  assert.match(answer.state.text.join('\n'), /Visible now/);
  assert.ok(answer.choices.some(row => row.n === 4 && row.label === 'Next'));
  assert.deepEqual(f.posts, [['click', 2]]);
  assert.equal(f.calls.filter(c => c.method === 'getAXState' && c.params.read === 'full').length, 1);
  assert.deepEqual([answer.status, answer.unresolved, answer.needRead], ['done', 0, false]);
});
test('Finder fill reports the sent name change and preserves the native settle cap', worker, async t => {
  let tree = readFileSync(new URL('./fixtures/gtf15-finder-tree.txt', import.meta.url), 'utf8');
  const finder = { ...window, app: 'Finder', bundleId: 'com.apple.finder', title: 'Files-6acaf2db-e6da626707f2f456' };
  let writes = 0;
  const f = await runtimeFixture(t, { cell: () => 'let app = await cua.getApp("Finder");', create(options) {
    const { driver } = options, respond = driver.respond.bind(driver);
    driver.respond = async (method, ...args) => {
      if (method === 'resolveApp') return { app: { id: finder.bundleId, name: finder.app, pid: finder.pid,
        processStart: finder.processStart }, windows: [finder] };
      if (method === 'setValue') {
        writes++;
        tree = tree.replaceAll('alpha.txt', 'renamed.txt');
        return { window: finder, delivery: 'sent-unverified' };
      }
      const reply = await respond(method, ...args);
      if (reply.window) reply.window = finder;
      if (method === 'getAXState') Object.assign(reply, { text: tree, settled: !writes });
      return reply;
    };
    return createOwnRuntime(options);
  } });
  const result = await f.js('await app.fill(99, "renamed.txt");');
  assert.equal(result.isError, false, JSON.stringify(result.content).slice(0, 500));
  const [fill] = decisions(result);
  assert.equal(writes, 1);
  assert.deepEqual([fill.op, fill.status, fill.unresolved, fill.steps], ['fill', 'done', 0, [[1, 99, 'sent']]]);
  assert.equal(fill.state.settled, false);
  assert.match(fill.state.text.join('\n'), /Value: renamed\.txt/);
});
test('opening a menu alone cannot complete a failed choice', worker, async t => {
  const f = await runtimeFixture(t, { tree: ['Window: "Shop", App: Safari.', '0 standard window Shop',
    '\t1 combo box Country'].join('\n'), result: () => ({ delivery: 'sent-unverified' }) });
  const result = await f.js('await app.choose(1, "Missing")');
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /ELEMENT_NOT_FOUND/);
  assert.deepEqual(f.posts, [['click', 1]]);
  const [answer] = decisions(result);
  assert.deepEqual([answer.status, answer.unresolved], ['partial', 1]);
});
test('only done drops empty fields and keeps the evidence for sent steps', () => {
  const wire = plan => JSON.parse(decisionText(decisionResult(plan)));
  assert.deepEqual(wire({ op: 'getApp', proof: true }),
    { v: 1, op: 'getApp', status: 'done', prefix: 0, unresolved: null, needRead: false });
  assert.deepEqual(wire({ op: 'click', basis: 8, rows: [4], outcomes: ['sent'], needRead: true }),
    { v: 1, op: 'click', basis: 8, status: 'done', steps: [[1, 4, 'sent']], prefix: 0, unresolved: 0, needRead: true });
  for (const fields of [{ cancelled: true }, { code: 'USER_STOPPED' }, { outcomes: ['unknown'] }, { outcomes: ['lost'] }]) {
    const plan = { op: 'click', rows: [4], ...fields };
    assert.deepEqual(wire(plan), decisionResult(plan));
  }
});
test('sent tail, proof loss, unknown delivery and stop preserve ordinal accounting', () => {
  const plan = { op: 'fillBatch', basis: 31, rows: [44, 48, 70, 85, 102, 113, 149, 167, 182],
    outcomes: [...Array(6).fill('verified'), 'sent'], state: { read: 32 }, choices: [{ n: 186 }] };
  const answer = decisionResult(plan);
  assert.deepEqual(answer.steps.slice(6), [[7, 149, 'sent'], [8, 167, 'untouched'], [9, 182, 'untouched']]);
  assert.deepEqual([answer.status, answer.prefix, answer.unresolved, answer.untouchedFrom], ['partial', 6, 8, 8]);
  plan.outcomes[0] = 'lost';
  plan.outcomes[6] = 'unknown';
  const lost = decisionResult({ ...plan, needRead: true });
  assert.deepEqual([lost.status, lost.prefix, lost.lost, lost.choices], ['unknown', 0, [1], []]);
  assert.equal(lost.steps[1][2], 'verified');
  assert.equal(decisionResult({ ...plan, cancelled: true }).state, null);
});
test('a worker summary cannot verify open or override an unknown native receipt', () => {
  const ledger = createDecisionLedger();
  const row = ledger.arrive('pressKey', window, { verb: 'open', verbId: 1, action: true });
  ledger.settle(row, { delivery: 'sent-verified', done: true }, null, true);
  assert.equal(decisionResult(row).status, 'done');
  assert.deepEqual(decisionResult(row).steps, [[1, null, 'sent']]);
  ledger.settle(row, null, { code: 'DRIVER_EXIT' }, true);
  ledger.settle(row, { delivery: 'sent-verified' }, null, true);
  assert.equal(decisionResult(row).status, 'unknown');
});
test('a send error, partial text or refused step never becomes a completed send', () => {
  for (const [receipt, error] of [[{ delivery: 'sent-partial' }], [{ delivery: 'not-sent', charactersDelivered: 1 }],
    [null, { delivery: 'sent-unverified', code: 'AX_UNAVAILABLE' }]]) {
    const ledger = createDecisionLedger();
    const row = ledger.arrive('typeText', window, { action: true });
    ledger.settle(row, receipt, error, true);
    const answer = decisionResult(row);
    assert.deepEqual([answer.status, answer.unresolved, answer.code], ['partial', 1, error?.code ?? null]);
  }
  const answer = decisionResult({ op: 'fillBatch', rows: [44, 48, 70], outcomes: ['sent', 'refused'] });
  assert.deepEqual([answer.status, answer.unresolved, answer.untouchedFrom], ['partial', 2, 3]);
});
test('a batch error after sending marks that step before the untouched suffix', () => {
  const ledger = createDecisionLedger();
  const row = ledger.arrive('click', window, { verb: 'fillBatch', verbId: 1, args: [[[2], [3], [4]]], action: true });
  ledger.settle(row, { delivery: 'sent-unverified' }, null, true);
  ledger.settle(row, null, { delivery: 'sent-unverified', code: 'AX_UNAVAILABLE' }, true);
  const answer = decisionResult(row);
  assert.deepEqual([answer.status, answer.unresolved, answer.untouchedFrom, answer.code], ['partial', 2, 3, 'AX_UNAVAILABLE']);
  assert.deepEqual(answer.steps, [[1, 2, 'sent'], [2, 3, 'sent'], [3, 4, 'untouched']]);
});
