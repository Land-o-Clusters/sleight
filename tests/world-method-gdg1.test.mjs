import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { packageSkip } from './requirements.mjs';

const skip = packageSkip('typescript');
const url = new URL('../bench/world/method-check.mjs', import.meta.url);
const { dragMethodAudit } = skip ? {} : await import(url.href);
const prefix = 'mcp__plugin_sleight_computer__';
const unavailable = 'Turbo is unavailable for this turn. Use the engine browser path.';
const currentUnavailable = 'Turbo is unavailable for this turn. Use the engine browser path instead of browser_* tools. With js: let app = await cua.getApp("<browser>")';
const call = (code, { tool = prefix + 'js', input = { code }, content, failed = false, codex = false } = {}) => codex
  ? JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', tool, arguments: input,
    result: { isError: failed, content } } })
  : [{ message: { content: [{ type: 'tool_use', id: 'gdg1', name: tool, input }] } },
    { message: { content: [{ type: 'tool_result', tool_use_id: 'gdg1', is_error: failed, content }] } }].map(JSON.stringify).join('\n');
const drag = call('let app = await cua.getApp("Fixture"); await app.drag({})');
const audit = (fn, transcript) => fn(drag + '\n' + transcript);
const complete = (fn, transcript) => assert.deepEqual(audit(fn, transcript), { drag: true, replacement: false, complete: true });
const incomplete = (fn, transcript) => assert.equal(audit(fn, transcript).complete, false);
const replacement = (fn, code) => assert.equal(audit(fn, call(code)).replacement, true);

// Recorded shape: gint17-live-textedit-window-drag-r{1,2}, browser_read was refused by the worker.
const refused = (options = {}) => call('', { tool: prefix + 'browser_read', input: {}, content: unavailable, failed: true, ...options });
for (const codex of [false, true]) test(`gdg1 exact Turbo refusal, both transcript formats (${codex})`, { skip }, () => {
  complete(dragMethodAudit, refused({ codex }));
  complete(dragMethodAudit, refused({ codex, content: currentUnavailable }));
  complete(dragMethodAudit, refused({ codex, content: [{ type: 'text', text: currentUnavailable }] }));
  incomplete(dragMethodAudit, refused({ codex, content: 'partial input\n' + currentUnavailable }));
  incomplete(dragMethodAudit, refused({ codex, content: currentUnavailable, failed: false }));
  for (const tool of ['browser_act', 'browser_fill', 'browser_open', 'browser_tabs']) {
    incomplete(dragMethodAudit, refused({ tool: prefix + tool, codex }));
    incomplete(dragMethodAudit, refused({ tool: prefix + tool, codex, content: currentUnavailable }));
  }
  // worker.mjs failure() can follow runtime.call or an operation rejection after
  // input began. This is the reviewer's failed browser_fill type-call shape.
  for (const tool of ['browser_fill', 'browser_act']) {
    const result = audit(dragMethodAudit, refused({ tool: prefix + tool,
      input: { action: 'type', text: 'hi' }, codex }));
    assert.deepEqual(result, { drag: true, replacement: true, complete: true });
  }
  for (const options of [{ failed: false }, { tool: 'mcp__other__browser_read' },
    { content: 'partial input\n' + unavailable }, { content: unavailable + ' extra' },
    { content: [{ type: 'text', text: unavailable }, { type: 'text', text: 'partial input' }] }]) {
    incomplete(dragMethodAudit, refused({ ...options, codex }));
  }
  complete(dragMethodAudit, refused({ content: [{ type: 'text', text: unavailable }], codex }));
  // A tool that executed cannot forge this refusal to hide its code or typing action.
  replacement(dragMethodAudit, 'await app.typeText("x")');
  assert.equal(audit(dragMethodAudit, call('await app.paste("x")', { content: unavailable })).replacement, true);
  assert.equal(audit(dragMethodAudit, refused({ failed: false, input: { action: 'type' }, codex })).replacement, true);
});

const continuations = [
  'await cua.getApp({ title: "Target.txt" }).catch(e => String(e))',
  'await app.getAXState().then(s => String(s))',
  'await app.getAXState().then(s => s).catch(e => String(e))',
];
for (const code of continuations) test(`gdg1 known continuation is read-only: ${code}`, { skip }, () => complete(dragMethodAudit, call(code)));
for (const method of ['keys', 'values', 'entries']) test(`gdg1 Object.${method} reads`, { skip }, () => {
  complete(dragMethodAudit, call(`Object.${method}(app || {})`));
  replacement(dragMethodAudit, `Object.${method}({ value: app.typeText("x") })`);
});
for (const code of ['await app.getAXState().catch(() => app.typeText("x"))',
  'await app.getAXState().then(() => app.paste("x"))',
  'await app.getAXState().then(() => app.pressKey("super+v"))',
  'await app.getAXState().catch(() => { app.typeText("x"); })']) {
  test(`gdg1 continuation visits writer: ${code}`, { skip }, () => replacement(dragMethodAudit, code));
}
for (const code of ['unknown().catch(e => String(e))', 'promise.then(s => s)',
  'app.getAXState().then(app.paste)', 'app.getAXState().catch(callback)',
  'const undefined = app.paste; app.getAXState().then(undefined)',
  'Object.assign(app, { value: "x" })', 'app.value = "x"', 'app.value++', 'delete app.value',
  'app.getAXState().catch(() => { app.value = "x"; })']) {
  test(`gdg1 mutations and unknown chains stay incomplete: ${code}`, { skip }, () => incomplete(dragMethodAudit, call(code)));
}

