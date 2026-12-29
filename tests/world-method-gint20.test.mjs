import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { packageSkip } from './requirements.mjs';
const skip = packageSkip('typescript');
const url = new URL('../bench/world/method-check.mjs', import.meta.url);
const { dragMethodAudit } = skip ? {} : await import(url);
const prefix = 'mcp__plugin_sleight_computer__';
const call = (input, tool = prefix + 'browser_act') => JSON.stringify({ type: 'item.completed', item: {
  type: 'mcp_tool_call', tool, arguments: input, result: { content: [] } } });
const drag = call({ code: 'let app = await cua.getApp("Fixture"); await app.drag({})' }, prefix + 'js');
const audit = (fn, input, tool) => fn(drag + '\n' + call(input, tool));
const accepted = fn => {
  for (const ms of [undefined, 0, 10, -1, 'any']) assert.deepEqual(audit(fn, { steps: [{ do: 'wait', ...(ms === undefined ? {} : { ms }) }] }),
    { drag: true, replacement: false, complete: true });
};
const rejected = (fn, steps) => {
  const result = audit(fn, { steps });
  assert.ok(!result.complete || result.replacement, 'unproved browser steps must stay unknown or replacement');
};
test('gint20 f: only a nonempty Sleight wait-only browser call is harmless', { skip }, () => {
  accepted(dragMethodAudit);
  for (const steps of [[], [{ do: 'wait' }, { do: 'type', text: 'x' }], [{ do: 'wait', text: 'x' }],
    [{ do: 'wait', action: 'type' }], [null], ['wait']]) rejected(dragMethodAudit, steps);
  assert.equal(audit(dragMethodAudit, { steps: [{ do: 'wait' }] }, 'mcp__other__browser_act').complete, false);
  assert.equal(audit(dragMethodAudit, { code: 'await app.typeText("x")', steps: [{ do: 'wait' }] }).replacement, true);
  for (const extra of [{ tab: 42 }, { tab: 'invalid-tab' }, { action: 'read' }, { keys: 'cmd+v' }, { observe: false }, { code: 'const done = true' }])
    assert.equal(audit(dragMethodAudit, { steps: [{ do: 'wait' }], ...extra }).complete, false);
});
test('gint20 f: the saved gxd5b r1 method projection audits complete', { skip }, () => {
  // gxd5b-live-textedit-window-drag-r1-covered, native-haiku ... G-r1:
  // 39 tool requests/results, including browser_act steps:[{do:"wait",ms:0}].
  // Document results are removed; only relay opened-handle notices are retained.
  const transcript = readFileSync(new URL('./fixtures/gint20-gxd5b-drag-method.jsonl', import.meta.url), 'utf8');
  assert.deepEqual(dragMethodAudit(transcript), { drag: true, replacement: false, complete: true });
});
test('gint20 f: wait audit source mutants fail the corresponding oracle', { skip }, async t => {
  const source = readFileSync(url, 'utf8').replace('createRequire(import.meta.url)', `createRequire(${JSON.stringify(url.href)})`);
  for (const [name, from, to, oracle] of [
    ['no-wait', "const waitOnly = sleight && tool === 'browser_act'", "const waitOnly = false && sleight && tool === 'browser_act'", accepted],
    ['mixed-wait-type', 'input.steps.every(step =>', 'input.steps.some(step =>', fn => rejected(fn, [{ do: 'wait' }, { do: 'type', text: 'x' }])],
    ['extra-envelope-key', "Object.keys(input).some(key => key !== 'steps' && key !== 'tab')", 'false', fn =>
      assert.equal(audit(fn, { steps: [{ do: 'wait' }], action: 'read' }).complete, false)],
    ['extra-key', "Object.keys(step).every(key => key === 'do' || key === 'ms')", 'true', fn => rejected(fn, [{ do: 'wait', text: 'x' }])],
  ]) await t.test(name, async () => {
    assert.equal(source.split(from).length, 2, name);
    const mutant = await import('data:text/javascript;base64,' + Buffer.from(source.replace(from, to) + '\n// ' + name).toString('base64'));
    assert.throws(() => oracle(mutant.dragMethodAudit), assert.AssertionError);
    t.diagnostic(`mutant=${name} killed`);
  });
});
