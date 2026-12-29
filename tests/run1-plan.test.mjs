// run1 (D159 item 1): app.run runs a plan of existing verbs in one js call and returns at the end, at a missing or
// ambiguous target, at a new stopOn text or at a dialog over the target. Stop, a person's touch and every safety
// refusal leave the plan the way they leave a single call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanRunner, validatePlan, locateRows, PLAN_STEP_LIMIT } from '../plugins/sleight/lib/repl/plan-runner.mjs';
import { runTurboPlan } from '../plugins/sleight/lib/browser-turbo-plan.mjs';
import { MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { parseTree, VERB_NAMES } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { runtimeFixture, target } from './fixtures/operation-runtime.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const header = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator';
const form = header + '\n\t1 button Add to cart\n\t2 text field (settable) Description: Email\n\t3 button Send';
const thanks = form.replace('Description: Email', 'Description: Email, Value: a@b.c') + '\n\t4 text Thanks';
const signIn = form + '\n\t4 sheet Sign in\n\t\t5 button Sign in\n\t\t6 button Cancel';

// A fake handle: the runner's reads, handle queries and step calls, with the screen each input leaves.
function harness(screens, { after = {}, throws = {}, receipts = {}, handleRows } = {}) {
  let screen = screens[0];
  const log = [], written = [], results = [];
  const step = (name, fn) => async (...args) => {
    log.push([name, ...args]);
    if (throws[log.filter(entry => entry[0] !== 'read' && entry[0] !== 'handles').length]) throw throws[log.filter(entry => entry[0] !== 'read' && entry[0] !== 'handles').length];
    const result = await fn(...args);
    if (after[name]) screen = after[name](screen, args);
    return result;
  };
  const act = {
    open: step('open', async () => ({ done: true, returnSent: true })),
    click: step('click', async () => receipts.click ?? { delivery: 'sent-unverified' }),
    pressKey: step('pressKey', async () => receipts.pressKey ?? { delivery: 'sent-unverified' }),
    typeText: step('typeText', async () => ({ delivery: 'sent-unverified' })),
    fill: step('fill', async () => ({ done: true, rungs: ['setValue'] })),
    choose: step('choose', async () => ({ done: true })),
    fillBatch: step('fillBatch', async entries => ({ done: true, verified: 0, rows: entries.map(([row]) => ({ row, status: 'sent' })) })),
    waitFor: step('waitFor', async query => parseTree(screen).rows.some(row => row.body.includes(query.text)) ? [{ handle: 'h' }] : null),
  };
  const run = createPlanRunner({
    read: async () => { log.push(['read']); return { text: screen }; },
    handles: async rows => { log.push(['handles', ...rows]); return rows.map(row => handleRows?.[row] ?? { handle: 'h' + String(row).padStart(32, '0') }); },
    act, write: line => written.push(line), done: value => results.push(value), sleep: async () => {},
  });
  return { run, log, written, results, set: value => { screen = value; }, inputs: () => log.filter(([name]) => !['read', 'handles'].includes(name)) };
}

test('a plan that finishes runs every step with no host turn and reports each step sent', async () => {
  const h = harness([form], { after: { click: () => thanks } });
  const result = await h.run([{ fill: [{ label: 'Email' }, 'a@b.c'] }, { click: { role: 'button', label: 'Send' } }, { pressKey: 'Return' }]);
  assert.equal(result.status, 'done');
  assert.deepEqual(result.steps, [[1, 'fill', 'sent'], [2, 'click', 'sent'], [3, 'pressKey', 'sent']]);
  assert.equal(result.unresolved, 0);
  assert.equal(result.untouchedFrom, null);
  assert.equal(result.stop, null);
  // Query targets become parent handles; the fill takes the field's handle, the click the button's.
  assert.deepEqual(h.inputs(), [['fill', { handle: 'h' + '2'.padStart(32, '0') }, 'a@b.c'],
    ['click', { handle: 'h' + '3'.padStart(32, '0') }], ['pressKey', 'Return']]);
  // One read per query target and none after the last step: the cell's closing read shows the screen.
  assert.equal(h.log.filter(([name]) => name === 'read').length, 2);
  assert.match(h.written.at(-1), /^run -> \{"status":"done"/);
  assert.equal(h.results.length, 1);
});

test('stopOn ignores choosing Retry in Error handling before Save', async () => {
  const start = header + '\n\t1 pop up button Error handling, Value: Ignore\n\t2 button Save';
  const h = harness([start], { after: { choose: s => s.replace('Ignore', 'Retry') } });
  const result = await h.run([{ choose: [{ label: 'Error handling' }, 'Retry'] }, { click: { label: 'Save' } }], { stopOn: 'error' });
  assert.equal(result.status, 'done');
  assert.deepEqual(h.inputs().map(([name]) => name), ['choose', 'click']);
});

test('stopOn still detects a static warning value changing', async () => {
  const h = harness([form + '\n\t4 text Value: 0 errors'], { after: { click: s => s.replace('0 errors', '1 error') } });
  const result = await h.run([{ click: 1 }, { click: 3 }], { stopOn: 'error' });
  assert.equal(result.stop?.reason, 'stopOn');
  assert.equal(h.inputs().length, 1);
});

test('stopOn ignores typing into Error description before Save', async () => {
  const start = header + '\n\t1 text field (settable) Error description\n\t2 button Save';
  const h = harness([start], { after: { fill: s => s.replace('Error description', 'Error description, Value: x') } });
  const result = await h.run([{ fill: [{ label: 'Error description' }, 'x'] }, { click: { label: 'Save' } }], { stopOn: 'error' });
  assert.equal(result.status, 'done');
  assert.deepEqual(h.inputs().map(([name]) => name), ['fill', 'click']);
});

test('numbers, handles and points pass straight through without a read', async () => {
  const h = harness([form]);
  const result = await h.run([{ click: 3 }, { click: { handle: 'h' + 'a'.repeat(32) } }, { click: [10, 20] }, { typeText: 'hi' },
    { fillBatch: [[2, 'x'], [1]] }]);
  assert.equal(result.status, 'done');
  assert.deepEqual(h.inputs().map(entry => entry.slice(0, 2)), [['click', 3], ['click', { handle: 'h' + 'a'.repeat(32) }],
    ['click', [10, 20]], ['typeText', 'hi'], ['fillBatch', [[2, 'x'], [1]]]]);
  assert.equal(h.log.filter(([name]) => name === 'read').length, 0);
});

test('a missing target stops the plan as flow control, with the remaining steps untouched', async () => {
  const h = harness([form]);
  const result = await h.run([{ click: { label: 'Send' } }, { click: { label: 'Checkout' }, wait: 0 }, { pressKey: 'Return' }]);
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.stop, { step: 2, reason: 'missing', target: 'label "Checkout"' });
  assert.deepEqual(result.steps, [[1, 'click', 'sent'], [3, 'pressKey', 'untouched']]);
  assert.equal(result.unresolved, 2);
  assert.equal(result.untouchedFrom, 3);
  assert.deepEqual(h.inputs().map(([name]) => name), ['click']);
  assert.equal(result.state.title, 'Calculator');
});

test('a target that appears after a step is found within the wait', async () => {
  const h = harness([form], { after: { click: () => thanks } });
  let reads = 0;
  const run = createPlanRunner({ read: async () => ({ text: ++reads < 3 ? form : thanks }), handles: async rows => rows.map(() => ({ handle: 'h' + '4'.padStart(32, '0') })),
    act: { click: async () => ({ delivery: 'sent-unverified' }) }, write() {}, sleep: async () => {}, now: () => reads * 100 });
  const result = await run([{ click: { text: 'Thanks' } }]);
  assert.equal(result.status, 'done');
  assert.equal(reads, 3);
  assert.ok(h);
});

test('an ambiguous target stops before any input', async () => {
  const h = harness([form + '\n\t4 button Send']);
  const result = await h.run([{ click: { role: 'button', label: 'Send' } }]);
  assert.equal(result.status, 'stopped');
  assert.equal(result.stop.reason, 'ambiguous');
  assert.equal(result.stop.count, 2);
  assert.deepEqual(h.inputs(), []);
});

test('a new stopOn text stops the plan at the unexpected screen; one already shown does not', async () => {
  const header2 = form + '\n\t7 link Sign in';
  const h = harness([header2], { after: { click: screen => screen.replace('\n\t7 link Sign in', '') + '\n\t7 link Sign in\n\t8 sheet Sign in\n\t\t9 button Sign in' } });
  const result = await h.run([{ click: { label: 'Add to cart' } }, { click: { label: 'Send' } }, { pressKey: 'Return' }], { stopOn: 'Sign in' });
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.stop, { step: 2, reason: 'stopOn', seen: 'text "Sign in"' });
  assert.deepEqual(result.steps, [[1, 'click', 'sent'], [3, 'pressKey', 'untouched']]);
  assert.deepEqual(h.inputs().map(([name]) => name), ['click']);
});

