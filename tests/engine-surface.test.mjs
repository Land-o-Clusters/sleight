import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { engineSurface } from '../plugins/sleight/lib/mac-driver/engine-surface.mjs';
import { glideNumberDragInvocation } from '../plugins/sleight/lib/mac-driver/number-drag.mjs';
import { normalizeMacAction, validateMacAcquisition } from '../plugins/sleight/lib/repl/arguments.mjs';

import { runInNewContext } from 'node:vm';
import { recordSteps, replaySteps } from '../plugins/sleight/lib/replay.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';

const binding = { windowId: '11', app: 'Editor', bundleId: 'com.example.Editor', pid: 120,
  processStart: '100.25', title: 'Draft', identityVerified: true };
const snapshot = (readId, body) => ({ window: binding, readId, truncated: false,
  text: 'Window: "Draft", App: Editor.\n0 standard window Draft\n' + body });

test('an old exact line cannot switch groups when focus moves', () => {
  const reads = createMacReadState(), line = 'text field (focused, settable) Note';
  reads.read(snapshot(1, '\t1 group Public\n\t\t2 ' + line + '\n\t3 group Internal\n\t\t4 text field (settable) Note'));
  assert.throws(() => assertCurrent(reads, 'setValue', { ...binding, args: [{ line }, 'draft'] }), /2 elements with line/);
});

test('a drag cannot follow a line into a different parent at reacquisition', async () => {
  const reads = createMacReadState();
  const tree = group => '\t1 group ' + group + '\n\t\t2 button Source\n\t3 button Destination';
  reads.read(snapshot(1, tree('Internal')));
  const code = glideNumberDragInvocation({ app: 'Editor', from: { line: 'button Source' }, to: { line: 'button Destination' } }, [binding], reads);
  const cua = { getApp() {
    reads.read(snapshot(2, tree('Public')));
    return { drag(...input) { assertCurrent(reads, 'drag', { ...binding, args: normalizeMacAction('drag', input).args }); } };
  } };
  await assert.rejects(runInNewContext('(async () => { ' + code + ' })()', { cua }), /no element with line/);
});

test('portable tool drag resolves both lines after renumbering and stops on a duplicate', async () => {
  const window = { windowId: '11', app: 'Editor', bundleId: 'com.example.Editor', pid: 120,
    processStart: '100.25', title: 'Draft', identityVerified: true };
  const header = 'Window: "Draft", App: Editor.\n0 standard window Draft';
  const original = header + '\n\t1 button Source\n\t2 button Destination';
  const entries = [['js', { code: 'let app = await cua.getApp("Editor")' }], ['drag', { app: 'Editor', from: 1, to: 2 }]]
    .flatMap(([name, input], id) => [
      { message: { content: [{ type: 'tool_use', name: 'mcp__plugin_sleight_computer__' + name, id, input }] } },
      { message: { content: [{ type: 'tool_result', tool_use_id: id, content: original }] } },
    ]);
  const script = { sleightReplay: 1, ...recordSteps(entries) };
  assert.deepEqual(script.steps[1].positions, []);
  for (const duplicate of [false, true]) {
    const reads = createMacReadState(), calls = [];
    const text = header + '\n\t1 button Destination\n\t2 button Other\n\t3 button Source' + (duplicate ? '\n\t4 button Source' : '');
    const result = await replaySteps(script, { call: async (name, args) => {
      if (name === 'js') reads.read({ window, readId: 1, text, truncated: false });
      else {
        const code = glideNumberDragInvocation(args, [window], reads);
        const cua = { getApp() {
          // The generated cell acquires again. The map can change even between conversion and dispatch.
          reads.read({ window, readId: 2, text: header + '\n\t1 button Other\n\t2 button Source\n\t3 button Destination', truncated: false });
          return { drag(...input) {
            const params = { ...window, args: normalizeMacAction('drag', input).args };
            assertCurrent(reads, 'drag', params);
            calls.push(params.args);
          } };
        } };
        await runInNewContext('(async () => { ' + code + ' })()', { cua });
      }
      return { result: { content: [{ type: 'text', text }] } };
    } });
    if (duplicate) {
      assert.match(result.error, /2 elements with line/);
      assert.deepEqual(calls, []);
    } else {
      assert.equal(result.ok, true, result.error);
      assert.deepEqual(calls, [[2, 3]]);
    }
  }
});

