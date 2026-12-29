import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from './helpers/native-launch.mjs';
import { compileReplay } from './helpers/replay-build.mjs';
import { keyboardReplaySource } from './helpers/ggconvA-gate-route.mjs';
import { createMacDriverClient, DRIVER_PROTOCOL } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { windowFromText } from '../plugins/sleight/lib/document-scope.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { driverFixture } from './fixtures/driver-fake.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import recorded from './fixtures/gsel1-safari-selects.json' with { type: 'json' };
import rows from './fixtures/gsel9-safari-selects.json' with { type: 'json' };
import travelFocus from './fixtures/gsel10-safari-select-focus.json' with { type: 'json' };

const { closed } = recorded.region;
const number = 13;
const option = 'Coast';
const verified = { delivery: 'sent-verified', valueVerified: true, valueReadback: 'matched' };
const binding = { windowId: '7', processStart: '1.2' };
const selectParams = { ...binding, readId: 1, args: [number], personToken: 'fixture-token', selectOption: option };
const selectReasons = ['select-binding', 'select-window', 'select-transition', 'select-document',
  'select-focused-window', 'select-focus', 'select-receiver', 'select-envelope', 'select-read',
  'select-surface', 'select-sample-budget', 'select-census', 'select-option', 'select-labels',
  'select-value', 'select-census-changed', 'select-readback', 'select-consequential-option'];