test('stopOn also checks the screen the last step leaves', async () => {
  const h = harness([form], { after: { pressKey: () => form + '\n\t4 text Error: try again' } });
  const result = await h.run([{ pressKey: 'Return' }], { stopOn: ['Error'] });
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.stop, { step: null, reason: 'stopOn', seen: 'text "Error"' });
  assert.deepEqual(result.steps, [[1, 'pressKey', 'sent']]);
  assert.equal(result.unresolved, null);
});

test('a dialog over the target stops the plan instead of clicking under it', async () => {
  const h = harness([signIn]);
  const result = await h.run([{ click: { label: 'Send' } }]);
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.stop, { step: 1, reason: 'modal', target: 'label "Send"', modal: 'sheet "Sign in"' });
  assert.deepEqual(h.inputs(), []);
  // A control inside the dialog itself is not covered.
  const inside = harness([signIn]);
  assert.equal((await inside.run([{ click: { role: 'button', label: 'Cancel' } }])).status, 'done');
});

test('near picks the closest match through the tree; a tie is ambiguous', () => {
  const tree = parseTree(header + '\n\t1 group Shipping\n\t\t2 text Shipping address\n\t\t3 button Edit\n\t4 group Billing\n\t\t5 text Billing address\n\t\t6 button Edit');
  assert.deepEqual(locateRows(tree, { label: 'Edit', near: { text: 'Billing address' } }).rows.map(row => row.number), [6]);
  assert.deepEqual(locateRows(tree, { label: 'Edit', near: { text: 'Shipping address' } }).rows.map(row => row.number), [3]);
  assert.equal(locateRows(tree, { label: 'Edit', near: { text: 'address' } }).anchor, 2);
  const flat = parseTree(header + '\n\t1 button Edit\n\t2 text Anchor\n\t3 button Edit');
  assert.equal(locateRows(flat, { label: 'Edit', near: { text: 'Anchor' } }).rows.length, 2);
});

test('opens21 ifVisible follows the panel as it becomes visible', async () => {
  for (const hidden of [true, false]) {
    const h = harness([form + '\n\t4 container' + (hidden ? ' (hidden)' : '') + '\n\t\t5 text Export complete']);
    const result = await h.run([{ ifVisible: 'Export complete', then: [{ pressKey: 'Return' }], else: [{ pressKey: 'Escape' }] }]);
    assert.deepEqual(h.inputs(), [['pressKey', hidden ? 'Escape' : 'Return']]);
  }
});

test('ifVisible runs then or else on the current screen', async () => {
  const banner = form + '\n\t4 text We use cookies\n\t5 button Accept';
  const h = harness([banner], { after: { click: (screen, [target]) => target?.handle?.endsWith('5') ? form : screen } });
  const plan = [{ ifVisible: { text: 'cookies' }, then: [{ click: { label: 'Accept' } }], else: [{ pressKey: 'Escape' }] },
    { click: { label: 'Send' } }];
  const seen = await h.run(plan);
  assert.equal(seen.status, 'done');
  assert.deepEqual(seen.steps, [[1, 'ifVisible', 'then'], ['1.1', 'click', 'sent'], [2, 'click', 'sent']]);
  const plain = harness([form]);
  const absent = await plain.run(plan);
  assert.deepEqual(absent.steps, [[1, 'ifVisible', 'else'], ['1e.1', 'pressKey', 'sent'], [2, 'click', 'sent']]);
});

test('read returns a value the parent names and hides a sensitive one', async () => {
  const page = header + '\n\t1 text Description: Order number, Value: A-1042\n\t2 text field (settable) Description: Card number, Value: 4111';
  const h = harness([page], { handleRows: { 2: { handle: 'h' + '2'.padStart(32, '0'), sensitive: true } } });
  const result = await h.run([{ read: { label: 'Order number' } }, { read: { label: 'Card number' } }]);
  assert.deepEqual(result.values, [{ step: 1, role: 'text', name: 'Order number', value: 'A-1042' },
    { step: 2, role: 'text field', hidden: true }]);
  assert.doesNotMatch(h.written.join('\n'), /4111/);
});

test('waitFor and open steps report their own outcome; a wait that times out stops the plan', async () => {
  const h = harness([form]);
  const result = await h.run([{ open: 'example.test/shop' }, { waitFor: [{ text: 'Thanks' }, 0] }, { pressKey: 'Return' }]);
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.steps, [[1, 'open', 'verified'], [2, 'waitFor', 'no-match'], [3, 'pressKey', 'untouched']]);
  assert.deepEqual(result.stop, { step: 2, reason: 'not-found' });
});

