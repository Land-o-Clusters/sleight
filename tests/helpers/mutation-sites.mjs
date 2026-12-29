import assert from 'node:assert/strict';
import { parse, visit } from '../../scripts/lib/lane-source.mjs';

function one(nodes, matches, label) {
  const hits = nodes.filter(matches);
  assert.equal(hits.length, 1, 'expected one ' + label);
  return hits[0];
}

function declaration(root, name) {
  const functions = [];
  visit(root, node => {
    if (node.type === 'FunctionDeclaration') functions.push(node);
  });
  return one(functions, node => node.id?.name === name, 'function ' + name);
}

function edit(source, start, end, replacement) {
  const result = source.slice(0, start) + replacement + source.slice(end);
  assert.notEqual(result, source, 'mutation must change the source');
  parse(result, 'mutant');
  return result;
}

export function plantRecoveryRead(source, name, expression) {
  const { body } = declaration(parse(source, name), name);
  return edit(source, body.start + 1, body.start + 1, ' ' + expression + ';');
}

export function addInputAwait(source) {
  const send = declaration(parse(source, 'driver client'), 'send');
  const statements = send.body.body;
  const turn = one(statements.flatMap(row => row.declarations ?? []),
    node => node.id.name === 'geometryTurn', 'geometry admission');
  const begin = turn.init.consequent?.callee;
  assert.equal(begin?.object?.property?.name, 'geometryWire');
  assert.equal(begin.property.name, 'begin');
  const boundary = one(statements, node => node.type === 'IfStatement' && node.test.name === 'geometryTurn',
    'geometry turn binding');
  assert.ok(turn.end <= boundary.start);
  const prefix = source.slice(send.start, boundary.end);
  return edit(source, send.start, boundary.end,
    (send.async ? '' : 'async ') + prefix + '\n    if (observeGeometry) await Promise.resolve();');
}

function commitStatements(source) {
  const state = declaration(parse(source, 'read state'), 'createMacReadState');
  const display = declaration(state.body, 'prepareDisplay');
  const result = one(display.body.body, node => node.type === 'ReturnStatement' &&
    node.argument?.type === 'ObjectExpression', 'display receipt');
  const commit = one(result.argument.properties, node => node.method && node.key.name === 'commit', 'receipt commit');
  return commit.value.body.body;
}

export function dropFailedWrite(source) {
  const branch = one(commitStatements(source), node => node.type === 'IfStatement' && node.test.name === 'error',
    'failed write branch');
  assert.equal(branch.consequent.body.at(-1).type, 'ReturnStatement');
  return edit(source, branch.start, branch.end, '');
}

// Remove the overlapping numbered-action guard in both arms of the hidden
// observation check. The selector guard also reads record.undelivered.
export function dropWorkerCopyGuard(source) {
  const state = declaration(parse(source, 'read state'), 'createMacReadState');
  const current = declaration(state.body, 'assertCurrent');
  const branches = [];
  visit(current.body, node => {
    if (node.type === 'IfStatement' && node.test.object?.name === 'record' &&
        node.test.property?.name === 'undelivered') branches.push(node);
  });
  const branch = one(branches, () => true, 'numbered worker copy guard');
  const call = branch.consequent.expression;
  assert.equal(call?.callee?.name, 'stale');
  assert.equal(call.arguments[1]?.value, 'worker-copy');
  return edit(source, branch.start, branch.end, '');
}

export function grantHiddenNumbers(source) {
  const delivery = one(commitStatements(source), node => node.type === 'ExpressionStatement' &&
    node.expression.callee?.name === 'endCell', 'endCell call');
  const [content] = delivery.expression.arguments;
  assert.equal(content?.name, 'deliveryContent');
  return edit(source, content.start, content.end,
    "snapshots.filter(canDeliver).map(row => ({ type: 'text', text: row.text }))");
}