function replay({ native, tree = closed, receipt = verified, opened } = {}) {
  const calls = [];
  let shown = tree;
  const target = { handle: 'bound-opener', row: number };
  const choose = createIntentVerbs({
    read: async () => shown,
    current: () => ({ text: tree, bundleId: tree.includes('App: Safari.') ? 'com.apple.Safari' : 'org.mozilla.firefox' }),
    resolve: async () => target,
    rebind: async () => target,
    envelope: async () => null,
    openFor: native && (async (...args) => {
      calls.push(['open', ...args]);
      if (opened) shown = opened;
      return receipt;
    }),
    act: async (...args) => { calls.push(args); return { delivery: opened ? 'sent-unverified' : 'not-sent' }; },
    rearm() {}, write() {}, scope: (_verb, _args, run) => run(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  }).choose;
  return { calls, choose: () => choose(number, option) };
}

test('recorded closed Region opens its menu for the option and clicks it', async () => {
  const run = replay({ native: true, opened: recorded.region.open });
  assert.equal((await run.choose()).done, true);
  assert.deepEqual(run.calls, [['open', { handle: 'bound-opener' }, option], ['click', 22]]);
});

// The tree once the menu is open: Safari and Chrome print it beside the page, after every row of a closed read.
function opened(tree, label) {
  const last = Math.max(...[...tree.matchAll(/^\t*(\d+) /gm)].map(row => Number(row[1])));
  const lines = tree.split('\n'), end = lines.findLastIndex(line => /^\t*\d+ /.test(line)) + 1;
  lines.splice(end, 0, `\t${last + 1} menu (expanded) Secondary Actions: cancel`, `\t\t${last + 2} menu item (selectable, collapsed) ${label}, ID: _popUpItemAction:`);
  return { text: lines.join('\n'), item: last + 2 };
}

test('a dropdown the page draws itself opens a list in the page, and its row is clicked', async () => {
  const row = /^(\t*)13 pop up button .*$/m;
  const own = closed.replace(row, (line, tabs) => `${line}\n${tabs}900 list (collapsed)\n${tabs}\t901 button (collapsed) ${option}`);
  const run = replay({ native: true, opened: own });
  assert.equal((await run.choose()).done, true);
  assert.deepEqual(run.calls.at(-1), ['click', 901]);
});

test('a dropdown beside another list without a name is told apart by what it holds', async () => {
  const at = (tree, ...rows) => tree.replace(/^(\t*)13 pop up button .*$/m, (line, tabs) => [line, ...rows.map(row => tabs + row)].join('\n'));
  const list = (number, label) => [`${number} list (collapsed)`, `\t${number + 1} button (collapsed) ${label}`];
  for (const [other, dropdown, picked] of [['Help', option, true], [option, 'Forest', false]]) for (const first of [true, false]) {
    const was = list(first ? 900 : 910, other), fresh = list(first ? 910 : 900, dropdown);
    const run = replay({ native: true, tree: at(closed, ...was), opened: at(closed, ...first ? [...was, ...fresh] : [...fresh, ...was]) });
    if (picked) assert.equal((await run.choose()).done, true); else await assert.rejects(run.choose(), { code: 'ELEMENT_NOT_FOUND' });
    assert.deepEqual(run.calls.slice(1), picked ? [['click', first ? 911 : 901]] : [], JSON.stringify({ other, first }));
  }
});

test('a list on show is not clicked, only its own option', async () => {
  // Chrome prints the options of a select with several rows as plain text, Safari as selectable text (verbs1, 2026-12-25).
  const shown = (label, flag = 'collapsed') => closed.replace(/^(\t*)13 pop up button .*$/m, (_line, tabs) => [`${tabs}13 list (collapsed) Region`,
    `${tabs}\t900 text (${flag}) Forest`, `${tabs}\t901 text (${flag}) ${label}`, `${tabs}\t\t902 text (collapsed) ${label}`, `${tabs}903 button (collapsed) ${option}`].join('\n'));
  for (const flag of ['collapsed', 'selectable, collapsed']) {
    const tree = shown(option, flag), run = replay({ native: true, tree, opened: tree });
    assert.equal((await run.choose()).done, true);
    assert.deepEqual(run.calls, [['click', 901]]);
  }
  const tree = shown('Hills'), missing = replay({ native: true, tree, opened: tree });
  await assert.rejects(missing.choose(), { code: 'ELEMENT_NOT_FOUND', message: /The menu shows: Forest, Hills/ });
  assert.deepEqual(missing.calls, [], 'not the list, nor the page button of that name');
});

test('a no-send select receipt stops after one attempt', async () => {
  const refused = replay({ native: true, receipt: { delivery: 'not-sent', reason: 'select-focus' } });
  assert.equal((await refused.choose()).done, false);
  assert.deepEqual(refused.calls.map(call => call[0]), ['open']);
});
function wireFault(reason, code, delivery, extra = {}) {
  return { error: { reason, code, delivery, message: 'PRIVATE provider text', unhealthy: false,
    retry: delivery === 'not-sent' ? 'safe' : 'read-first', next: DRIVER_CODES[code].next, ...extra } };
}

function wireFixture(t, respond) {
  const requests = [];
  const methods = ['ping', 'click', 'pressKey'];
  const driver = createMacDriverClient({ platform: 'darwin', requiredMethods: methods,
    prepare: async () => ({ status: 'ready', spawn: ({ nonce }) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _encoding, done) {
        const request = JSON.parse(bytes.toString());
        done();
        if (request.control) return;
        if (request.method !== 'ping') requests.push(request);
        const reply = request.method === 'ping'
          ? { result: { protocol: DRIVER_PROTOCOL, apiVersion: 2, build: 'b'.repeat(64), methods } }
          : respond(request);
        child.stdout.write(JSON.stringify({ protocol: DRIVER_PROTOCOL, platform: 'darwin', nonce,
          id: request.id, ok: !reply.error, ...reply }) + '\n');
      } });
      child.kill = signal => { queueMicrotask(() => child.emit('close', null, signal)); return true; };
      return child;
    } }),
  });
  t.after(() => driver.close());
  return { driver, requests };
}

test('real driver client accepts the exact select click and bounds its private operand', async t => {
  const { driver, requests } = wireFixture(t, () => ({ result: verified }));
  assert.deepEqual(await driver.request('click', selectParams), verified);
  assert.deepEqual(requests[0].params, selectParams);
  await driver.request('click', { ...selectParams, selectOption: 'x'.repeat(256) });
  for (const selectOption of [null, 7, {}, [], '', 'x'.repeat(257)])
    await assert.rejects(driver.request('click', { ...selectParams, selectOption }), { code: 'INVALID_PARAMS' });
  await assert.rejects(driver.request('pressKey', { ...selectParams, args: ['Down'] }), { code: 'INVALID_PARAMS' });
  assert.equal(requests.length, 2);
});