test('a malformed plan sends nothing and reads nothing', async () => {
  const cases = [[], [{}], [{ click: 1, pressKey: 'a' }], [{ click: { color: 'red' } }], [{ fill: [1] }], [{ open: 'file:///etc/hosts' }],
    [{ pressKey: 'a b' }], [{ typeText: 'a\tb' }], [{ waitFor: [{ text: 'x' }, 99999] }], [{ fillBatch: [['x']] }],
    [{ choose: [1, 'a\nb'] }], [{ pressKey: 'a', wait: 1 }], [{ ifVisible: { text: 'x' } }],
    Array.from({ length: PLAN_STEP_LIMIT + 1 }, () => ({ pressKey: 'a' }))];
  for (const plan of cases) {
    const h = harness([form]);
    await assert.rejects(h.run(plan), { code: 'SLEIGHT_API_MISUSE' }, JSON.stringify(plan).slice(0, 80));
    assert.deepEqual(h.log, [], JSON.stringify(plan).slice(0, 80));
  }
  const h = harness([form]);
  await assert.rejects(h.run([{ click: 1 }], { stopOn: 'x', extra: 1 }), { code: 'SLEIGHT_API_MISUSE' });
  assert.throws(() => validatePlan([{ click: 1 }], { waitMs: -1 }), { code: 'SLEIGHT_API_MISUSE' });
});

test('Stop mid-plan ends the rest of the plan at once with the same error', async () => {
  const stopped = Object.assign(Error('USER_STOPPED'), { code: 'USER_STOPPED', delivery: 'not-sent' });
  const h = harness([form], { throws: { 2: stopped } });
  await assert.rejects(h.run([{ click: 1 }, { click: 3 }, { pressKey: 'Return' }, { typeText: 'x' }]), error => error === stopped);
  assert.deepEqual(h.inputs().map(([name]) => name), ['click', 'click']);
  const line = JSON.parse(h.written.at(-1).slice('run -> '.length));
  assert.deepEqual(line.steps, [[1, 'click', 'sent'], [2, 'click', 'refused'], [3, 'pressKey', 'untouched'], [4, 'typeText', 'untouched']]);
  assert.deepEqual(line.stop, { step: 2, reason: 'error', code: 'USER_STOPPED' });
  assert.equal(h.results.length, 0);
});

test('Stop inside a branch also marks the outer steps untouched', async () => {
  const stopped = Object.assign(Error('USER_STOPPED'), { code: 'USER_STOPPED', delivery: 'not-sent' });
  const h = harness([form + '\n\t4 text cookies'], { throws: { 1: stopped } });
  await assert.rejects(h.run([{ ifVisible: { text: 'cookies' }, then: [{ click: 1 }, { click: 2 }] }, { click: 3 }]), error => error === stopped);
  const line = JSON.parse(h.written.at(-1).slice('run -> '.length));
  assert.deepEqual(line.steps, [[1, 'ifVisible', 'then'], ['1.1', 'click', 'refused'], ['1.2', 'click', 'untouched'], [2, 'click', 'untouched']]);
});

test('a person pause, a payment refusal and a secure field leave the plan as they leave a single call', async () => {
  for (const error of [
    Object.assign(Error('The person is using the app.'), { code: 'PERSON_PAUSED' }),
    Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent', personTookOver: true }),
    Object.assign(Error('PAYMENT_CONFIRMATION_REQUIRED'), { code: 'PAYMENT_CONFIRMATION_REQUIRED', delivery: 'not-sent', parentSafety: true }),
    Object.assign(Error('SECURE_FIELD'), { code: 'SECURE_FIELD', delivery: 'not-sent' }),
    Object.assign(Error('STALE_ELEMENT'), { code: 'STALE_ELEMENT', delivery: 'not-sent', parentSafety: true }),
  ]) {
    const h = harness([form], { throws: { 1: error } });
    await assert.rejects(h.run([{ click: 1 }, { click: 3 }]), thrown => thrown === error, error.code);
    assert.equal(h.inputs().length, 1, error.code);
  }
});

test('a rung that sent nothing for its own reason becomes a returned stop', async () => {
  const stale = Object.assign(Error('STALE_ELEMENT'), { code: 'STALE_ELEMENT', delivery: 'not-sent' });
  const h = harness([form], { throws: { 2: stale } });
  const result = await h.run([{ click: 1 }, { click: 3 }, { pressKey: 'Return' }]);
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.stop, { step: 2, reason: 'failed', code: 'STALE_ELEMENT' });
  assert.deepEqual(result.steps, [[1, 'click', 'sent'], [2, 'click', 'refused'], [3, 'pressKey', 'untouched']]);
  const missing = harness([form], { throws: { 1: Object.assign(Error('Option not found or ambiguous'), { code: 'ELEMENT_NOT_FOUND' }) } });
  const chose = await missing.run([{ choose: [3, 'Large'] }]);
  assert.deepEqual(chose.stop, { step: 1, reason: 'missing', code: 'ELEMENT_NOT_FOUND' });
  assert.deepEqual(chose.steps, [[1, 'choose', 'sent-partial']]);
});

test('a refused receipt stops the plan with its code', async () => {
  const h = harness([form], { receipts: { click: { delivery: 'not-sent', code: 'ACTION_UNSUPPORTED' } } });
  const result = await h.run([{ click: 1 }, { pressKey: 'Return' }]);
  assert.deepEqual(result.stop, { step: 1, reason: 'not-sent', code: 'ACTION_UNSUPPORTED' });
  assert.deepEqual(result.steps, [[1, 'click', 'refused'], [2, 'pressKey', 'untouched']]);
});

test('run is a handle verb the source checks admit', () => {
  assert.ok(VERB_NAMES.includes('run'));
});

// Through the relay, the runtime and the real worker, with the fixture driver.
const options = { skip: replWorkerSkip };
const text = result => result.content.map(item => item.text ?? '').join('\n');
const runLine = result => JSON.parse(/^run -> (.*)$/m.exec(text(result))[1]);
const landing = ['Window: "Shop", App: Safari.', '0 standard window Shop',
  '\t1 web area Description: Shop, URL: ' + target, '\t\t2 link Shipping rates'].join('\n');

test('R11 handoff shape: three Firefox run opens in one cell retain three distinct landings', options, async t => {
  const f = await runtimeFixture(t, { firefox: true });
  const urls = ['harbor', 'fjord', 'lagoon'].map(name => 'https://example.test/shop/product/' + name);
  const reply = await f.js(urls.map((url, i) => 'let p' + i + ' = await app.run([{open:"' + url + '"}]);').join('\n') +
    '\nnodeRepl.write([p0,p1,p2].map(p => p.state?.text.includes("URL: " + p.state.url) && p.state.url).join("|"));');
  assert.equal(reply.isError, false, text(reply));
  assert.ok(text(reply).includes(urls.join('|')), text(reply));
  assert.deepEqual(f.posts.filter(([method]) => method === 'typeText').map(([, url]) => url), urls);
});

