import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { finalExpression, noOutputNotice } from '../plugins/sleight/lib/no-output.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';

const empty = [{ type: 'text', text: 'JavaScript code completed with no output.' }];

test('finds a final bare expression across comments, strings and ASI', () => {
  for (const [code, expected] of [
    ['let result = 1; result; // end', 'result'],
    ['const value = "a; b";\nvalue + "!";', 'value + "!"'],
    ['const x = 2\nx\n + 3', 'x\n + 3'],
    ['let url="x"; `URL: ${url}`;', '`URL: ${url}`'],
    ['const rx = /[;{}]/;\nrx.source;', 'rx.source'],
  ]) assert.equal(finalExpression(code)?.expression, expected, code);
});

test('declarations, blocks, output calls and actions do not get a bare-value notice', () => {
  for (const code of ['const x = 2;', 'function x() {}', 'class X {}',
    'if (ok) { value; }', 'nodeRepl.write(value);', 'console.log(value);',
    'await tab.click(1);', 'await app.pressKey(null, "Enter");',
    'const x = "unterminated', '"use strict";', '// comment\n"use strict";',
    '// comment\nconsole.log(value);', '// comment\n{value: 1}']) {
    assert.equal(noOutputNotice(code, empty), undefined, code);
  }
});

test('the notice explains a successful empty result without claiming action success', () => {
  const note = noOutputNotice('submissionId || "Checking page...";', empty);
  assert.match(note, /call ran|call completed/);
  assert.match(note, /kernel/);
  assert.match(note, /nodeRepl\.write/);
  assert.doesNotMatch(note, /submitted|action succeeded/);
});

test('real output, images and error-shaped text do not get an empty-result notice', () => {
  for (const content of [[], [{ type: 'text', text: 'value' }],
    [...empty, { type: 'image', data: 'AA==', mimeType: 'image/png' }],
    [{ type: 'text', text: 'Error: completed with no output' }]]) {
    assert.equal(noOutputNotice('value;', content), undefined);
  }
});

test('non-native final expressions keep the no-output notice', () => {
  for (const code of ['const d = "rows"; d.split("\\n").join("\\n");',
    'const d = await source.read(); d.filter(row => row.visible);']) {
    assert.match(noOutputNotice(code, empty), /nodeRepl\.write/);
  }
});

test('recorded empty results have reproducible hint coverage', () => {
  const rows = JSON.parse(readFileSync(new URL('fixtures/no-output-haiku.json', import.meta.url)));
  assert.equal(rows.length, 34);
  assert.equal(rows.filter(row => noOutputNotice(row.code, empty)).length, 23);
});

function relayResult(t, code, result) {
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const sent = [], received = [];
  serverIn.on('data', b => sent.push(...b.toString().trim().split('\n').map(JSON.parse)));
  clientOut.on('data', b => received.push(...b.toString().trim().split('\n').map(JSON.parse)));
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false });
  t.after(() => { relay.dispose(); for (const stream of [clientIn, clientOut, serverIn, serverOut]) stream.destroy(); });
  clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result }) + '\n');
  return { sent: sent.find(m => m.id === 1), received: received.find(m => m.id === 1) };
}

test('relay appends the hint only to a successful empty result', t => {
  const out = relayResult(t, 'let result=1; result;', { content: empty });
  assert.match(out.received.result.content.at(-1).text, /nodeRepl\.write/);
  const failed = relayResult(t, 'result;', { isError: true, content: empty });
  assert.equal(failed.received.result.content.length, 1);
});