test('real driver client and error formatter carry only closed select reason codes', async t => {
  let reply;
  const { driver } = wireFixture(t, () => reply);
  for (const reason of selectReasons) {
    const after = reason === 'select-readback';
    const code = after ? 'ACTION_UNCONFIRMED' : 'ACTION_UNSUPPORTED';
    const delivery = after ? 'unknown' : 'not-sent';
    reply = wireFault(reason, code, delivery, after ? { requiresRead: true } : {});
    await assert.rejects(driver.request('click', selectParams), error => {
      assert.equal(error.reason, reason);
      assert.equal(error.code, code);
      assert.equal(error.delivery, delivery);
      assert.equal(error.retry, after ? 'read-first' : 'safe');
      assert.equal(error.requiresRead, after ? true : undefined);
      const formatted = formatMacDriverError(error, { method: 'click', action: true });
      assert.ok(formatted.includes('step=' + reason + ';'), formatted);
      assert.doesNotMatch(formatted, /PRIVATE/);
      return true;
    });
  }
  reply = wireFault('select-private-title', 'ACTION_UNSUPPORTED', 'not-sent');
  const hasNoReason = error => error.code === 'ACTION_UNSUPPORTED' && error.reason === undefined;
  await assert.rejects(driver.request('click', selectParams), hasNoReason);
  reply = wireFault('select-focus', 'ACTION_UNSUPPORTED', 'not-sent');
  const { selectOption: _, ...plainClick } = selectParams;
  await assert.rejects(driver.request('click', plainClick), hasNoReason);
  for (const step of ['responder-focus-missing', 'responder-web-focus-missing', 'responder-web-not-focused']) {
    reply = wireFault(undefined, 'KEY_FOCUS_UNAVAILABLE', 'not-sent', { step });
    await assert.rejects(driver.request('click', selectParams), { code: 'KEY_FOCUS_UNAVAILABLE', reason: 'select-focus' });
    await assert.rejects(driver.request('click', plainClick), { code: 'KEY_FOCUS_UNAVAILABLE', step });
  }
  reply = wireFault(undefined, 'KEY_FOCUS_UNAVAILABLE', 'not-sent', { step: 'responder-focus-conflict' });
  await assert.rejects(driver.request('click', selectParams), error => error.code === 'KEY_FOCUS_UNAVAILABLE' && error.reason === undefined);
});

for (const [name, record] of Object.entries(rows)) test(`D29 ${name} routes the recorded Safari choice by default`,
  { skip: replWorkerSkip }, async t => {
    const tree = closed.replace(/^Window: .*$/m, record.header)
      .replace(/^(\t*13 )pop up button .*$/m, (_, prefix) => prefix + record.before.trim().replace(/^\d+ /, ''));
    const { driver, requests } = wireFixture(t, () => ({ result: verified })), judged = [], after = opened(tree, record.option);
    const target = { handle: 'h00000000000000000000000000000001', row: number };
    const window = { ...windowFromText(tree), ...binding, bundleId: 'com.apple.Safari', pid: 42, identityVerified: true };
    const repl = createMacReplClient({ platform: 'darwin', fullDocumentation: false,
      dispatch: async (method, params, context) => {
        if (['getApp', 'getAXState'].includes(method)) return { window, text: judged.length ? after.text : tree, readId: 1, truncated: false };
        if (method === 'verbQuery') return { resolve: target, rebind: { row: target }, envelope: { modal: null } }[params.kind];
        judged.push(context.menuOption);
        return driver.request(method, { ...binding, readId: params.readId, personToken: selectParams.personToken,
          args: typeof params.args[0] === 'number' ? params.args : [number] });
      },
    });
    t.after(() => repl.close());
    assert.equal((await repl.execute({ code: 'let app = await cua.getApp("Safari")' })).isError, false);
    const result = await repl.execute({ code: `nodeRepl.write((await app.choose(13, ${JSON.stringify(record.option)})).done)` });
    assert.equal(result.isError, false, JSON.stringify(result.content));
    assert.deepEqual(judged, [record.option, undefined], 'the parent judges the option as the click that opens the menu');
    assert.deepEqual(requests.map(request => [request.params.args[0], request.params.selectOption]), [[number, undefined], [after.item, undefined]]);
    assert.ok(result.content.some(item => item.text === 'true'), JSON.stringify(result.content));
  });

