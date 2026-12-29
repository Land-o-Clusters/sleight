import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { withoutReadReuse } from './helpers/fresh-admission.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';

// GTF1-1 (gbt1): the shift rule's comparison of a delivered and a current read (compareMacElement), on recorded
// trees: grf1's survey-p10 trees (tests/fixtures/grf1-recorded-trees.json), with their source. D157 deleted the
// read-freshness checks on the action path, so a batch no longer stops or remaps when rows shift: the replays that pinned those stops, the D13
// literal-number rules and the GBT1_MUTANT variants are gone. One replay remains, for a cell that fails to parse.

const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { compareMacElement } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
const { darwinEnvironment } = await import('../plugins/sleight/lib/platform/paths.mjs');

const GRF1 = JSON.parse(readFileSync(new URL('./fixtures/grf1-recorded-trees.json', import.meta.url), 'utf8'));
const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
const SETTLE = { busyElements: 0, capMs: 5000, currentBusyElements: 0, digestComplete: true, elapsedMs: 120, observer: true,
  quietBasis: 'digest', reason: 'quiet', settled: true };

// A recorded tree as rows (depth and the text after the number), numbered again on every read. A trailing focus
// line is kept apart. find() names a row by its text, so effects follow the element, never a number.
function recorded(source) {
  const all = source.split('\n'), header = all[0];
  const focusLine = /^The focused UI element is /.test(all.at(-1)) ? all.at(-1) : undefined;
  const rows = (focusLine ? all.slice(1, -1) : all.slice(1)).map(line => {
    const match = /^(\t*)\d+ (.*)$/.exec(line); assert.ok(match, line);
    return { depth: match[1].length, body: match[2] };
  });
  let focus = focusLine && /^The focused UI element is \d+ (.*)$/.exec(focusLine)[1];
  const render = () => [header, ...rows.map((row, i) => '\t'.repeat(row.depth) + i + ' ' + row.body),
    ...focus !== undefined ? ['The focused UI element is ' + rows.findIndex(row => row.body === focus) + ' ' + focus] : []].join('\n');
  const find = pattern => {
    const hits = rows.map((row, i) => [row, i]).filter(([row]) => typeof pattern === 'string' ? row.body === pattern : pattern.test(row.body));
    assert.equal(hits.length, 1, String(pattern)); return hits[0][1];
  };
  return { rows, find, text: render, body: n => rows[n].body,
    set(n, body) { if (rows[n].body === focus) focus = body; rows[n].body = body; },
    insert(at, depth, ...bodies) { rows.splice(at, 0, ...bodies.map(body => ({ depth: depth + /^\t*/.exec(body)[0].length, body: body.replace(/^\t*/, '') }))); },
    remove(at, count = 1) { rows.splice(at, count); },
    header: value => { all[0] = value; } };
}

const RUNTIME = {
  lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
  approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
  ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
  permissions: { app() {}, page() {}, sitesLimited: () => false },
  replOptions: { environment: () => darwinEnvironment() },
};