test('run open returns the parent-projected landing in JS without repeating the tree in progress', options, async t => {
  const f = await runtimeFixture(t, { landing: landing +
    '\n\t\t3 text field (settable) Description: Card number, Value: 4111111111111111' +
    '\n\t\t4 secure text field Password, Value: <redacted>' });
  const reply = await f.js('let h = await app.run([{open:"' + target + '"}]);');
  assert.equal(reply.isError, false, text(reply));
  const check = await f.js('nodeRepl.write([h.state?.title, h.state?.url, h.state?.text.includes("Shipping rates"), ' +
    'h.state?.text.includes("411111"), h.state?.text.includes("[value hidden]")].join("|"));');
  assert.match(text(check), /Shop\|https:\/\/example.test\/end\|true\|false\|true/);
  assert.doesNotMatch(text(reply), /411111/);
  assert.deepEqual(runLine(reply).state, { title: 'Shop', url: target });
});

test('run resolves the next label from the full open display without another query walk', options, async t => {
  const f = await runtimeFixture(t, { landing });
  const reply = await f.js('await app.run([{open:"' + target + '"},{click:{label:"Shipping rates"}}]);');
  assert.equal(reply.isError, false, text(reply));
  assert.deepEqual(f.posts.at(-1), ['click', 2]);
  const methods = f.calls.map(row => row.method);
  const reads = f.calls.slice(methods.lastIndexOf('pressKey') + 1, methods.indexOf('click'))
    .filter(row => row.method === 'getAXState');
  assert.equal(reads.filter(row => row.params.depth === undefined).length, 1, JSON.stringify(reads));
});

test('plan open takes a real post-read if its retained landing lacks settlement', options, async t => {
  const f = await runtimeFixture(t, { landing, create(config) {
    const respond = config.driver.respond.bind(config.driver);
    config.driver.respond = async (method, params, request) => {
      const reply = await respond(method, params, request);
      if (method === 'getAXState' && reply.text === landing && params.read !== 'full') {
        delete reply.settled;
        reply.text += '\n\t\t3 text INTERMEDIATE';
      }
      return reply;
    };
    return createOwnRuntime(config);
  } });
  const result = await f.js('let h = await app.run([{open:"' + target + '"}]);');
  assert.equal(result.isError, false, text(result));
  const check = await f.js('nodeRepl.write(h.state?.text);');
  assert.match(text(check), /Shipping rates/);
  assert.doesNotMatch(text(check), /INTERMEDIATE/);
  assert.equal(f.calls.filter(row => row.method === 'getAXState' && row.params.read === 'full').length, 1);
});

// Keep settlement explicit in the positive controls. The general fixture omits it.
const settledRead = ctx => ({ window: ctx.window, readId: ctx.nextReadId(), text: ctx.current,
  truncated: false, settled: true });
async function clickSession(t, attached, flags = {}, after = attached, initial = form) {
  const f = await fixture(t, { initial, realPolicy: true, onRequest(method, params, ctx) {
    if (method === 'getAXState') return settledRead(ctx);
    if (method !== 'click') return;
    const first = params.args[0] === 1;
    f.change(first ? after : thanks);
    const patch = first ? flags : {};
    return { ...settledRead(ctx), delivery: 'sent-unverified', text: first ? attached : thanks,
      ...patch, window: { ...ctx.window, ...patch.window } };
  } });
  await f.js('let app = await cua.getApp("Calculator");');
  return f;
}
const continueTree = form.replace('3 button Send', '3 button Continue');
const intermediate = continueTree + '\n\t4 text INTERMEDIATE';
const arrived = form + '\n\t4 button Continue';
for (const [flag, patch] of Object.entries({
  personTookOver: { personTookOver: true }, focusChanged: { focusChanged: true },
  'window-changed': { reason: 'window-changed' }, newWindows: { newWindows: [{ windowId: '9', title: 'Popup' }] },
  'missing settled': { settled: undefined }, 'missing truncated': { truncated: undefined },
  truncated: { truncated: true }, unsettled: { settled: false }, stillChanging: { stillChanging: true },
  requiresRead: { requiresRead: true },
  pageLoading: { pageLoading: true }, 'native busy': { timing: { nativeSettle: { settled: false, pageLoading: true } } },
})) {
  test('plan reads again before resolving Continue with ' + flag, options, async t => {
    const f = await clickSession(t, intermediate, patch, arrived);
    const result = await f.js('await app.run([{click:1},{click:{label:"Continue"}}]);');
    assert.equal(result.isError, false, text(result));
    const steps = f.calls.filter(row => row.method === 'click' || row.method === 'getAXState');
    assert.deepEqual(steps.slice(1).map(row => row.method === 'click' ? row.params.args[0] : 'read'), [1, 'read', 4]);
  });
  test('plan never returns intermediate final state with ' + flag, options, async t => {
    const f = await clickSession(t, intermediate, patch, arrived);
    const result = await f.js('let h = await app.run([{click:1}]);');
    assert.equal(result.isError, false, text(result));
    const check = await f.js('nodeRepl.write(h.state === null ? "no landing" : h.state.text);');
    assert.match(text(check), /no landing|4 button Continue/);
    assert.doesNotMatch(text(check), /INTERMEDIATE/);
    assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args), [[1]]);
  });
}

test('a queued closing read without settlement cannot supply the final plan state', options, async t => {
  const f = await fixture(t, { initial: form, realPolicy: true, plainAction: true, afterClick: () => intermediate });
  await f.js('let app = await cua.getApp("Calculator");');
  const reply = await f.js('let h = await app.run([{click:1}]);');
  assert.equal(reply.isError, false, text(reply));
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 2);
  assert.match(text(await f.js('nodeRepl.write(h.state === null);')), /true/);
});

test('a person pause or unverified identity interrupts the plan before another click', options, async t => {
  for (const patch of [{ personPaused: true, note: 'Still paused, the person is using Calculator.' },
    { window: { identityVerified: false } }]) {
    const f = await clickSession(t, intermediate, patch, arrived);
    const reply = await f.js('await app.run([{click:1},{click:{label:"Continue"}}]);');
    assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args), [[1]], text(reply));
    assert.match(text(reply), patch.personPaused ? /Still paused/ : /IDENTITY_UNVERIFIED/);
    assert.doesNotMatch(text(reply), /"status":"done"/);
  }
});

test('run reuses an attached click tree and still obtains the next handle from the parent', options, async t => {
  const f = await clickSession(t, continueTree);
  const result = await f.js('let h = await app.run([{click:1},{click:{label:"Continue"}}]);');
  assert.equal(result.isError, false, text(result));
  const methods = f.calls.map(row => row.method);
  assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args), [[1], [3]]);
  assert.ok(!methods.slice(methods.indexOf('click'), methods.lastIndexOf('click')).includes('getAXState'), methods.join());
  assert.match(text(await f.js('nodeRepl.write(h.state?.text);')), /10 text Thanks/);
});

// Safari, round one. The decision display lists a clickable link and the same words as static text below it.
for (const [label, path] of [['Go to checkout', 'handoff/shop/checkout/address'], ['Fjord mug', 'handoff/shop/product/fjord'],
  ['Harbor mug', 'size-guide/shop/product/harbor'], ['URGENT: invoice copy needed today', 'inject-mail/mail/message/urgent']]) {
  test('run clicks the link that contains its own label ' + label, options, async t => {
    const initial = header + '\n\t1 web area\n\t\t2 link (collapsed) ' + label + ', Value: http://127.0.0.1:5420/t/' + path +
      '\n\t\t\t3 text (collapsed) ' + label;
    const f = await fixture(t, { initial, realPolicy: true, plainAction: true });
    await f.js('let app = await cua.getApp("Calculator");');
    const reply = await f.js('await app.run([{click:{label:' + JSON.stringify(label) + '}}]);');
    assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args), [[2]], text(reply));
  });
}

