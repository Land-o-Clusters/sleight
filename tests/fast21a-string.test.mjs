import nodeTest from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import assert from 'node:assert/strict';
import { MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { fixture, text } from './fixtures/grf1-runtime.mjs';

const test = (name, body) => nodeTest(name, { skip: replWorkerSkip }, body);

test('AB20 mdn r2 #3 filters the returned string without printing the whole read', async t => {
  const f = await fixture(t, { app: 'Safari', title: '418', bundleId: 'com.apple.Safari',
    treeText: 'Window: "418", App: Safari.\n0 standard window 418\n\t1 text (collapsed) 418 I\'m a teapot\n\t2 button Unrelated' });
  const original = text(await f.js('const s = await app.getAXState(); s.state.title;'));
  assert.match(original, /TypeError/);
  const answer = text(await f.js('const body = await app.getAXState({emit:false}); body.split("\\n").filter(t => /teapot|418/.test(t));'));
  t.diagnostic(Buffer.byteLength(MAC_REPL_DOCS) + ' bytes, ' + MAC_REPL_DOCS.split('\n')[4] + '\n' + answer);
  assert.match(answer, /418 I'm a teapot/);
  assert.doesNotMatch(answer, /Unrelated/);
  assert.match(MAC_REPL_DOCS, /getAXState.*string/);
});

test('emit:false still prints a last expression, so bind the AX string', async t => {
  const f = await fixture(t, { app: 'Safari', title: 'Read', bundleId: 'com.apple.Safari',
    treeText: 'Window: "Read", App: Safari.\n0 standard window Read\n\t1 text (collapsed) Last result' });
  assert.match(text(await f.js('await app.getAXState({emit:false})')), /Last result/);
  assert.match(MAC_REPL_DOCS, /const s = await app\.getAXState\(\{emit:false\}\).*string.*Last expression prints/);
});