// act(method, params, tree) applies the effect and returns the driver's reply. `read: true` attaches the read after
// the effect. Each input also records the body of the row it went to (`hit`), to count wrong-target writes.
async function fixture(t, { app, title, bundleId, source, act }) {
  const window = { windowId: '39424', processStart: '100.25', pid: 120, bundleId, app, title, identityVerified: true,
    onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 900 } };
  let readId = 0;
  const tree = recorded(source), calls = [], actErrors = [];
  // A fixture edit that throws would end the call as a refusal: every test checks there were none.
  t.after(() => assert.deepEqual(actErrors, []));
  const read = () => ({ text: tree.text(), readId: ++readId, truncated: false });
  const driver = { async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    async request(method, params) {
      calls.push({ method, params: structuredClone(params) });
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: bundleId, name: app, pid: window.pid, processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      // gcell1: the person fields and window census the native driver always reports (DriverPerson.swift, appModals).
      if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false, touchEpoch: 7, strictMode: false };
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState') return { window, ...read(),
        ...Number.isFinite(params.settleCapMs) ? { settleMs: 120, nativeSettle: { ...SETTLE, capMs: params.settleCapMs } } : {} };
      assert.ok(['click', 'setValue', 'typeText', 'pressKey'].includes(method), method);
      calls.at(-1).hit = typeof params.args[0] === 'number' ? tree.body(params.args[0]) : undefined;
      let reply;
      try { reply = act(method, params, tree); } catch (error) { actErrors.push(String(error.stack)); throw error; }
      return { window, ...reply.read ? read() : {}, ...reply, read: undefined };
    } };
  const inputRegistrar = await prepareMacInputRegistrar(driver, 'a'.repeat(64));
  const runtime = withoutReadReuse(() => createOwnRuntime({ driver, inputRegistrar, ...RUNTIME }));
  const inputCalls = () => calls.filter(row => ['click', 'setValue', 'typeText', 'pressKey'].includes(row.method));
  return { ...await connect(t, runtime, app), calls, tree,
    inputs: () => inputCalls().map(row => [row.method, ...row.params.args]),
    hits: () => inputCalls().map(row => row.hit) };
}
async function connect(t, runtime, app) {
  let id = 0, buffer = '';
  const pending = new Map();
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message.result); pending.delete(message.id);
    }
  });
  const js = code => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  });
  const acquired = await js(`let app = await cua.getApp(${JSON.stringify(app)});`);
  assert.equal(acquired.isError, false, text(acquired));
  // The model is shown the full tree once, as the recorded runs were.
  const shown = await js('await app.getAXState();');
  assert.equal(shown.isError, false, text(shown));
  return { js, runtime };
}

// survey-p10 (grf1's trees, gint27-run1 as3-firefox-survey-p10-G-r1). The score click inserts the why block, so the
// "No" radio (182) is 186 and the comment field (187) is 191 after it.
const SURVEY = { app: 'Firefox', title: 'Customer survey · Tidewell', bundleId: 'org.mozilla.firefox', source: GRF1.surveyShown.text };
const scoreRead = recorded(GRF1.surveyAfterScore.text);
// Keep the recorded refusals on the original trees. Controls for D13 and
// the prefix rules name the otherwise repeated ancestors in both reads.
function nameContainers(source, labels) {
  const tree = recorded(source);
  for (const [number, label] of labels) {
    const body = tree.body(number);
    tree.set(number, body.includes(' Secondary Actions:') ?
      body.replace(' Secondary Actions:', ` ID: ${label}, Secondary Actions:`) : `${body} ID: ${label}`);
  }
  return tree.text();
}
const surveyLabels = [[26, 'browser-content'], [35, 'survey-page'], [40, 'survey-form'],
  [181, 'support-no-wrapper'], [184, 'survey-comment-wrapper']];
const NAMED_SURVEY = { ...SURVEY, source: nameContainers(SURVEY.source, surveyLabels) };
// The full recording also holds the state of the earlier radio and rating clicks. Short cells use only
// the four inserted rows so that state those cells never changed cannot mask their refusal checks.
const insertScoreBlock = tree => tree.rows.splice(173, 0, ...scoreRead.rows.slice(173, 177).map(row => ({ ...row })));
const surveyAct = ({ replyTree = false, requiresRead = true, fullScoreRead = false, scoreTree = scoreRead, also } = {}) => (method, params, tree) => {
  const [n, value] = params.args, body = tree.body(n);
  if (method === 'setValue') { tree.set(n, `${body}, Value: ${value}`); return { delivery: 'sent-verified' }; }
  if (/^button 9$/.test(body) && !tree.rows.some(row => /What do you like most/.test(row.body))) {
    if (fullScoreRead) tree.rows.splice(0, tree.rows.length, ...scoreTree.rows.map(row => ({ ...row })));
    else insertScoreBlock(tree);
    also?.(tree);
  } else if (/^radio button /.test(body)) tree.set(n, body.replace(/^radio button /, 'radio button (checked) ').replace(/Value: 0$/, 'Value: 1'));
  return { delivery: 'sent-verified', requiresRead, read: replyTree };
};
// The recorded post-score tree holds the two field values, so a short batch writes them first; without the writes
// every earlier row must match, and the filled fields alone would stop the rule before the case under test.
const P10_FIELDS = 'await app.setValue(44, "p10");\nawait app.setValue(48, "eli.vasquez-park@example.org");\n';
const P10_SCORE = P10_FIELDS + 'const score = await app.click(167);\n';