test('the verb takes the plain opener press when no judged one is provided', async () => {
  const run = replay();
  assert.equal((await run.choose()).done, false);
  assert.deepEqual(run.calls, [['click', number]]);
  const firefox = replay({ native: true, receipt: { delivery: 'not-sent' }, tree: closed.replace('App: Safari.', 'App: Firefox.') });
  assert.equal((await firefox.choose()).done, false);
  assert.deepEqual(firefox.calls.map(call => call[0]), ['open'], 'every browser takes the same route');
});

test('the real worker sends an approved choose operand through the parent and latches person input',
  { skip: replWorkerSkip }, async t => {
    let readId = 0, person = false, open = false;
    const parent = await driverFixture('darwin', createMacSafety, { body: '1 web area\n\t\t13 pop up button Region' });
    t.after(() => parent.safety.close());
    // strip4 (D157): admission hands the option to the relay's payment policy, which asks on its card or refuses
    // (strip4-select-payment). This stand-in refuses the payment option, as a cancelled card does.
    parent.safety.setPolicy({ checkPause() {}, endCell() {}, beforeAction: async ({ args, selectOption }) => {
      if (selectOption === 'Pay now') throw Object.assign(Error('PAYMENT_REQUIRED'),
        { code: 'PAYMENT_REQUIRED', parentSafety: true, delivery: 'not-sent', retry: 'safe' });
      return { args };
    } });
    const read = await parent.safety.request('getApp', { selector: 'Fixture' });
    const calls = [];
    const window = { ...windowFromText(closed), windowId: '7', processStart: '1.2',
      bundleId: 'com.apple.Safari', pid: 42, identityVerified: true };
    const target = { handle: 'h00000000000000000000000000000001', row: number };
    const repl = createMacReplClient({ platform: 'darwin', fullDocumentation: false,
      dispatch: async (method, params, context) => {
        if (['getApp', 'getAXState'].includes(method)) return { window, text: open ? opened(closed, 'Coast').text : closed, readId: ++readId, truncated: false };
        if (method === 'verbQuery') {
          if (params.kind === 'resolve') return target;
          if (params.kind === 'rebind') return { row: target };
          if (params.kind === 'envelope') return { modal: null };
          if (params.kind === 'inputEpoch') return { epoch: 0 };
        }
        assert.equal(method, 'click');
        assert.equal(params.selectOption, undefined, 'worker params cannot grant a native operand');
        assert.equal(context.selectOption, undefined);
        if (open) { open = false; return verified; }
        if (!person) await parent.safety.request('click', { ...parent.binding(), readId: read.readId, args: [number] },
          { menuOption: context.menuOption });
        open = !person;
        calls.push(context.menuOption);
        if (person) throw Object.assign(Error('PERSON_TOOK_OVER'), {
          code: 'PERSON_TOOK_OVER', delivery: 'not-sent', retry: 'read-first',
        });
        return verified;
      } });
    t.after(() => repl.close());
    const run = code => repl.execute({ code });
    const acquired = await run('let app = await cua.getApp("Safari")');
    assert.equal(acquired.isError, false, JSON.stringify(acquired.content));
    const picked = await run('nodeRepl.write((await app.choose(13, "Coast")).done)');
    assert.equal(picked.isError, false, JSON.stringify(picked.content));
    assert.deepEqual(calls, ['Coast']);
    assert.ok(picked.content.some(item => item.text === 'true'), JSON.stringify(picked.content));
    const risky = await run('await app.choose(13, "Pay now")');
    assert.equal(risky.isError, true);
    assert.match(risky.content.map(item => item.text).join('\n'), /PAYMENT_REQUIRED/);
    assert.equal(calls.length, 1);
    assert.deepEqual(parent.actions, [['click', [number]]]);
    person = true;
    const stopped = await run('try { await app.choose(13, "Coast") } catch {} await app.click(13)');
    assert.equal(stopped.isError, true);
    assert.deepEqual(calls, ['Coast', 'Coast']);
  });

