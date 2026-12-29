import assert from 'node:assert/strict';
import test from 'node:test';
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';
import { plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const skip = { skip: replWorkerSkip };
const blank = { windowId: '344625', title: '' }, named = { windowId: '344884', title: 'Table' };
const read = 'await doc.getAXStateAndScreenshot();';
async function replay(t) {
  const requests = [];
  let lists;
  const driver = { async close() {}, async restart() {}, async ping() {}, async request(method, params) {
    requests.push(method);
    const window = { windowId: params.selector?.windowId ?? params.windowId ?? '101', pid: 10, processStart: '10.1',
      bundleId: 'org.test.editor', app: 'Editor', title: 'Draft', identityVerified: true };
    const openDialogs = lists?.shift();
    if (openDialogs === 'stop') throw Object.assign(Error('USER_STOPPED'), { code: 'USER_STOPPED' });
    if (openDialogs === 'closed') return { closedLastWindow: true };
    return { window, ...openDialogs && { openDialogs },
      ...['click', 'pressKey'].includes(method) ? { delivery: 'sent-unverified' }
        : { readId: requests.length, text: 'Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 button OK' },
      ...method === 'getAXStateAndScreenshot' && { screenshot: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } } };
  } };
  const repl = createMacReplClient({ platform: 'darwin', driver, admit: async () => true });
  t.after(() => repl.close());
  const run = async (code, ...signals) => {
    requests.length = 0; lists = [...signals];
    const result = await repl.execute({ code });
    assert.equal(result.isError, false, plain(result));
    assert.equal(requests.length, signals.length, requests.join(','));
    return plain(result).split('\n').filter(line => /dialog \(id |window closed/i.test(line));
  };
  await run('var doc = await cua.getApp("Editor");', undefined);
  run.failure = async (code, timeout_ms, ...signals) => {
    requests.length = 0; lists = signals;
    const result = await repl.execute({ code, timeout_ms });
    assert.equal(result.isError, true, plain(result));
    assert.equal(requests[0], 'click');
    return plain(result);
  };
  return run;
}

// ca7871466b4d, brief r2 and memo r3. Replay the action ledger. The probe supplied
// the native list transitions that the text trace omits.
for (const [dialog, point, key, tab] of [[blank, '[500,250]', 'End', '[96,52]'], [{ ...named, title: '' }, '[320,255]', 'Cmd+End', '95']]) {
  test('Return in the same call removes stale advice for ' + dialog.windowId, skip, async t => {
    const run = await replay(t);
    const out = await run(`await doc.click(${point}); await doc.pressKey("${key}"); await doc.pressKey("Return"); await doc.click(${tab}); ` + read,
      [dialog], [dialog], [], [], []);
    assert.deepEqual(out, [`Dialog (id ${dialog.windowId}) with no title is no longer in the on-screen list. An input in this call may have answered it. Don't open that id. Check the app's window and go on.`]);
  });
}
test('first visible at the combined read, then absent in a later call', skip, async t => {
  const run = await replay(t);
  const open = await run('await doc.click(204); ' + read, undefined, [blank]);
  assert.deepEqual(open, ['This app showed a dialog (id 344625) with no title. Its parent is unknown. It may block input to window 101. To read its message and numbered buttons without answering, run await cua.getApp({ windowId: "344625" }).']);
  assert.deepEqual(await run('await doc.pressKey("Return"); ' + read, [], []),
    ["Dialog (id 344625) with no title is no longer in the on-screen list. An input in this call may have answered it. Don't open that id. Check the app's window and go on."]);
});
test('a person closes one of two dialogs while reading, no inferred input', skip, async t => {
  const run = await replay(t);
  const lines = await run(read + read, [named, blank], [blank]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Dialog \(id 344884\) with title "Table" is no longer in the on-screen list\. Don't open that id\.$/);
  assert.match(lines[1], /dialog \(id 344625\).*getApp/);
});
test('a missing list leaves the open notice intact and unique', skip, async t => {
  const run = await replay(t);
  const out = await run(read + read, [blank], undefined);
  assert.equal(out.length, 1);
  assert.match(out[0], /dialog \(id 344625\).*getApp/);
  assert.deepEqual(await run(read, [blank]), []);
});
test('an explicit dialog read and dismissal get just the existing close notice', skip, async t => {
  const run = await replay(t);
  const out = await run(read + 'var d = await cua.getApp({windowId:"344625"}); await d.click(1);', [blank], [blank], [], 'closed');
  assert.deepEqual(out, ['sleight: window closed.']);
});
for (const stop of [true, false]) test('dialog survives ' + (stop ? 'Stop' : 'a cell error') + ' after input', skip, async t => {
  const run = await replay(t);
  const text = await run.failure('await doc.click(1); ' + (stop ? read : 'throw Error("after click")'), 3000,
    [blank], stop ? 'stop' : [blank]);
  assert.match(text, stop ? /USER_STOPPED/ : /after click/);
  assert.match(text, /dialog \(id 344625\).*getApp/);
});
test('timeout drops worker output but an unreported dialog is still news on the next read', skip, async t => {
  const run = await replay(t);
  const text = await run.failure('await doc.click(1); await new Promise(() => {});', 350, [blank]);
  assert.match(text, /REPL_TIMEOUT/);
  assert.doesNotMatch(text, /dialog \(id/);
  assert.match((await run(read, [blank])).join(''), /dialog \(id 344625\).*getApp/);
});

test('hidden or on another Space, then visible again', skip, async t => {
  const run = await replay(t);
  const first = await run(read, [blank]);
  assert.match(first.join(''), /dialog \(id 344625\).*getApp/);
  assert.deepEqual(await run(read, []), ["Dialog (id 344625) with no title is no longer in the on-screen list. Don't open that id."]);
  assert.deepEqual(await run(read, [blank]), first);
});
test('a full cell cannot silently consume the open notice', skip, async t => {
  const run = await replay(t);
  const text = await run.failure('await doc.click(1); for (let i = 0; i < 1024; i++) nodeRepl.write("x");', 3000, [blank], [blank]);
  assert.match(text, /REPL_OUTPUT_LIMIT/);
  const next = await run(read, [blank]);
  assert.equal((text + next.join('')).match(/dialog \(id 344625\).*getApp/g)?.length, 1);
});
test('quiet acquisition and a definite close leave no stale notice on the document', skip, async t => {
  const run = await replay(t);
  const out = await run(read + 'var d = await cua.getApp({windowId:"344625"}, {emit:false}); await d.click(1);', [blank], [blank], undefined, 'closed');
  assert.deepEqual(out, ['sleight: window closed.']);
  assert.deepEqual(await run(read, []), []);
});