test('slider strings use numbers only with a float slider row', () => {
  assert.deepEqual(engineSurface('setValue', [6, '37'], 'slider (settable, float) Alert volume, Value: 50'), [6, 37]);
  for (const line of [undefined, 'slider Alert volume, Value: 50', 'combo box (float) Time zone']) {
    assert.deepEqual(engineSurface('setValue', [6, '37'], line), [6, '37']);
  }
  for (const text of ['', '0x25', '1e999', 'NaN', ' 37 '])
    assert.deepEqual(engineSurface('setValue', [6, text], 'slider (float)'), [6, text]);
});

test('acquisition canonicalizes positive window numbers and keeps the app constraint', () => {
  assert.deepEqual(validateMacAcquisition([{ windowNumber: 11 }]), { windowId: '11' });
  assert.deepEqual(validateMacAcquisition([{ app: 'Safari', windowId: 11 }, { emit: false }]), { app: 'Safari', windowId: '11' });
  for (const selector of [{ windowId: 0 }, { windowNumber: 1.5 }, { app: 'Safari', windowId: 11, windowNumber: 11 },
    { app: ' ', windowId: 11 }, { windowId: 11, pid: 12 }])
    assert.throws(() => validateMacAcquisition([selector]), { code: 'SLEIGHT_API_MISUSE' });
});

test('modifier aliases preserve the native numbered Command-click route', () => {
  for (const options of [{ key: 'cmd' }, { key: 'command' }, { key: 'super' }, { modifiers: ['command'] }])
    assert.deepEqual(normalizeMacAction('click', [11, options]), { method: 'click', args: [11, { key: 'super' }] });
  for (const args of [[{ id: 'row' }, { key: 'cmd' }], [[2, 3], { key: 'cmd' }],
    [11, { key: 'super', clickCount: 2 }], [11, { modifiers: ['command', 'shift'] }]])
    assert.throws(() => normalizeMacAction('click', args), { code: 'SLEIGHT_API_MISUSE' });
});

test('an integer drag window and explicit default timing select the same native route', () => {
  const windows = [{ windowId: '11', app: 'Safari', bundleId: 'com.apple.Safari' }];
  const drag = { app: 'Safari', windowId: 11, from: 2, to: 7 };
  assert.equal(glideNumberDragInvocation({ ...drag, holdMs: 500, steps: 25 }, windows),
    glideNumberDragInvocation(drag, windows));
  for (const options of [{ holdMs: -1 }, { holdMs: 5001 }, { steps: 0 }, { steps: 101 }, { steps: 2.5 }])
    assert.throws(() => glideNumberDragInvocation({ ...drag, ...options }, windows), { code: 'INVALID_PARAMS' });
  assert.throws(() => glideNumberDragInvocation({ ...drag, steps: 12 }, windows), { code: 'ACTION_UNSUPPORTED' });
});

test('an open menu uses its advertised Cancel spelling', () => {
  assert.deepEqual(engineSurface('performSecondaryAction', [11, 'Cancel'],
    'menu (expanded) Secondary Actions: cancel'), [11, 'cancel']);
  for (const line of ['menu (collapsed) Secondary Actions: cancel', 'button Secondary Actions: cancel',
    'menu (expanded) Secondary Actions: cancel, Cancel', 'menu (expanded) Secondary Actions: copy',
    'menu (expanded) Region (settings) Secondary Actions: cancel'])
    assert.deepEqual(engineSurface('performSecondaryAction', [11, 'Cancel'], line), [11, 'Cancel']);
});

test('native replay Cancels an open menu in the bound window without an opener record', {
  skip: process.platform !== 'darwin', timeout: 360000,
}, async () => {
  const { replayEngineCells } = await import('../scripts/engine-conformance.mjs');
  const tree = 'Window: "Popup fixture", App: Recorder.\n0 standard window\n\t1 pop up button Choices\n' +
    '\t\t2 menu (expanded) Secondary Actions: cancel\n\t\t\t3 menu item First';
  const frame = { x: 0, y: 0, width: 100, height: 100 };
  const nodes = [[0, null, 'AXWindow'], [1, 0, 'AXPopUpButton'], [2, 1, 'AXMenu'], [3, 2, 'AXMenuItem']]
    .map(([index, parent, role]) => ({ index, parent, role, secure: false, pid: 42, frame,
      ...(role === 'AXMenu' ? { expanded: true } : {}),
      actions: role === 'AXMenu' ? ['AXCancel'] : [] }));
  const ax = { version: 1, readId: 1, windowId: '7', pid: 42, bounds: frame, truncated: false, nodes };
  const code = 'await app.performSecondaryAction(2, "Cancel")';
  const cells = [{ task: '0', position: 1, code, tree, ax }];
  await replayEngineCells(cells);
  for (const cell of cells) {
    assert.equal(cell.verdicts[0].refusal, undefined);
    assert.equal(cell.verdicts[0].delivery, 'sent-unverified');
  }
});