// F-A from the gbt1b Sonnet probe. The tree comes from grf1's survey-p10 recording. The probe simulates
// a wizard page by changing the recorded question and relabeling Send feedback as Next.
const WIZARD = { ...SURVEY, source: SURVEY.source.replace('button Send feedback', 'button Next') };

test('F-A: selection may change on a written field, but its label and prior context must hold', () => {
  // Start from the wizard recording used above. Insert one row and change only the written field's state.
  const shown = nameContainers(WIZARD.source, surveyLabels);
  const tree = recorded(shown);
  const field = tree.body(44);
  tree.set(44, `${field}, Value: p10, Selected text: \`p10\``);
  const heading = tree.find(/^heading How are we doing/);
  tree.insert(heading, tree.rows[heading].depth, 'text Step 1 of 3');
  const match = () => compareMacElement(shown, tree.text(), 190, { replyLiteral: true, writes: new Map([[44, 'p10']]) });
  assert.deepEqual(match(), { to: 191 });
  const renamed = heading + 1, title = tree.body(renamed);
  tree.set(renamed, 'heading How did it go?, Value: 1');
  assert.deepEqual(match(), { refuse: 'shift-above' });
  tree.set(renamed, title);
  const shiftedField = tree.find(/^text field .*Reference code/);
  tree.set(shiftedField, tree.body(shiftedField).replace('Reference code', 'Order number'));
  assert.deepEqual(match(), { refuse: 'shift-write' });
});

test('F-A: earlier rows must survive even when the rest of the recorded prefix still matches', () => {
  const tree = recorded(NAMED_SURVEY.source);
  tree.set(44, `${tree.body(44)}, Value: p10`);
  // Use only the inserted block from the post-score recording, so unrelated rating and radio state stays fixed.
  insertScoreBlock(tree);
  const match = () => compareMacElement(NAMED_SURVEY.source, tree.text(), 182, { replyLiteral: true, writes: new Map([[44, 'p10']]) });
  assert.deepEqual(match(), { to: 186 });
  tree.remove(tree.find('text Extremely likely') - 1, 2);
  assert.deepEqual(match(), { refuse: 'shift-above' });
  const send = tree.find(/^button Send feedback/);
  tree.insert(send, tree.rows[send].depth, 'container', '\ttext Extra');
  assert.deepEqual(match(), { refuse: 'shift-above' });
});

// F-1 from the gbt1c Sonnet review. The numbered rows reproduce its Add hour cell.
const HOUR_COUNTER = [
  'Window: Hours', '0 standard window Hours', '\t1 web area Hours', '\t\t2 container',
  '\t\t\t3 text 20', '\t\t\t4 button Add hour', '\t\t\t5 button Remove hour',
  '\t\t6 text Total', '\t\t7 button Continue',
].join('\n');
for (const [name, number, acted, clicks, expected] of [
  ['one add explains 21', 21, [4], [4], { to: 8 }],
  ['one add cannot explain 2000', 2000, [4], [4], { refuse: 'shift-above' }],
  ['two adds explain 22', 22, [4], [4, 4], { to: 8 }],
  ['two adds cannot explain 23', 23, [4], [4, 4], { refuse: 'shift-above' }],
  ['one remove explains 19', 19, [5], [5], { to: 8 }],
  ['one add cannot explain 19', 19, [4], [4], { refuse: 'shift-above' }],
  ['no acted control cannot explain 21', 21, [], [], { refuse: 'shift-above' }],
  ['a click in another group cannot explain 21', 21, [7], [7], { refuse: 'shift-above' }],
  ['a non-click action cannot explain 21', 21, [4], [], { refuse: 'shift-above' }],
]) {
  test(`F-1 counter: ${name}`, () => {
    const tree = recorded(HOUR_COUNTER);
    tree.set(3, `text ${number}`);
    tree.insert(6, 2, 'text Extra');
    assert.deepEqual(compareMacElement(HOUR_COUNTER, tree.text(), 7, { replyLiteral: true, acted, clicks }), expected);
  });
}