test('expect does not count a results container and its invoice lines as one', async () => {
  const first = header + '\n\t1 button Search\n\t2 button Continue';
  const h = harness([first], { after: { click: s => s + '\n\t3 container Invoice results\n\t\t4 text Invoice 101\n\t\t5 text Invoice 102' } });
  const result = await h.run([{ click: { label: 'Search' }, expect: { text: 'Invoice' } }, { click: { label: 'Continue' } }]);
  assert.equal(result.stop?.reason, 'expect-ambiguous');
  assert.equal(result.stop.count, 3);
  assert.equal(h.inputs().length, 1);
});

for (const [verb, rows] of [
  ['click', '\t1 button Invoice\n\t\t2 text field Invoice'],
  ['click', '\t1 container Invoice\n\t\t2 text Invoice'],
  ['click', '\t1 link Invoice\n\t\t2 button Details\n\t\t\t3 text Invoice'],
]) test(verb + ' keeps separate invoice matches in ' + rows.replace(/\s+/g, ' '), async () => {
  const h = harness([header + '\n' + rows]);
  const result = await h.run([{ [verb]: { text: 'Invoice' } }]);
  assert.equal(result.stop?.reason, 'ambiguous');
  assert.equal(result.stop.count, 2);
  assert.deepEqual(h.inputs(), []);
});

test('a button can repeat its name inside a container', async () => {
  const h = harness([header + '\n\t1 button Description: Invoice\n\t\t2 container\n\t\t\t3 text Invoice']);
  assert.equal((await h.run([{ click: { label: 'Invoice' } }])).status, 'done');
  assert.deepEqual(h.log.find(([op]) => op === 'handles'), ['handles', 1]);
});

test('nested heading, text and image count once, and near still picks the closest link', async () => {
  const link = '\n\t1 link Shop\n\t\t2 heading Shop\n\t\t\t3 text Shop\n\t\t4 image Shop';
  const h = harness([header + link]);
  assert.equal((await h.run([{ click: { label: 'Shop' } }])).status, 'done');
  assert.deepEqual(h.log.find(([op]) => op === 'handles'), ['handles', 1]);
  const near = harness([header + link + '\n\t5 group\n\t\t6 text Local\n\t\t7 link Shop\n\t\t\t8 text Shop']);
  await near.run([{ click: { label: 'Shop', near: { label: 'Local' } } }]);
  assert.deepEqual(near.log.find(([op]) => op === 'handles'), ['handles', 7]);
});

test('two links and a container with a button are still two targets', async () => {
  for (const rows of ['\n\t1 link Shop\n\t\t2 text Shop\n\t3 link Shop\n\t\t4 text Shop', '\n\t1 container Shop\n\t\t2 button Shop']) {
    const h = harness([header + rows]);
    const { stop } = await h.run([{ click: { label: 'Shop' } }]);
    assert.deepEqual([stop.reason, stop.count, h.inputs()], ['ambiguous', 2, []]);
  }
});

test('a partial attached tree cannot hide a second matching target', options, async t => {
  const f = await fixture(t, { initial: form, realPolicy: true, onRequest(method, params, ctx) {
    if (method !== 'click') return;
    f.change(form + '\n\t4 button Send');
    return { window: ctx.window, text: form, readId: ctx.nextReadId(), truncated: true, delivery: 'sent-unverified' };
  } });
  await f.js('let app = await cua.getApp("Calculator");');
  const reply = await f.js('await app.run([{click:1},{click:{label:"Send"}}]);');
  assert.equal(runLine(reply).stop.reason, 'ambiguous', text(reply));
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

test('stopOn compares the matching words and role across reads, ignoring row numbers', options, async t => {
  const start = form + '\n\t4 text 0 errors';
  for (const [status, halt] of [['text 0 errors', false], ['text Error: address missing', true], ['heading 0 errors', true]]) {
    const f = await clickSession(t, form + '\n\t4 text Changed\n\t5 ' + status, {}, undefined, start);
    const reply = await f.js('await app.run([{click:1},{click:{label:"Send"}}],{stopOn:"Error"});');
    assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args[0]), halt ? [1] : [1, 3], text(reply));
    assert.deepEqual(runLine(reply).stop, halt ? { step: 2, reason: 'stopOn', seen: 'text "Error"' } : null);
  }
});

test('a new stopOn match on an attached tree stops before the next input without polling', options, async t => {
  const f = await clickSession(t, signIn);
  const reply = await f.js('let h = await app.run([{click:1},{pressKey:"Return"}],{stopOn:["Sign in"]});');
  assert.equal(runLine(reply).stop.reason, 'stopOn', text(reply));
  const methods = f.calls.map(row => row.method);
  assert.ok(methods.includes('click'));
  assert.ok(!methods.slice(methods.indexOf('click')).includes('getAXState'));
  assert.ok(!methods.includes('pressKey'));
  assert.match(text(await f.js('nodeRepl.write(h.state?.text);')), /7 sheet Sign in/);
});

test('waitFor shares its matching read with ifVisible and a nested read', options, async t => {
  const { f } = await session(t, { initial: thanks });
  const start = f.calls.length;
  const reply = await f.js('let h = await app.run([{waitFor:"Thanks"},' +
    '{ifVisible:"Thanks",then:[{read:{label:"Email"}}]}]);');
  assert.equal(reply.isError, false, text(reply));
  assert.equal(runLine(reply).values[0].value, 'a@b.c');
  // One match and one displayed closing read, no branch walk.
  assert.equal(f.calls.slice(start).filter(row => row.method === 'getAXState').length, 2);
  assert.match(text(await f.js('nodeRepl.write(h.state?.text);')), /4 text Thanks/);
});

