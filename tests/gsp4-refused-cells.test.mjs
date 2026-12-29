import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import vm from 'node:vm';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const mutations = {
  'last-app': ['relay.mjs', 'helperWindows.get(helperWindowKey(window))?.appId !== window.bundleId',
    'leaseWindow?.appId !== window.bundleId'],
  'drag-off': ['relay.mjs', "{ nativeDialect: 'glide', careful: true }",
    '{ careful: true }'],
  'all-engines': ['document-scope.mjs', "update?.nativeDialect === 'glide' ? `(name, args)", 'true ? `(name, args)'],
  'stale-map': ['mac-driver/diff.mjs', 'if (result.to === undefined) stale(stringId ?',
    'if (result.to === undefined) result.to = target; if (false) stale(stringId ?'],
};
let hook;
if (process.env.GSP4_MUTANT) {
  const [file, before, after] = mutations[process.env.GSP4_MUTANT];
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith('/' + file)) return loaded;
    let source = String(loaded.source);
    assert.ok(source.includes(before), 'mutation anchor');
    source = source.replace(before, after);
    return { ...loaded, source };
  } });
}
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const { guardedCode } = await import('../plugins/sleight/lib/document-scope.mjs');
const { nativeArgumentError } = await import('../plugins/sleight/lib/native-arguments.mjs');
const { glideNumberDragInvocation } = await import('../plugins/sleight/lib/mac-driver/number-drag.mjs');
hook?.deregister();
const recorded = JSON.parse(readFileSync(new URL('./fixtures/gsp4-recorded-cells.json', import.meta.url)));
const finderTree = recorded['finder-move'].tree;
const editorTree = recorded['textedit-calculator'].tree;
const calcTree = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 button One, ID: One';

async function fixture(t, { finder = false } = {}) {
  let readId = 0, changed = {}, edited = false, moved = false, documentPath, treePatch = value => value, truncated = false, closed = false;
  const editor = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.TextEdit',
    app: 'TextEdit', title: 'Calculation-gsp4.txt', identityVerified: true, onScreen: true, minimized: false,
    bounds: { x: 0, y: 0, width: 800, height: 600 } };
  const files = { ...editor, windowId: '202', pid: 220, processStart: '200.5', bundleId: 'com.apple.finder', app: 'Finder', title: 'Files-gsp4' };
  const calc = { ...editor, windowId: '303', pid: 320, processStart: '300.5', bundleId: 'com.apple.calculator', app: 'Calculator', title: 'Calculator' };
  const windows = [editor, files, calc];
  const f = await parityRuntime(t, {
    nativeRequest(method, params) {
      const selector = params.selector;
      const base = method === 'resolveApp' ? windows.find(w => typeof selector === 'object'
        ? selector.windowId === w.windowId : [w.app, w.bundleId].includes(selector))
        : closed && params.windowId === editor.windowId ? windows[0] : windows.find(w => w.windowId === params.windowId);
      if (!base) return;
      const window = { ...base, ...(base === (finder ? files : editor) ? changed : {}) };
      const path = `/System/Applications/${base.app}.app`;
      if (method === 'resolveApp') return { app: { id: base.bundleId, name: base.app, path, running: true,
        pid: base.pid, processStart: base.processStart, ...params.inspectGrant ? { identity: {
          bundleId: base.bundleId, path, executablePath: path + '/Contents/MacOS/' + base.app,
          codeIdentifier: base.bundleId, signingAuthority: 'apple', teamIdentifier: '', cdHash: 'a'.repeat(40),
        } } : {} }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++readId, truncated,
        text: treePatch(base.bundleId === editor.bundleId ? editorTree : base === files ? finderTree : calcTree)
          .replace('Value: 16 ', edited ? 'Value: 368' : 'Value: 16 ')
          .replace('file:///fixture/Calculation-gsp4.txt', 'file://' + documentPath) };
      if (['setValue', 'pressKey', 'click', 'drag'].includes(method)) {
        // D157: no fresh admission read before input; the input names a read the parent delivered.
        assert.ok(Number.isSafeInteger(params.readId) && params.readId <= readId, 'input names a delivered read');
        if (method === 'setValue') edited = true;
        if (method === 'drag') moved = true;
        return { window, delivery: 'sent-unverified', retry: 'read-first' };
      }
    },
  });
  if (finder) {
    const result = await f.call('js', { code: 'let app = await cua.getApp("Finder"); let state = await app.getAXState(); state' });
    assert.equal(result.result.isError, false, plain(result.result));
  } else {
    const path = f.directory + '/Calculation-gsp4.txt'; documentPath = path; writeFileSync(path, '0');
    const opened = await f.call('open_file', { app: 'TextEdit', path });
    assert.notEqual(opened.result.isError, true, plain(opened.result));
    assert.match(plain(opened.result), /__sleightOpenedApp0/);
    const acquired = await f.call('js', { code: 'let calc = await cua.getApp("Calculator"); await calc.getAXState();' });
    assert.equal(acquired.result.isError, false, plain(acquired.result));
  }
  return { ...f, patch: value => { changed = value; }, tree: value => { treePatch = value; }, truncate: () => { truncated = true; },
    moved: () => moved, edited: () => edited, closeEditor: () => { closed = true; windows[0] = { ...editor, windowId: '404', processStart: '400.5' }; },
    inputs: () => f.calls.filter(row => ['setValue', 'pressKey', 'click', 'drag'].includes(row.method)) };
}