test('F-1 counter: a regular button cannot explain a counter change', () => {
  const shown = HOUR_COUNTER.replace('Add hour', 'Show help'), tree = recorded(shown);
  tree.set(3, 'text 21');
  tree.insert(6, 2, 'text Extra');
  assert.deepEqual(compareMacElement(shown, tree.text(), 7, { replyLiteral: true, acted: [4], clicks: [4] }),
    { refuse: 'shift-above' });
});

// The native stepper row uses the format in tests/fixtures/rt11d-word-table-size.json.
for (const [number, expected] of [[19, { to: 8 }], [21, { to: 8 }], [22, { refuse: 'shift-above' }]]) {
  test(`F-1 counter: one stepper click and a fresh count of ${number}`, () => {
    const shown = HOUR_COUNTER.replace('button Add hour', 'stepper Value: 0, Secondary Actions: Increment, Decrement');
    const tree = recorded(shown);
    tree.set(3, `text ${number}`);
    tree.insert(6, 2, 'text Extra');
    assert.deepEqual(compareMacElement(shown, tree.text(), 7, { replyLiteral: true, acted: [4], clicks: [4] }), expected);
  });
}

// Keep the star and status rows from the survey-p10 recording. Only the status text and score insertion vary.
for (const [name, rating, clicks, expected] of [
  ['the clicked star', 'You rated 2 out of 5.', [149], { to: 186 }],
  ['a different star', 'You rated 4 out of 5.', [149], { refuse: 'shift-above' }],
  ['a previous star click', 'You rated 2 out of 5.', [149, 151], { refuse: 'shift-above' }],
  ['the last star click', 'You rated 2 out of 5.', [149, 151, 149], { to: 186 }],
  ['a changed scale', 'You rated 2 out of 50.', [149], { refuse: 'shift-above' }],
]) {
  test(`F-1 rating: ${name}`, () => {
    const tree = recorded(NAMED_SURVEY.source);
    tree.set(154, `text ${rating}`);
    insertScoreBlock(tree);
    assert.deepEqual(compareMacElement(NAMED_SURVEY.source, tree.text(), 182, { replyLiteral: true, acted: clicks, clicks }), expected);
  });
}

for (const [name, control, before, after] of [
  ['counter', 'button Add hour', 'text 20', 'text 21'],
  ['rating', 'image Description: 1 star', 'text No rating yet.', 'text You rated 1 out of 1.'],
]) {
  test(`F-1 ${name}: a status without a parent cannot borrow a top-level click`, () => {
    const shown = ['Window: Hours', '0 standard window Hours', `1 ${control}`, `2 ${before}`,
      '3 container Main', '\t4 button Continue'].join('\n');
    const tree = recorded(shown);
    tree.set(2, after);
    tree.insert(3, 0, 'text Extra');
    assert.deepEqual(compareMacElement(shown, tree.text(), 4, { replyLiteral: true, acted: [1], clicks: [1] }),
      { refuse: 'shift-above' });
  });
}

test('D13: parse failure produces no input', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { ...SURVEY, act: surveyAct({ replyTree: true }) });
  const result = await f.js(P10_SCORE + 'await app.click(182); if (');
  assert.deepEqual(f.inputs(), [], text(result));
  assert.equal(result.isError, true);
  assert.match(text(result), /Unexpected end of input/);
});