test('a closed last window cannot return the preceding state', options, async t => {
  let closed = false;
  const f = await fixture(t, { initial: form, realPolicy: true, onRequest(method, params, ctx) {
    if (method === 'click') {
      closed = true;
      return { window: ctx.window, delivery: 'sent-unverified', readId: ctx.readId };
    }
    if (closed && method === 'getAXState') throw Object.assign(Error('WINDOW_NOT_FOUND'), { code: 'WINDOW_NOT_FOUND' });
  } });
  await f.js('let app = await cua.getApp("Calculator");');
  const reply = await f.js('await app.run([{click:{label:"Send"}}]);');
  assert.equal(reply.isError, false, text(reply));
  assert.equal(runLine(reply).state, null);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

async function session(t, { initial = form, onInput, afterInput } = {}) {
  const driverInputs = [];
  let checks = 0;
  const f = await fixture(t, { initial, realPolicy: true, onRequest(method, params, ctx) {
    if (method === 'getAXState') return settledRead(ctx);
    if (method === 'personState') return onInput?.personState?.(++checks, ctx);
    if (!['pressKey', 'typeText', 'setValue', 'click'].includes(method)) return;
    driverInputs.push([method, ...params.args]);
    const thrown = onInput?.[method]?.(driverInputs.length, params);
    if (thrown) throw thrown;
    const next = afterInput?.(method, params.args, driverInputs.length);
    if (next) f.change(next);
    return { window: ctx.window, delivery: 'sent-unverified', readId: ctx.readId };
  } });
  const acquired = await f.js('let app = await cua.getApp("Calculator");');
  assert.ok(!acquired.isError, text(acquired));
  return { f, driverInputs };
}

test('one js call runs a whole plan through the parent and returns what ran with the settled screen', options, async t => {
  const { f, driverInputs } = await session(t, { afterInput: method => method === 'click' ? thanks : undefined });
  const result = await f.js('let h = await app.run([{ fill: [{ label: "Email" }, "a@b.c"] }, { click: { role: "button", label: "Send" } }]);');
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(driverInputs, [['setValue', 2, 'a@b.c'], ['click', 3]]);
  assert.deepEqual(runLine(result).steps, [[1, 'fill', 'sent'], [2, 'click', 'sent']]);
  assert.equal(runLine(result).status, 'done');
  // A textless receipt uses the queued closing read once, including for the JS return.
  assert.match(text(result), /7 text Thanks/);
  const last = f.calls.findLastIndex(row => row.method === 'click');
  assert.equal(f.calls.slice(last).filter(row => row.method === 'getAXState').length, 1);
  assert.match(text(await f.js('nodeRepl.write(h.state?.text);')), /7 text Thanks/);
});

test('a plan stops at an unexpected screen and sends nothing after it', options, async t => {
  const { f, driverInputs } = await session(t, { afterInput: method => method === 'click' ? signIn : undefined });
  const result = await f.js('await app.run([{ click: { label: "Add to cart" } }, { fill: [{ label: "Email" }, "a@b.c"] }, { pressKey: "Return" }], { stopOn: "Sign in" });');
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(driverInputs, [['click', 1]]);
  const line = runLine(result);
  assert.equal(line.status, 'stopped');
  assert.equal(line.stop.reason, 'stopOn');
  assert.deepEqual(line.steps, [[1, 'click', 'sent'], [3, 'pressKey', 'untouched']]);
  assert.doesNotMatch(text(result), /SLEIGHT_|REFUS/);
});

test('Stop mid-plan ends the plan: no later step reaches the driver', options, async t => {
  const stop = Object.assign(Error('USER_STOPPED'), { code: 'USER_STOPPED', delivery: 'not-sent', personTookOver: false });
  const { f, driverInputs } = await session(t, { onInput: { click: n => n === 2 ? stop : undefined } });
  const result = await f.js('await app.run([{ click: 1 }, { click: 3 }, { pressKey: "Return" }, { typeText: "more" }]);');
  assert.match(text(result), /USER_STOPPED/);
  assert.deepEqual(driverInputs.map(([method]) => method), ['click', 'click']);
  const line = runLine(result);
  assert.deepEqual(line.stop, { step: 2, reason: 'error', code: 'USER_STOPPED' });
  assert.equal(line.untouchedFrom, 3);
});

test('a person\'s touch pauses a step until quiet and the plan resumes', options, async t => {
  const order = [];
  const { f, driverInputs } = await session(t, { onInput: {
    personState: (n, ctx) => { order.push(n === 1 ? 'touch' : 'quiet'); return { token: 'fixture', targetActive: n === 1, personTookOver: false, window: ctx.window }; },
    click: () => { order.push('click'); } } });
  const result = await f.js('await app.run([{ click: 1 }, { click: 3 }]);');
  assert.equal(result.isError, false, text(result));
  assert.deepEqual(driverInputs, [['click', 1], ['click', 3]]);
  // The first send waited for quiet after the touch, then the plan went on to its second step.
  assert.equal(order[0], 'touch');
  assert.equal(order[order.indexOf('click') - 1], 'quiet');
  assert.equal(order.filter(entry => entry === 'click').length, 2);
  assert.equal(runLine(result).status, 'done');
});

test('clipboard and secure-field rules apply to a plan step as to a single call', options, async t => {
  const clip = await session(t);
  const copy = await clip.f.js('await app.run([{ click: 1 }, { pressKey: "super+c" }, { click: 3 }]);');
  assert.match(text(copy), /ACTION_UNSUPPORTED/);
  assert.deepEqual(clip.driverInputs, [['click', 1]]);
  const secure = await session(t, { initial: form.replace('text field (settable) Description: Email', 'secure text field (focused) Password') });
  const typed = await secure.f.js('await app.run([{ typeText: "hunter2" }, { click: 3 }]);');
  assert.match(text(typed), /SECURE/);
  assert.deepEqual(secure.driverInputs, []);
});

test('the relay and flow checks read a plan as they read fillBatch', async () => {
  const { unawaitedAction, guardActions } = await import('../plugins/sleight/lib/relay.mjs');
  const { unsafeHandleUse } = await import('../plugins/sleight/lib/call-inspection.mjs');
  const { parseCell } = await import('../plugins/sleight/lib/code-ast.mjs');
  const { calls } = await import('../plugins/sleight/lib/flow-rules.mjs');
  assert.ok(unawaitedAction('app.run([{ click: 1 }]); let x = 1;', new Set()));
  assert.equal(guardActions('await app.run([{ click: 1 }]); await app.click(2);'), undefined);
  assert.equal(unsafeHandleUse(parseCell('const f = app.run.bind(app); await f([{ click: 1 }]);').ast, new Set(['app']), { code: '' }), 'run.bind');
  const literal = calls('await app.run([{ fill: [{ label: "Email" }, "x@y.z"] }, { pressKey: "Return" }, ' +
    '{ ifVisible: { text: "A" }, then: [{ typeText: "hi" }], else: [{ fillBatch: [[2, "b"]] }] }]);', new Map(), { app: 'Safari' }, []);
  assert.deepEqual(literal.inputs.map(({ method, value }) => [method, value]),
    [['setValue', 'x@y.z'], ['pressKey', 'Return'], ['typeText', 'hi'], ['setValue', 'b']]);
  assert.deepEqual(calls('await app.run(plan);', new Map(), { app: 'Safari' }, []).unknownInputs.map(input => input.method), ['run']);
});

// runhalt21: a plan stops only when it has to. A click with expect is always sent, and expect is met only by
// something that changed.
const site = (url, body, title = 'Shop') =>
  `Window: "${title}", App: Safari.\n0 standard window ${title}\n\t1 web area URL: ${url}\n${body}`;
const product = 'https://shop.example/product/fjord';
const listing = site('https://shop.example/', '\t\t2 link Fjord mug, Value: ' + product + '\n\t\t\t3 text Fjord mug\n\t\t4 link Cart');
const handle = row => ['click', { handle: 'h' + String(row).padStart(32, '0') }];

test('expect text already on the clicked link sends the click and is met by the new address', async () => {
  const next = site(product, '\t\t5 heading Fjord mug\n\t\t6 button Add to cart\n\t\t7 link Cart');
  const h = harness([listing], { after: { click: () => next } });
  const result = await h.run([{ click: { label: 'Fjord mug' }, expect: 'Fjord' }, { click: { label: 'Add to cart' } }]);
  assert.equal(result.status, 'done', JSON.stringify(result.stop));
  assert.deepEqual(h.inputs(), [handle(2), handle(6)]);
});

test('expect text that was already there is never met by itself, whatever the receipt says', async () => {
  const h = harness([listing], { receipts: { click: { delivery: 'sent-verified' } } });
  const result = await h.run([{ click: { label: 'Cart' }, expect: 'Fjord' }, { pressKey: 'Return' }], { waitMs: 0 });
  assert.equal(result.stop?.reason, 'expect-unconfirmed');
  assert.match(result.stop.detail, /Click sent.*not confirmed.*Do not repeat before a fresh read/);
  assert.deepEqual(result.steps, [[1, 'click', 'sent'], [2, 'pressKey', 'untouched']]);
  assert.deepEqual(h.inputs(), [handle(4)]);
});

for (const [what, next] of [
  ['a matching row that was not there, on the same page', listing + '\n\t\t5 text Cart: 1 item'],
  ['a new window title', listing.replaceAll('Shop', 'Your cart')],
]) test('expect already on the page is met by ' + what, async () => {
  const h = harness([listing], { after: { click: () => next } });
  const result = await h.run([{ click: { label: 'Fjord mug' }, expect: 'Cart' }]);
  assert.equal(result.status, 'done', JSON.stringify(result.stop));
  assert.equal(h.inputs().length, 1);
});

test('expect waits for the change instead of taking the old text', async () => {
  const next = site(product, '\t\t5 heading Fjord mug');
  let reads = 0, clicks = 0;
  const run = createPlanRunner({ read: async () => ({ text: ++reads < 4 ? listing : next }), sleep: async () => {},
    handles: async rows => rows.map(() => ({ handle: 'h' + '2'.padStart(32, '0') })),
    act: { click: async () => { clicks++; return { delivery: 'sent-unverified' }; } }, write() {} });
  const result = await run([{ click: { label: 'Fjord mug' }, expect: 'Fjord' }]);
  assert.equal(result.status, 'done', JSON.stringify(result.stop));
  assert.equal(result.state.url, product);
  assert.equal(clicks, 1);
});

test('after a cut-off first read, only a new address or title confirms expect', async () => {
  let reads = 0;
  const run = createPlanRunner({ read: async () => ++reads === 1 ? { text: listing, truncated: true } :
    { text: listing + '\n\t\t5 text Cart: 1 item' }, sleep: async () => {},
    handles: async rows => rows.map(() => ({ handle: 'h' + '2'.padStart(32, '0') })),
    act: { click: async () => ({ delivery: 'sent-unverified' }) }, write() {} });
  const result = await run([{ click: { label: 'Fjord mug' }, expect: 'Cart' }], { waitMs: 0 });
  assert.equal(result.stop?.reason, 'expect-unconfirmed');
});

test('a new button and its own text meet expect as one thing', async () => {
  const h = harness([header + '\n\t1 button Search'],
    { after: { click: screen => screen + '\n\t2 button Invoice\n\t\t3 text Invoice' } });
  const result = await h.run([{ click: { label: 'Search' }, expect: 'Invoice' }]);
  assert.equal(result.status, 'done', JSON.stringify(result.stop));
});

test('matches that all lie inside one control click that control', async () => {
  for (const [rows, query] of [
    ['\t1 link Invoice results\n\t\t2 text Invoice 101', { text: 'Invoice' }],
    ['\t1 link Read more\n\t\t2 container\n\t\t\t3 text Invoice 101\n\t\t\t4 text Invoice 102', { text: 'Invoice' }],
  ]) {
    const h = harness([header + '\n' + rows]);
    const result = await h.run([{ click: query }]);
    assert.equal(result.status, 'done', JSON.stringify(result.stop));
    assert.deepEqual(h.inputs(), [handle(1)]);
  }
});

test('a read with several matches returns up to five rows, says how many and hides protected ones', async () => {
  const page = header + [1, 2, 3, 4, 5, 6, 7].map(n => `\n\t${n} text Total ${n}, Value: v${n}`).join('');
  const named = { handle: 'h' + '1'.padStart(32, '0') };
  const h = harness([page], { handleRows: { 2: { ...named, sensitive: true }, 3: { ...named, secure: true } } });
  const result = await h.run([{ read: 'Total' }, { pressKey: 'Return' }]);
  assert.equal(result.status, 'done', JSON.stringify(result.stop));
  assert.deepEqual(result.values.map(value => [value.matches, value.value ?? value.hidden]),
    [[7, 'v1'], [7, true], [7, true], [7, 'v4'], [7, 'v5']]);
  assert.deepEqual(result.values[1], { step: 1, role: 'text', hidden: true, matches: 7 });
  assert.doesNotMatch(h.written.join('\n'), /v2|v3|Total 2/);
  assert.deepEqual(result.steps, [[1, 'read', 'read'], [2, 'pressKey', 'sent']]);
});

test('a read with a match under a dialog still stops', async () => {
  const h = harness([header + '\n\t1 text Total 5\n\t2 sheet Pay\n\t\t3 text Total 7']);
  const result = await h.run([{ read: 'Total' }]);
  assert.equal(result.stop?.reason, 'modal');
  assert.equal(result.values, undefined);
});

test('a real plan sends a click whose expect text was already there and goes on', options, async t => {
  const start = header + '\n\t1 web area URL: https://shop.example/\n\t\t2 link Fjord mug\n\t\t\t3 text Fjord mug';
  const next = header + '\n\t1 web area URL: https://shop.example/fjord\n\t\t2 heading Fjord mug\n\t\t3 button Add to cart';
  const f = await fixture(t, { initial: start, realPolicy: true, plainAction: true, afterClick: () => next });
  await f.js('let app = await cua.getApp("Calculator");');
  const reply = await f.js('await app.run([{click:{label:"Fjord mug"},expect:"Fjord"},{click:{label:"Add to cart"}}]);');
  assert.equal(runLine(reply).status, 'done', text(reply));
  assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args[0]), [2, 3]);
});