// strip1a deleted the native closed-select guards these mutants broke one at a time (focus and its relation, the
// closed state at send, window, ancestry, document, surface, envelope, census completeness, owner, labels, enabled and
// adjacent options, order, person text input, the at-send and readback checks and the D37 path checks). None of their
// anchors is left in the gate route, so the table is empty. The D37 option checkpoint (every landing goes to the
// parent's payment policy, protection 3) stays and is replayed below on production code.
const mutants = {};
const mutantCases = {
  focus: ['wrong-focus', 'focus-at-send'], 'focus-relation': ['focus-conflict'], 'closed-at-send': ['opens-at-sample'],
  window: ['uncertain-window'], ancestry: ['ancestry'],
  document: ['document-change'], surface: ['competing-list'], envelope: ['other-dialog'],
  complete: ['truncated'], census: ['missing-option-state'], owned: ['unowned'], labels: ['blank', 'duplicate'], enabled: ['disabled'],
  adjacent: ['nonadjacent'], order: ['order'], person: ['missing-person'], 'at-send': ['order-at-send'],
  'first-read': ['unchanged', 'post-opens'], 'second-read': ['reverted'],
  'd37-focus': [], 'd37-person': [], 'd37-census-labels': [], 'd37-all-labels': [], 'd37-skip-path': [], 'd37-cross-target': [],
  'd37-readback-label': [],
};

function fixture(record, mode) {
  const current = record.before.split('Value: ')[1].split(', Secondary Actions:')[0];
  const tree = [record.header, '0 standard window', '\t1 web area URL: https://example.invalid/',
    '\t\t' + record.before.trimStart().replace(/^\d+/, '2'),
    '\t\t3 pop up button (collapsed) Fixture sibling, Value: ' + record.option,
    '\t\t4 text field Fixture text field',
    ...(mode === 'competing-list' ? ['\t5 menu (expanded)', '\t\t6 menu item Fixture competing option'] : [])].join('\n');
  const source = recordedFixture(tree, { onNode(node) { node.AXEnabled = true; } });
  const window = source.windows[0];
  source.apps[0].id = 'com.apple.Safari';
  Object.assign(window, { bundleId: 'com.apple.Safari', secureInput: false });
  source.trees['7'].AXWindowNumber = 7;
  source.trees['7'].AXSubrole = 'AXStandardWindow';
  source.axWindows = [source.trees['7']];
  if (mode === 'other-dialog') source.axWindows.push({ AXRole: 'AXDialog', AXWindowNumber: 8, pid: 42 });
  const orderedLabels = record.openedOptions.map(row => row.trimStart().replace(/^\d+ (?:\(selected\) )?/, ''));
  return { config: { current, wanted: record.after.split('Value: ')[1].split(', Secondary Actions:')[0], label: record.label, orderedLabels },
    fixture: source, mode };
}

