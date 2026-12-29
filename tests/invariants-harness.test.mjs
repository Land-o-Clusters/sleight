// GCK-A: the invariant suite's world, generators, fake driver and gate checks.
import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { rng, calculatorWindow, render, element } from '../scripts/invariants/world.mjs';
import { createFakeDriver } from '../scripts/invariants/driver.mjs';
import { b1Scenario, shapeOf, gateChecks } from '../scripts/invariants/properties.mjs';
import { buildStack, resultText } from '../scripts/invariants/stack.mjs';

test('seeded generators repeat exactly', () => {
  const a = rng(42), b = rng(42);
  assert.deepEqual(Array.from({ length: 8 }, () => a.int(1000)), Array.from({ length: 8 }, () => b.int(1000)));
  assert.deepEqual(b1Scenario(1017), b1Scenario(1017));
  assert.notDeepEqual(b1Scenario(1017), b1Scenario(1018));
});

test('B1 cases that are not controls always move the target number', () => {
  for (let seed = 1; seed < 200; seed++) {
    const c = b1Scenario(seed);
    assert.ok(c.events.some(e => e === 'shift' || e === 'remove-before'), JSON.stringify(c));
    assert.ok(c.target >= 6 && c.target <= 15);
  }
  assert.equal(shapeOf(['shift', 'silent-cell', 'turn-end', 'silent-cell']), 'silent-cell+turn-end');
});

test('rendered rows use the recorded keypad grammar and number densely', () => {
  const { text, map } = render(calculatorWindow());
  const lines = text.split('\n');
  assert.equal(lines[0], 'Window: "Calculator", App: Calculator.');
  assert.match(lines[1], /^0 standard window Calculator, ID: main, Secondary Actions: raise$/);
  assert.equal(lines.find(l => /\bID: Seven$/.test(l)).trim(), '6 button Description: 7, ID: Seven');
  assert.equal(map.length, calculatorWindow().elements.length + 1);
  assert.match(text, /The focused UI element is 1 container \(focused\) ID: CalculatorKeypadView$/);
});

test('the fake driver binds a number in the read the request names, and logs the hidden identity', async () => {
  const win = calculatorWindow();
  const driver = createFakeDriver({ windows: [win] });
  const first = await driver.request('getAXState', { windowId: '101' });
  const seven = driver.readMap(first.readId).map[6];
  win.elements.splice(0, 0, element({ role: 'button', depth: 1, desc: 'Inserted', id: 'Inserted' }));
  const second = await driver.request('getAXState', { windowId: '101' });
  await driver.request('click', { windowId: '101', readId: first.readId, args: [6] });
  await driver.request('click', { windowId: '101', readId: second.readId, args: [6] });
  const [a, b] = driver.inputs();
  assert.deepEqual(a.hits, [seven]);
  assert.notEqual(b.hits[0], seven);
  await driver.request('click', { windowId: '101', readId: second.readId, args: [{ id: 'Seven' }] });
  assert.deepEqual(driver.inputs()[2].hits, [seven]);
});

test('G1 needs one allowing gate decision per post; G2 matches results to the log', async () => {
  const win = calculatorWindow();
  const driver = createFakeDriver({ windows: [win] });
  const read = await driver.request('getAXState', { windowId: '101' });
  for (const [target, decisions] of [[6, [true]], [7, []], [8, [true, true]], [9, [false]]]) {
    const params = { windowId: '101', readId: read.readId, args: [target] };
    for (const allowed of decisions) driver.recordDecision('click', params, allowed);
    await driver.request('click', params);
  }
  const session = { s: { fake: driver } };
  const calls = [{ inputsBefore: 0, inputsAfter: 1, text: 'sleight: action ledger\n1 click(6) → 6 sent-verified' },
    { inputsBefore: 1, inputsAfter: 2, text: 'STALE_READ: refused, not sent' }];
  const { G1, G2 } = gateChecks(session, calls);
  assert.deepEqual(G1.map(r => r.verdict), ['pass', 'fail', 'fail', 'fail']);
  assert.deepEqual(G2.map(r => r.verdict), ['pass', 'fail']);
});