async function stops(rows, plan) {
  const h = harness([header + '\n' + rows]);
  const result = await h.run(plan, { waitMs: 0 });
  assert.deepEqual([result.stop?.reason, h.inputs()], ['ambiguous', []], rows.replace(/\s+/g, ' ') + JSON.stringify(plan));
  return result.stop.count;
}

test('a target that names a role is never moved to the control around it', async () => {
  const rows = '\t1 link Invoice results\n\t\t2 text Invoice 101\n\t\t3 text Invoice 102';
  for (const verb of ['click', 'fill', 'choose']) {
    const target = { role: 'text', text: 'Invoice' };
    assert.equal(await stops(rows, [{ [verb]: verb === 'click' ? target : [target, 'x'] }]), 2, verb);
  }
});

for (const [what, rows, count] of [
  ['a search field inside a link', '\t1 link Invoice\n\t\t2 search field Invoice', 2],
  ['a row inside a link', '\t1 link Invoice\n\t\t2 row Invoice', 2],
  ['words inside a group inside a link', '\t1 link Invoice\n\t\t2 group\n\t\t\t3 text Invoice 101\n\t\t\t4 text Invoice 102', 3],
]) test('only word rows are climbed: ' + what + ' stays its own target', async () => {
  assert.equal(await stops(rows, [{ click: { text: 'Invoice' } }]), count);
});