test('guarded native select replay', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const bank = await mkdtemp(join(tmpdir(), 'gsel9-'));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const swift = join(bank, 'select.swift'), binary = join(bank, 'select');
  const mutation = process.env.GSEL9_MUTANT;
  const dropFlagProof = process.env.GSEL10_MUTANT === 'drop-focus-proof';
  assert.ok(!mutation || Object.hasOwn(mutants, mutation));
  let source = keyboardReplaySource();
  const hasOptionPolicy = source.includes('var selectOptionPolicy:');
  const candidatePathMutants = ['d37-census-labels', 'd37-all-labels', 'd37-skip-path', 'd37-cross-target'];
  const hasPathPolicy = source.includes('func optionPath(from index: Int)');
  for (const [name, edits] of Object.entries(mutants)) for (const [from, to] of edits) {
    if (!hasOptionPolicy && ['d37-readback-label'].includes(name)) continue;
    if (!hasPathPolicy && name !== mutation && candidatePathMutants.includes(name)) continue;
    assert.equal(source.split(from).length, 2, from);
    source = source.replace(from, to);
  }
  if (dropFlagProof) {
    const witness = 'return (try flagReceiver(root: root, target: target, until: end, missing: missing), true)';
    assert.equal(source.split(witness).length, 2, witness);
    source = source.replace(witness, 'throw missing');
  }
  source = 'let gsel9Mutation = CommandLine.arguments.dropFirst().first ?? ""\n' + source;
  let harness = await readFile(new URL('./fixtures/gsel9-closed-select.swift', import.meta.url), 'utf8');
  // The in-process fixtures use benign values and bypass the wire. Policy
  // cases below use the real client and its classifier.
  if (hasOptionPolicy) harness = harness.replace('    activeRequest = action',
    '    action.selectOptionPolicy = { _ in true }\n    activeRequest = action');
  await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) +
    '\n#sourceLocation(file: "gsel9-closed-select.swift", line: 1)\n' + harness);
  compileReplay(swift, binary);
  const run = (record, mode, sequence) => {
    const replay = spawnSync(binary, mutation ? [mutation] : [], {
      env: process.env.GGCONVA_GATE_ROUTE === '1'
        ? { ...process.env, GGCONVA_GATE_CASE: encodeURIComponent(JSON.stringify([mode, sequence ?? null])) } : process.env,
      input: JSON.stringify({ ...fixture(record, mode), sequence }) + '\n', encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
    });
    assert.equal(replay.status, 0, replay.stderr);
    return JSON.parse(replay.stdout);
  };
  const keyPosts = code => ['keyDown', 'keyUp'].map(type => [type, code, 42, 0]);
  const events = result => result.posts.map(({ type, keyCode, pid, flags }) => [type, keyCode, pid, flags]);
  const postsFor = codes => codes.flatMap(keyPosts);
  // The ordinary injected sink has no pending GateKey. ggconvA replays these
  // cases through the gate edge and requires each leaf and its exact intents.
  if (process.env.GGCONVA_GATE_ROUTE === '1') {
    const values = ['Once', 'Twice', '3 times'];
    // strip1a: the closed-select route sends plain arrows with no landing census or readback, so the result is
    // sent-unverified and there are no landing reads to time or count (the census-per-arrow case went with them).
    await t.test('gated survey keeps the three arrows', () => {
      const result = run(rows.survey, 'landing-control', { values });
      assert.deepEqual(events(result), postsFor([125, 125, 125]), JSON.stringify(result.receipt));
      assert.equal(result.receipt.result.delivery, 'sent-unverified');
    });
  }
  // D157 strip (strip1a): the closed-select route sends plain arrows from the current option to the target. The
  // type-ahead key, focus proofs, census and order refusals, the person input epoch and the readback are gone, and the
  // result is sent-unverified. What stays here: Stop, absent, incomplete and disabled option lists, the recorded arrow
  // routes, and protection 3 (D37) through the real client. Person pauses run through the gate person history
  // (runtime-parity-rt19b row 32, mac-driver-person-sequence, ggate-person-history).
  const country = { ...rows.travel, header: travelFocus.header, before: travelFocus.beforeRetry };
  const current = 'Choose a country';
  const arrows = record => {
    const { config } = fixture(record, 'sequence');
    const from = config.orderedLabels.indexOf(config.current), to = config.orderedLabels.indexOf(config.wanted);
    assert.ok(from >= 0 && to >= 0, JSON.stringify(config));
    return Array(Math.abs(to - from)).fill(to > from ? 125 : 126);
  };
  for (const record of [country, rows.region, rows.survey])
    await t.test('reaches ' + record.option + ' with arrows from the recorded option order', () => {
      const codes = arrows(record);
      const result = run(record, 'sequence', { values: [record.option] });
      assert.deepEqual(events(result), postsFor(codes), JSON.stringify(result.receipt));
      assert.equal(result.receipt.result.delivery, 'sent-unverified');
      assert.equal(result.receipt.result.keysDelivered, codes.length);
    });
  await t.test('an absent census refuses before any input', () => {
    const result = run(rows.survey, 'sequence', { noCensus: true, values: ['Once', '3 times'] });
    assert.deepEqual(events(result), []);
    assert.equal(result.receipt.error.delivery, 'not-sent');
  });
  // Protection 3 (D37, D157): every option the arrows land on, from the current value to the target, goes to the
  // parent's payment policy before the first key (DriverClosedSelectKeys). strip4: the parent decides and asks on the
  // payment card (mac-safety, strip4-select-payment); here a policy that stops at "Pay now" stands in for it.
  if (!mutation) for (const [name, labels, target] of [
    ['a payment on the arrow path', [current, 'Kenya', 'Pay now', 'Laos', 'Latvia'], 'Latvia'],
    ['a payment between the first landing and target', [current, 'Laos', 'Pay now', 'Latvia'], 'Latvia'],
    ['a payment on an Up path', ['Latvia', 'Pay now', 'Laos', current], 'Latvia'],
    ['a payment target', [current, 'Kenya', 'Pay now'], 'Pay now'],
    ['words without a payment', [current, 'Pink', 'Delete account', 'Ｄｅｌｅｔｅ profile', 'Denmark'], 'Denmark'],
    ['a clean path', [current, 'Kenya', 'Laos', 'Latvia'], 'Latvia'],
  ]) await t.test('D37 option checkpoint with ' + name, async t => {
    const from = labels.indexOf(current), to = labels.indexOf(target);
    const landings = labels.slice(Math.min(from, to), Math.max(from, to) + 1);
    const refused = landings.includes('Pay now'), seen = [];
    const policy = async (_observation, _receiver, options) => {
      if (options) seen.push(...options);
      if (options?.includes('Pay now'))
        throw Object.assign(Error('PAYMENT_REQUIRED'), { code: 'PAYMENT_REQUIRED', selectOption: 'Pay now' });
    };
    const record = { ...country, option: target, after: country.after.replace('Japan', target),
      openedOptions: labels.map((label, index) => index + ' ' + label) };
    const path = join(bank, 'option-policy.json');
    await writeFile(path, JSON.stringify({ ...fixture(record, 'sequence'), sequence: { values: [target] } }));
    const driver = createMacDriverClient({ platform: 'darwin',
      requiredMethods: ['ping', 'getAXState', 'personState', 'click', 'fixtureStats'],
      prepare: async () => ({ status: 'ready', spawn: ({ nonce }) => spawn(binary, ['', path], {
        env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'],
      }) }),
    });
    t.after(() => driver.close());
    const read = await driver.request('getAXState', binding);
    const opener = /^\s*(\d+) pop up button \((?:focused, )?collapsed\) Country,/m.exec(read.text);
    assert.ok(opener, read.text);
    const { token } = await driver.request('personState', binding);
    const [verdict] = await Promise.allSettled([driver.request('click', { ...binding, readId: read.readId,
      args: [Number(opener[1])], personToken: token, selectOption: target, selectSequence: true }, { beforeInput: policy })]);
    const posted = events(await driver.request('fixtureStats'));
    assert.deepEqual(seen, landings, 'every landing reached the parent before any key');
    if (refused) {
      assert.deepEqual(posted, [], JSON.stringify(verdict));
      assert.equal(verdict.status, 'rejected');
      assert.equal(verdict.reason.code, 'PAYMENT_REQUIRED');
      assert.equal(verdict.reason.selectOption, 'Pay now');
      assert.equal(verdict.reason.delivery, 'not-sent');
    } else {
      assert.equal(verdict.status, 'fulfilled', JSON.stringify(verdict.reason));
      assert.equal(verdict.value.delivery, 'sent-unverified');
      assert.deepEqual(posted, postsFor(Array(Math.abs(to - from)).fill(to > from ? 125 : 126)));
    }
  });
  const recordedCases = mutation ? [] : Object.entries(rows);
  for (const [name, record] of recordedCases) {
    await t.test(name + ' sends one adjacent arrow', () => {
      const result = run(record, 'positive');
      assert.deepEqual(events(result), keyPosts(125), JSON.stringify(result.receipt));
      assert.equal(result.receipt.ok, true, JSON.stringify(result.receipt));
      assert.equal(result.receipt.result.delivery, 'sent-unverified');
    });
  }
  for (const mode of ['incomplete', 'disabled', 'stop']) {
    if (mutation && !mutantCases[mutation].includes(mode)) continue;
    await t.test(mode + ' sends zero keys', () => {
      const result = run(rows.region, mode);
      assert.deepEqual(events(result), [], JSON.stringify(result.receipt));
      assert.equal(result.receipt.ok, false);
      if (mode === 'stop') assert.equal(result.receipt.error.code, 'USER_STOPPED');
    });
  }
  if (!mutation) await t.test('Stop after the first key stops with a fresh-read requirement', () => {
    const result = run(rows.region, 'stop-after-key');
    assert.deepEqual(events(result), keyPosts(125), JSON.stringify(result.receipt));
    assert.equal(result.receipt.ok, false);
    assert.equal(result.receipt.error.retry, 'read-first');
    assert.equal(result.receipt.error.code, 'USER_STOPPED');
  });
  if (!mutation) await t.test('Up is the only other stroke', () => {
    const result = run(rows.region, 'up');
    assert.deepEqual(events(result), keyPosts(126), JSON.stringify(result.receipt));
    assert.equal(result.receipt.ok, true);
  });
});