test('gdg1 audit mutants fail the corresponding behavioral assertion', { skip }, async t => {
  const source = readFileSync(url, 'utf8').replace('createRequire(import.meta.url)', `createRequire(${JSON.stringify(url.href)})`);
  const mutations = [
    ['write-refusal', "tool === 'browser_read'", "['browser_read', 'browser_act', 'browser_fill', 'browser_open', 'browser_tabs'].includes(tool)", fn => {
      incomplete(fn, refused({ tool: prefix + 'browser_fill' }));
      assert.equal(audit(fn, refused({ tool: prefix + 'browser_fill', input: { action: 'type', text: 'hi' } })).replacement, true);
    }],
    ['no-refusal', "return text === 'Turbo is unavailable for this turn. Use the engine browser path.';", 'return false;', fn => complete(fn, refused())],
    ['successful-forgery', 'if (success || !name.startsWith(sleightPrefix))', 'if (!name.startsWith(sleightPrefix))', fn => incomplete(fn, refused({ failed: false }))],
    ['loose-refusal', "text === 'Turbo is unavailable for this turn. Use the engine browser path.'", "text.includes('Turbo is unavailable for this turn')", fn => incomplete(fn, refused({ content: 'partial input\n' + unavailable }))],
    ['foreign-refusal', 'refusedBeforeExecution(name, success, content)', "refusedBeforeExecution(sleightPrefix + name.split('__').at(-1), success, content)", fn => incomplete(fn, refused({ tool: 'mcp__other__browser_read' }))],
    ...['catch', 'then'].map(method => [`no-${method}`, "['catch', 'then'].includes(method)", `['${method === 'catch' ? 'then' : 'catch'}'].includes(method)`, fn => complete(fn, call(`await app.getAXState().${method}(s => String(s))`))]),
    ...['keys', 'values', 'entries'].map(method => [`no-Object-${method}`, "['keys', 'values', 'entries'].includes(method)", JSON.stringify(['keys', 'values', 'entries'].filter(m => m !== method)) + '.includes(method)', fn => complete(fn, call(`Object.${method}(app)`))]),
    ['skip-type-callback', 'ts.forEachChild(node, child => { visit(child,', 'ts.forEachChild(node, child => { if (ts.isFunctionLike(child)) return; visit(child,', fn => replacement(fn, 'app.getAXState().catch(() => app.typeText("x"))')],
    ['skip-paste-callback', 'ts.forEachChild(node, child => { visit(child,', 'ts.forEachChild(node, child => { if (ts.isFunctionLike(child)) return; visit(child,', fn => replacement(fn, 'app.getAXState().then(() => app.paste("x"))')],
    ['Object-assign', "return ['keys', 'values', 'entries'].includes(method);", 'return true;', fn => incomplete(fn, call('Object.assign(app, {value: "x"})'))],
    ['unknown-callback', 'node.arguments.every(arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) || literal(arg))', 'true', fn => incomplete(fn, call('app.getAXState().then(app.paste)'))],
    ['shadowed-undefined', 'node.arguments.every(arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) || literal(arg))', 'node.arguments.every(arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) || literal(arg) || ts.isIdentifier(arg) && arg.text === "undefined")', fn => incomplete(fn, call('const undefined = app.paste; app.getAXState().then(undefined)'))],
    ['property-write', "incomplete('property-assignment', node, file);", 'void 0;', fn => incomplete(fn, call('app.value = "x"'))],
  ];
  for (const [name, from, to, check] of mutations) await t.test(name, async () => {
    assert.ok(source.includes(from), name);
    // Replace only the call site for provenance, keeping the declaration valid.
    const changed = name === 'foreign-refusal' ? source.replace('if (' + from + ')', 'if (' + to + ')') : source.replaceAll(from, to);
    const mutant = await import('data:text/javascript;base64,' + Buffer.from(changed + `\n// ${name}`).toString('base64'));
    assert.throws(() => check(mutant.dragMethodAudit), { name: 'AssertionError' });
  });
});
