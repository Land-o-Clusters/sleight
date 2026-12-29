import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crossWindowMoveReceipt } from '../plugins/sleight/lib/mac-driver/cross-window-text-move.mjs';
import { localToolDefinitions } from '../plugins/sleight/lib/launch.mjs';

const recording = JSON.parse(readFileSync(new URL('./fixtures/gxd5-recording.json', import.meta.url)));
function sourceOrder(text) {
  assert.match(text, /Select text in (?:window )?A first[.;] (?:then )?(?:call )?drag/i);
  assert.match(text, /(?:do not|don't) select (?:window )?B (?:first|afterward|between)/i);
}
test('GXD5 source-focus refusal gives the recorded failed order and its recovery', async () => {
  // gint18 r1 transcript 25,33,61: selectText(A), select_window(B), drag.
  // GXW1 pairs the focus-in-b schedule with the real client and native helper.
  const a = recording.windows.Source.window, b = recording.windows.Target.window;
  const failure = recording.sourceFocusRefusal.result;
  assert.equal(failure.reason, 'source-focus');
  const receipt = crossWindowMoveReceipt(failure, a.windowId, b.windowId);
  assert.equal(receipt.textChanged, false); assert.equal(receipt.outcome, 'nothing changed');
  sourceOrder(receipt.error);
  const url = new URL('../plugins/sleight/lib/mac-driver/cross-window-text-move.mjs', import.meta.url);
  const source = readFileSync(url, 'utf8');
  const order = 'Select text in window A first; then call drag. Do not select B afterward.';
  assert.ok(source.includes(order), 'production advice mutant anchor');
  const broken = source.replace(order, 'Select text in window A first.')
    .replace("'./errors.mjs'", JSON.stringify(new URL('./errors.mjs', url).href))
    .replace("'./number-drag.mjs'", JSON.stringify(new URL('./number-drag.mjs', url).href));
  const mutated = await import('data:text/javascript,' + encodeURIComponent(broken));
  assert.throws(() => sourceOrder(mutated.crossWindowMoveReceipt(failure, a.windowId, b.windowId).error), { code: 'ERR_ASSERTION' });
});
// window-drag, 2026-12-24: select_window on B, then drag. Native stopped before any write and sent no outcome, and the
// reply said "unverified" and textChanged: true, 3 of 3 times.
test('a native refusal before any write says nothing changed and names the order that works', () => {
  const native = { ok: false, path: 'accessibility', windowId: '1', toWindowId: '2', deliveryVerified: false, code: 'ACTION_UNSUPPORTED',
    error: 'Text move stopped after 0 edits.', edits: 0, textChanged: false, reason: 'source-focus' };
  const receipt = crossWindowMoveReceipt(native, '1', '2');
  assert.deepEqual([receipt.outcome, receipt.textChanged, receipt.reason], ['nothing changed', false, 'source-focus']);
  sourceOrder(receipt.error); assert.doesNotMatch(receipt.error, /Cmd\+Z/);
  const attempted = crossWindowMoveReceipt({ ...native, edits: 1, textChanged: true, reason: undefined }, '1', '2');
  assert.deepEqual([attempted.outcome, attempted.textChanged], ['unverified', true]);
  assert.match(attempted.error, /Cmd\+Z/);
});
function descriptionOrder(text) {
  assert.doesNotMatch(text, /select_window/, 'drag description must not suggest selecting a window after reading it');
  const acquired = text.indexOf('Acquire A and B');
  const selected = text.indexOf('Then select text in A, then call drag.');
  assert.ok(acquired >= 0 && selected > acquired, text);
  assert.match(text, /Do not select B afterward\./);
}
async function definitionsWith(source) {
  const url = new URL('../plugins/sleight/lib/tool-definitions.mjs', import.meta.url);
  source = source.replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) => `from '${new URL(path, url).href}'`)
    .replaceAll('import.meta.url', JSON.stringify(url.href));
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}
test('GXD5b default and lean production drag descriptions acquire before selecting text', async () => {
  for (const SLEIGHT_PROMPT of [undefined, 'lean']) {
    const text = localToolDefinitions({ SLEIGHT_PROMPT }).find(tool => tool.name === 'drag').description;
    descriptionOrder(text);
  }
});
test('GXD5b order assertions reject mutants loaded from the production tool definitions', async () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/tool-definitions.mjs', import.meta.url), 'utf8');
  for (const [before, after] of [
    ['Then select text in A, then call drag.', 'Select text in A first; drag.'],
    ['Acquire A and B', 'Choose windows'],
    ['Acquire A and B', 'Acquire A and B or select_window'],
  ]) {
    assert.ok(source.includes(before), 'production tool definitions mutation anchor');
    const broken = await definitionsWith(source.replaceAll(before, after));
    for (const SLEIGHT_PROMPT of [undefined, 'lean'])
      assert.throws(() => descriptionOrder(broken.localToolDefinitions({ SLEIGHT_PROMPT }).find(tool => tool.name === 'drag').description),
        { code: 'ERR_ASSERTION' });
  }
});