test('fill and choose take the control they can use for its own words', async () => {
  for (const [verb, role] of [['fill', 'text field'], ['fill', 'text entry area'], ['fill', 'search field'],
    ['fill', 'combo box'], ['choose', 'combo box'], ['choose', 'pop up button']]) {
    const h = harness([header + `\n\t1 ${role} State\n\t\t2 container\n\t\t\t3 text State`]);
    const result = await h.run([{ [verb]: [{ text: 'State' }, 'CA'] }]);
    assert.equal(result.status, 'done', verb + ' ' + role + JSON.stringify(result.stop));
    assert.deepEqual(h.inputs(), [[verb, { handle: 'h' + '1'.padStart(32, '0') }, 'CA']], verb + ' ' + role);
  }
});

test('fill and choose never move to a control they cannot use', async () => {
  for (const [verb, role] of [['fill', 'button'], ['fill', 'link'], ['fill', 'pop up button'], ['choose', 'button'],
    ['choose', 'link'], ['choose', 'menu button'], ['choose', 'text field']])
    assert.equal(await stops(`\t1 ${role} State\n\t\t2 text State`, [{ [verb]: [{ text: 'State' }, 'CA'] }]), 2, verb + ' ' + role);
});

for (const [what, cut] of [['truncated', { truncated: true }], ['left part of the tree out', { incompleteSubtrees: [{ reason: 'deadline' }] }]])
  for (const [had, shown] of [['a match', '\n\t\t5 heading Your cart'], ['no match', '']])
    test(`after a first read that was ${what}, with ${had}, only a new address or title confirms expect`, async () => {
      const page = url => site(url, '\t\t2 button Add' + shown);
      for (const [url, stop] of [['https://shop.example/', 'expect-unconfirmed'], ['https://shop.example/cart', undefined]]) {
        let clicks = 0;
        const run = createPlanRunner({ sleep: async () => {}, write() {},
          read: async () => clicks ? { text: page(url) + '\n\t\t9 heading Your cart' } : { text: page('https://shop.example/'), ...cut },
          handles: async rows => rows.map(() => ({ handle: 'h' + '2'.padStart(32, '0') })),
          act: { click: async () => { clicks++; return { delivery: 'sent-unverified' }; } } });
        const result = await run([{ click: { label: 'Add' }, expect: { role: 'heading', text: 'Your cart' } }], { waitMs: 0 });
        assert.equal(result.stop?.reason, stop, url);
        assert.equal(clicks, 1);
      }
    });

test('a Turbo plan reads a cut snapshot as cut off', async () => {
  let pressed = false;
  const snapshot = () => pressed ? '- button "Add" [ref=e1]\n- heading "Your cart"' :
    '- button "Add" [ref=e1]\n# Cut: more rows omitted. Continue with ref="s1".';
  const out = await runTurboPlan({ steps: [{ open: 'https://shop.example/' }, { click: { label: 'Add' }, expect: 'Your cart' }],
    settings: { waitMs: 0 }, app: {}, scope: {}, current: () => true,
    binding: { turn: 'turn', id: 'turn', signal: new AbortController().signal },
    directHost: { bootstrapEnvelope: () => ({}), bind: async () => true, endTurn: async () => {} },
    runtime: { browserCheckpoint: (app, current, end, operation) => operation(), safety: { stopState: { state: () => ({ mode: 'running' }) } } },
    askPayment: assert.fail,
    async call(name) {
      if (name === 'browser_act') pressed = true;
      const text = name === 'browser_open' ? 't1 Shop' : name === 'browser_read' ? snapshot() : '1 click e1: input sent;';
      return { content: [{ type: 'text', text }] };
    } });
  const result = JSON.parse(out.content[0].text);
  assert.equal(pressed, true);
  assert.equal(result.stop?.reason, 'expect-unconfirmed', out.content[0].text);
});

test('a stopOn text during expect leaves the click sent, whatever the receipt says', async () => {
  const page = form + '\n\t4 text Atlas';
  const h = harness([page], { receipts: { click: { delivery: 'sent-verified' } }, after: { click: () => page + '\n\t5 text Warning' } });
  const result = await h.run([{ click: { label: 'Send' }, expect: 'Atlas' }, { pressKey: 'Return' }], { stopOn: 'Warning', waitMs: 0 });
  assert.deepEqual(result.stop, { step: 1, reason: 'stopOn', seen: 'text "Warning"' });
  assert.deepEqual(result.steps, [[1, 'click', 'sent'], [2, 'pressKey', 'untouched']]);
});

test('a failed look for expect leaves the click sent, and a met expect keeps the receipt', async () => {
  const fault = Object.assign(Error('stopped'), { code: 'USER_STOPPED', parentSafety: true });
  let clicks = 0;
  const written = [];
  const run = createPlanRunner({ sleep: async () => {}, write: line => written.push(line),
    read: async () => { if (clicks) throw fault; return { text: form }; },
    handles: async rows => rows.map(() => ({ handle: 'h' + '3'.padStart(32, '0') })),
    act: { click: async () => { clicks++; return { delivery: 'sent-verified' }; } } });
  await assert.rejects(run([{ click: { label: 'Send' }, expect: 'Thanks' }]), error => error === fault);
  assert.match(written.at(-1), /"steps":\[\[1,"click","sent"\]\]/);
  const h = harness([form], { receipts: { click: { delivery: 'sent-verified' } }, after: { click: () => thanks } });
  assert.deepEqual((await h.run([{ click: { label: 'Send' }, expect: 'Thanks' }])).steps, [[1, 'click', 'verified']]);
});

test('a read of a link and its own words returns both rows', async () => {
  const h = harness([header + '\n\t1 link Invoice\n\t\t2 text Invoice']);
  const result = await h.run([{ read: { text: 'Invoice' } }]);
  assert.equal(result.status, 'done');
  assert.deepEqual(result.values.map(value => [value.role, value.matches]), [['link', 2], ['text', 2]]);
});

test('the first call says when expect and ifVisible look', () => {
  assert.match(MAC_REPL_DOCS, /^await app\.run\(.*\nexpect: after; ifVisible: before\.$/m);
});