test('recorded open_file handle cell survives acquiring Calculator through the real driver client', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  const result = await f.call('js', { code: 'let app = __sleightOpenedApp0; await app.setValue({ id: "First Text View" }, "368"); await app.pressKey("super+s"); await app.getAXState();' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.deepEqual(f.inputs().map(row => row.method), ['setValue', 'pressKey']);
  assert.equal(f.edited(), true);
  assert.ok(f.inputs().every(row => row.params.windowId === '101'));
});

for (const route of ['js', 'drag']) test(`recorded Finder 99 to 109 cell delivers through ${route} and the real client`, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { finder: true });
  const result = await f.call(route, route === 'js' ? { code: 'await app.drag(99, 109); await app.getAXState();' }
    : { app: 'Finder', from: 99, to: 109 });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.equal(f.moved(), true);
  assert.deepEqual(f.inputs().map(row => [row.method, row.params.args]), [['drag', [99, 109]]]);
  assert.equal(f.calls.some(row => row.method === 'localTool'), false, 'no metadata helper or pointer fallback');
});

// D157 deleted the parent's refusals of a changed pid, start, window, bundle or bounds, a closed opened window, a
// handle with no delivered read, a replaced Finder endpoint and a truncated admission tree. The helper keeps the
// process start and PID check.
test('the retained handle still refuses clipboard shortcuts after another app was read', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  const result = await f.call('js', { code: 'await __sleightOpenedApp0.pressKey("super+c");' });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.match(plain(result.result), /CLIPBOARD_CHANGED|ACTION_UNSUPPORTED/);
  assert.equal(f.inputs().length, 0);
});

test('reset expires numbered-tool window selection in Finder', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { finder: true });
  await f.call('js_reset');
  const result = await f.call('drag', { app: 'Finder', from: 99, to: 109 });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.inputs().length, 0);
});

test('reset expires the TextEdit opened handle after another app was read', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  await f.call('js_reset');
  const result = await f.call('js', { code: 'await __sleightOpenedApp0.setValue(2,"368");' });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.inputs().length, 0);
});

test('revoking the opened app expires its retained handle', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  await f.owner.runtime.safety.revoke(['com.apple.TextEdit']);
  const result = await f.call('js', { code: 'await __sleightOpenedApp0.setValue(2,"368");' });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.inputs().length, 0);
});

test('the ChatGPT engine argument guard keeps its numbered-drag refusal', async () => {
  assert.match(nativeArgumentError('drag', [99, 109]), /invalid native arguments/);
  let sent = false;
  const raw = { getAXState: async () => finderTree, drag: async () => { sent = true; } };
  const source = guardedCode('let app = await cua.getApp("Finder"); await app.drag(99,109);',
    { app: 'Finder', title: 'Files-gsp4', url: null });
  await assert.rejects(vm.runInNewContext(`(async () => { ${source} })()`, {
    cua: { getApp: async () => raw }, nodeRepl: { write() {} },
  }, { timeout: 1000 }), /invalid native arguments/);
  assert.equal(sent, false);
});

test('the numbered-tool invocation refuses unknown, ambiguous and malformed selectors', () => {
  const w = { windowId: '202', bundleId: 'com.apple.finder', app: 'Finder' };
  const args = { app: 'Finder', from: 99, to: 109 };
  for (const windows of [[], [w, { ...w, windowId: '203' }]])
    assert.throws(() => glideNumberDragInvocation(args, windows), /IDENTITY_UNVERIFIED/);
  for (const bad of [{ from: -1 }, { to: NaN }, { windowId: 0 }, { app: '' }, { injected: true }])
    assert.throws(() => glideNumberDragInvocation({ ...args, ...bad }, [w]), /INVALID_PARAMS/);
  assert.throws(() => glideNumberDragInvocation({ ...args, windowId: 999 }, [w]), /IDENTITY_UNVERIFIED/);
});