test('G1 traces the parent ticket through the driver client to a simulated post', { skip: replWorkerSkip }, async t => {
  const stack = await buildStack(fileURLToPath(new URL('../', import.meta.url)), {
    windows: [calculatorWindow()], realPolicy: false,
  });
  t.after(() => stack.close());
  const observed = await stack.js('globalThis.app = await cua.getApp("Calculator");');
  assert.match(resultText(observed), /Window: "Calculator"/);
  const clicked = await stack.js('await app.click(6); void 0;');
  assert.equal(clicked.result?.isError, false, resultText(clicked));
  assert.equal(stack.fake.inputs().length, 1);
  assert.deepEqual(gateChecks({ s: stack }, []).G1, [{ verdict: 'pass', sent: true }]);
});

test('G2 accepts a renumbered drag only when the result reports both moved endpoints', async () => {
  const win = calculatorWindow();
  const driver = createFakeDriver({ windows: [win] });
  const shown = await driver.request('getAXState', { windowId: '101' });
  const shownBefore = new Map([['101', new Map(driver.readMap(shown.readId).map.map((uid, n) => [n, uid]))]]);
  win.elements.unshift(element({ role: 'button', depth: 1, desc: 'Inserted', id: 'Inserted' }));
  const admission = await driver.request('getAXState', { windowId: '101' });
  await driver.request('personState', { windowId: '101' });
  await driver.request('drag', { windowId: '101', readId: admission.readId, args: [11, 9] });

  const [input] = driver.inputs();
  const numbers = shownBefore.get('101');
  assert.deepEqual(input.hits, [numbers.get(10), numbers.get(8)]);
  const from = 'sleight: button Description: 5, ID: Five(10) went to element 11';
  const to = 'sleight: button Description: 9, ID: Nine(8) went to element 9';
  const session = { s: { fake: driver }, inputsOf: call => driver.inputs().slice(call.inputsBefore, call.inputsAfter) };
  const call = { inputsBefore: 0, inputsAfter: 1, shownBefore, isError: false };
  const check = (text, overrides) => gateChecks(session, [{ ...call, text, ...overrides }]).G2[0];
  assert.deepEqual(check(from + '\n' + to), { verdict: 'pass', sent: true });
  assert.equal(check(from).shape, 'logged-but-unreported');
  assert.equal(check(to).shape, 'logged-but-unreported');
  assert.equal(check(from + '\n' + to.replace('element 9', 'element 19')).shape, 'logged-but-unreported');
  assert.equal(check(from + '\n' + to.replace('Nine(8)', 'Nine(7)')).shape, 'logged-but-unreported');
  assert.equal(check(from + '\n' + to + '\nSTALE_READ: refused, not sent', { isError: true }).shape, 'not-sent-but-logged');
  // A failed call's complete remap notices still don't vouch for its input when no refusal is stated.
  assert.notEqual(check(from + '\n' + to, { isError: true }).verdict, 'pass');

  await driver.request('click', { windowId: '101', readId: admission.readId, args: [11] });
  assert.equal(check(from + '\n' + to, { inputsAfter: 2 }).shape, 'logged-but-unreported');
});

test('G2 never takes remap notices as the report for an unmoved input or an error result', async () => {
  const win = calculatorWindow();
  const driver = createFakeDriver({ windows: [win] });
  const shown = await driver.request('getAXState', { windowId: '101' });
  const shownBefore = new Map([['101', new Map(driver.readMap(shown.readId).map.map((uid, n) => [n, uid]))]]);
  await driver.request('personState', { windowId: '101' });
  await driver.request('click', { windowId: '101', readId: shown.readId, args: [10] });
  const session = { s: { fake: driver }, inputsOf: call => driver.inputs().slice(call.inputsBefore, call.inputsAfter) };
  const check = (text, overrides) => gateChecks(session, [{ inputsBefore: 0, inputsAfter: 1, shownBefore, isError: false,
    text, ...overrides }]).G2[0];
  // Nothing moved, so a result with no delivery wording leaves a logged input unreported.
  assert.equal(check('Window: "Calculator", App: Calculator.').shape, 'logged-but-unreported');
  // A failed call's remap notices never vouch for its input, even with no refusal wording.
  assert.notEqual(check('sleight: button Description: 5, ID: Five(10) went to element 11', { isError: true }).verdict, 'pass');
});
