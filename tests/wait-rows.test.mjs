import test from 'node:test';
import assert from 'node:assert/strict';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';

const options = { skip: replWorkerSkip };
async function form(t) {
  let reads = 0, shifted = false, step = 1, advance = false;
  const sent = [];
  const f = await parityRuntime(t, {
    nativeRequest(method, params, window) {
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState') {
        const rows = ['text Contact', 'text field (settable) Name', 'text field (settable) Email',
          'text field (settable) Phone', 'button Preview', 'button Next'];
        if (shifted) rows.unshift('text Address required');
        const result = { window, readId: ++reads, truncated: false, settled: true,
          rowKeys: [shifted ? [1,2,9,3,4,5,6,7,8] : [1,2,3,4,5,6,7,8]],
          text: 'Window: "' + window.title + '", App: TextEdit.\n0 standard window ' + window.title +
            '\n\t1 web area Description: Form, URL: https://example.org/#step-' + step +
            rows.map((body, i) => '\n\t\t' + (i + 2) + ' ' + body).join('') };
        if (advance) { advance = false; change(false); }
        return result;
      }
      if (method === 'setValue' && params.focusClick === 1)
        return { window, delivery: 'not-sent', retry: 'safe', personTookOver: false, settled: false, reason: 'focus-click' };
      if (['click', 'setValue'].includes(method)) {
        sent.push([method, params.args[0]]);
        return { window, delivery: 'sent-unverified', retry: 'read-first' };
      }
    },
  });
  const js = async code => {
    const { result } = await f.call('js', { code });
    assert.ok(!result.isError, plain(result));
    return plain(result);
  };
  assert.match(await js('let app = await cua.getApp("TextEdit"); await app.getAXState({disableDiffing:true});'), /6 button Preview/);
  function change(insert = true, navigate = true) {
    shifted = insert;
    if (!navigate) return;
    step++;
    f.patch({ title: 'Edited ' + step });
  }
  return { js, sent, reads: () => reads, change, afterNextRead() { advance = true; } };
}

// Address required gets 8. Email, Preview and Next keep 4, 6 and 7 at native 5, 7 and 8.
for (const target of ['{label:"Email"}', 'hit[0]', '4']) {
  test('after a wait the focus click and write both go to the new Email row via ' + target, options, async t => {
    const f = await form(t);
    f.change();
    const reply = await f.js('const hit = await app.waitFor({label:"Email"},0); await app.setValue(' + target + ', "x");');
    assert.deepEqual(f.sent, [['click', 5], ['setValue', 5]], reply);
  });
}

test('a new window title and page address keep the current number and the handle without ID usable', options, async t => {
  const f = await form(t);
  f.afterNextRead();
  const reply = await f.js('const next = await app.find({label:"Next"}); await app.waitFor("Contact",0); await app.click(7); await app.click(next);');
  assert.match(reply, /Edited 2/);
  assert.match(reply, /#step-2/);
  assert.deepEqual(f.sent, [['click', 7], ['click', 7]], reply);
});

for (const emit of [true, false]) {
  test('a number from a fresh ' + (emit ? 'in-cell' : 'partially printed') + ' read survives an unchanged wait', options, async t => {
    const f = await form(t);
    f.change();
    const read = 'const s = await app.getAXState({emit:' + emit + '}); const n = Number(s.match(/(\\d+) button Preview/)[1]);';
    if (!emit) assert.match(await f.js(read + 'nodeRepl.write("Preview " + n);'), /Preview 6/);
    const reply = await f.js((emit ? read : '') + 'await app.waitFor("Missing",0); await app.click(n);');
    assert.deepEqual(f.sent, [['click', 7]], reply);
  });
}

for (const call of ['waitFor("required",0)', 'waitFor("Missing",0)', 'waitFor({url:"https://example.org/missing"},0)',
  'find({label:"Missing"})', 'findAll({label:"Missing"})']) {
  test(call + ' shows changed numbers and a miss adds nothing for unchanged rows', options, async t => {
    const f = await form(t);
    f.change(true, false);
    const before = f.reads(), code = 'await app.' + call + ';';
    const reply = await f.js(code);
    assert.match(reply, /6 button Preview/);
    if (call.includes('Missing') || call.includes('missing')) {
      assert.equal(f.reads() - before, 1);
      const unchanged = (await f.js(code)).replace(/after \d+ ms/, 'after N ms');
      assert.equal(unchanged, call.startsWith('find') ? 'null' : call.includes('url:') ?
        'waitFor -> not arrived after N ms (the page shows another address)\nnull' : 'waitFor -> no match after N ms\nnull');
    }
    await f.js('await app.click(6);');
    assert.deepEqual(f.sent, [['click', 7]]);
  });
}

test('a successful fallback find cannot hide new numbers after a timeout', options, async t => {
  const f = await form(t);
  f.change(true, false);
  const before = f.reads();
  const reply = await f.js('await app.waitFor("Missing",0); const next = await app.find({label:"Next"});');
  assert.match(reply, /waitFor -> no match/);
  assert.match(reply, /find -> 1 match/);
  assert.match(reply, /6 button Preview/);
  assert.match(reply, /7 button Next/);
  assert.equal(f.reads() - before, 2);
  await f.js('await app.click(6);');
  assert.deepEqual(f.sent, [['click', 7]]);
});

test('a matching find stays brief and a later miss compares against the last displayed read', options, async t => {
  const f = await form(t);
  f.change(true, false);
  const match = await f.js('const button = await app.find({label:"Next"});');
  assert.match(match, /find -> 1 match/);
  assert.doesNotMatch(match, /Address required|Preview/);
  assert.match(await f.js('await app.findAll({label:"Missing"});'), /6 button Preview/);
});
