import { spawnDriver } from './fixtures/spawn-driver.mjs';
// GX1-fable 1.1.5: what Glide's results cost the model. Offline only: an in-process evaluator with a fake
// driver, the native tree printer over recorded trees, and the real relay and client over an in-memory wire.
// GX1_MUTANT=last-value|failure-twice|print-defaults|drop-defaults restores one old behavior; its test fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// temp-leftovers.mjs imports only Node builtins, so loading it before the mutant hooks changes no plugin module.
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const mutant = process.env.GX1_MUTANT;
const JS_MUTANTS = {
  // The worker printed any last value it had not emitted, so a read's own result object printed again.
  'last-value': [['repl/worker.mjs', `        if (value !== undefined && !cua.isHandle(value) && !isActionResult(value))
          for (const item of lastValue(value, shown => cell.emitted.has(shown)))
            await scope.run(cell, () => item.image ? emitImage(item.image) : write(item.text));`,
  '        if (value !== undefined && !cell.emitted.has(value) && !cua.isHandle(value) && !isActionResult(value)) scope.run(cell, () => write(value));'],
  ['repl/cua.mjs', "Object.defineProperty(value, key, { value: () => '[screenshot]', configurable: true });", 'void key;'],
  ],
  'failure-twice': [['compact-reads.mjs', 'const failureShown = failed &&', 'const failureShown = false &&']],
};
const hook = JS_MUTANTS[mutant] && registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  let source = String(loaded.source);
  for (const [file, before, after] of JS_MUTANTS[mutant]) {
    if (url !== new URL('../plugins/sleight/lib/' + file, import.meta.url).href) continue;
    assert.equal(source.split(before).length, 2, 'mutant anchor ' + file);
    source = source.replace(before, after);
  }
  return { ...loaded, source };
} });
const { createEvaluator } = await import('../plugins/sleight/lib/repl/worker.mjs');
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const { DRIVER_CODES } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
const { macDriverSource } = await import('../plugins/sleight/lib/mac-driver/build.mjs');
const { cachedSwiftc } = await import('../bench/swift-cache.mjs');
const { recordedFixture } = await import('./fixtures/mac-driver-recorded-tree.mjs');
process.on('exit', () => hook?.deregister());

const BASE64_RUN = /[A-Za-z0-9+/]{200,}/;
const texts = result => result.content.filter(item => item.type === 'text').map(item => item.text);
const images = result => result.content.filter(item => item.type === 'image');
// gint23-e5 as3-firefox-ao-cheapest-mug-G-r1: the first text item before the image, and a JPEG payload
// (the bank's base64 begins /9j/). The tree is the head of the recorded gtr1 Firefox survey read.
const NOTE = 'Screenshot frame: click positions in this 1280x854 window picture as they are, top left 0,0. Not for clicks: window on screen 180.0,53.0 1280.0x854.0, scale 1.0000x1.0000.';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 37 + 11) % 256))]).toString('base64');
const TREE = readFileSync(new URL('./fixtures/gtr1-firefox-survey-p09.txt', import.meta.url), 'utf8').split('\n').slice(0, 12).join('\n');
const window = { app: 'Firefox', title: 'Customer survey · Tidewell', windowId: '7', processStart: '1.2', pid: 42,
  bundleId: 'org.mozilla.firefox', identityVerified: true };

function evaluator(t) {
  let readId = 0;
  const instance = createEvaluator({ platform: 'darwin', request: async method => {
    const shot = { screenshot: { data: JPEG, mimeType: 'image/jpeg' }, capture: { note: NOTE } };
    if (['getApp', 'getAXState'].includes(method)) return { window, readId: ++readId, text: TREE };
    if (method === 'getAXStateAndScreenshot') return { window, readId: ++readId, text: TREE, ...shot };
    if (method === 'getScreenshot') return { window, ...shot };
    return { window, readId: ++readId, delivery: 'sent-unverified' };
  } });
  t.after(() => instance.close());
  return instance;
}
const treeCount = result => texts(result).filter(text => text.includes('1 container (collapsed) Description: Customer survey')).length;

test('a screenshot read named last prints its tree once, its image once, and never its bytes as text', async t => {
  const repl = evaluator(t);
  assert.equal((await repl.evaluate('let app = await cua.getApp("Firefox", { emit: false });')).isError, false);
  for (const code of ['await app.getAXStateAndScreenshot()', 'let r = await app.getAXStateAndScreenshot(); r',
    'let q = await app.getAXStateAndScreenshot(); q.state']) {
    const result = await repl.evaluate(code);
    assert.equal(result.isError, false, code);
    assert.deepEqual(texts(result), [TREE, NOTE], code);
    assert.deepEqual(images(result), [{ type: 'image', data: JPEG, mimeType: 'image/jpeg' }], code);
    assert.ok(!texts(result).some(text => BASE64_RUN.test(text)), code);
  }
});

test('a tree read named last is not printed a second time', async t => {
  const repl = evaluator(t);
  await repl.evaluate('let app = await cua.getApp("Firefox", { emit: false });');
  const result = await repl.evaluate('let s = await app.getAXState(); s');
  assert.equal(treeCount(result), 1);
  assert.deepEqual(texts(result), [TREE]);
});

test('emit: false reads named last print the state text only, and a screenshot only as an image', async t => {
  const repl = evaluator(t);
  await repl.evaluate('let app = await cua.getApp("Firefox", { emit: false });');
  const hidden = await repl.evaluate('let r = await app.getAXStateAndScreenshot({ emit: false }); r');
  assert.deepEqual(texts(hidden), [TREE]);
  assert.deepEqual(images(hidden), []);
  const shot = await repl.evaluate('let s = await app.getScreenshot({ emit: false }); s');
  assert.deepEqual(texts(shot), []);
  assert.deepEqual(images(shot), [{ type: 'image', data: JPEG, mimeType: 'image/jpeg' }]);
  const logged = await repl.evaluate('let w = await app.getAXStateAndScreenshot({ emit: false }); console.log(w); JSON.stringify({ w, shot: w.screenshot })');
  assert.ok(texts(logged).length >= 2);
  assert.ok(!texts(logged).some(text => BASE64_RUN.test(text)), texts(logged).join('\n').slice(0, 400));
  // The bytes stay readable to code that asks for them.
  assert.equal(texts(await repl.evaluate('w.screenshot.data.length')).join(''), String(JPEG.length));
});

test('one refused click prints its refusal sentence once through the real relay and client', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeError: method => method === 'click' ? {
    // gint23-e5 as3-firefox-ao-cheapest-mug-G-r1: click refused TARGET_CHANGED, not sent.
    code: 'TARGET_CHANGED', message: 'TARGET_CHANGED', unhealthy: false, next: DRIVER_CODES.TARGET_CHANGED.next,
    delivery: 'not-sent', retry: 'safe' } : undefined });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const result = await f.call('js', { code: 'await app.click(1);' });
  assert.equal(result.result.isError, true);
  const text = plain(result.result);
  const sentence = 'The input target changed.';
  assert.equal(text.split(sentence).length - 1, 1, text);
  assert.match(text, /^sleight: call failed \(no input was sent\)\.$/m, text);
  assert.doesNotMatch(text, /disableDiffing/, text);
});

test('the offline re-render applies the same rules to recorded result text', async () => {
  const { dropDefaultActions, capturedState, dropRepeatedFailure, rerender } = await import('../scripts/gx1-result-weight.mjs');
  // Lines from fixtures/gbr3-safari-checkout.txt and glr1e2-safari-form-settings.txt.
  assert.equal(dropDefaultActions('\t\t\t\t\t\t6 scroll area (collapsed) Secondary Actions: show menu, AXScrollToVisible'), '\t\t\t\t\t\t6 scroll area (collapsed)');
  assert.equal(dropDefaultActions('\t9 text (collapsed) Northbound Supply, Secondary Actions: show menu, AXScrollToVisible'), '\t9 text (collapsed) Northbound Supply');
  assert.equal(dropDefaultActions('42 slider (collapsed, settable, float) Alert volume, Value: 50, Secondary Actions: show menu, AXScrollToVisible, increment, decrement'),
    '42 slider (collapsed, settable, float) Alert volume, Value: 50, Secondary Actions: increment, decrement');
  const capture = JSON.stringify({ state: TREE, screenshot: { data: JPEG, mimeType: 'image/jpeg' } });
  assert.equal(capturedState(capture), TREE);
  // Claude Code cut the longest recorded copies inside the image bytes.
  assert.equal(capturedState(capture.slice(0, -100)), TREE);
  assert.equal(capturedState(TREE), undefined);
  assert.deepEqual(rerender([{ type: 'text', text: TREE }, { type: 'image' }, { type: 'text', text: capture }], { base64: true }),
    [{ type: 'text', text: TREE }, { type: 'image' }]);
  assert.deepEqual(rerender([{ type: 'text', text: capture }], { base64: true }), [{ type: 'text', text: TREE }]);
  const error = 'sleight: action 1 click: TARGET_CHANGED: The input target changed.';
  assert.equal(dropRepeatedFailure(error + '\nsleight: call failed (no input was sent): ' + error, []), error + '\nsleight: call failed (no input was sent).');
  assert.equal(dropRepeatedFailure('sleight: call failed (partial input possible): engine returned no error text.', []),
    'sleight: call failed (partial input possible): engine returned no error text.');
});

const NATIVE_MUTANTS = {
  'print-defaults': ['actions.map { $0.label }.filter { !driverUnprintedActions.contains($0) }.joined(separator: ", ")',
    'actions.map { $0.label }.joined(separator: ", ")'],
  'drop-defaults': ['let secondary = Dictionary(uniqueKeysWithValues: actions.map { ($0.label, $0.action) })',
    'let secondary = Dictionary(uniqueKeysWithValues: actions.filter { !driverUnprintedActions.contains($0.label) }.map { ($0.label, $0.action) })'],
};
const request = (id, method, params = {}) => ({ protocol: 'sleight.driver/1', platform: 'darwin', nonce: 'a'.repeat(64),
  id, method, params: { windowId: '7', processStart: '1.2', ...params } });
const DEFAULT_ONLY = /(?:^|[ ,])Secondary Actions: (?:show menu|AXScrollToVisible)(?:, (?:show menu|AXScrollToVisible))*$/;

test('GX1 native lines leave out the two default actions and keep them performable', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gx1-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  let source = macDriverSource();
  if (NATIVE_MUTANTS[mutant]) {
    const [before, after] = NATIVE_MUTANTS[mutant];
    assert.equal(source.split(before).length, 2, 'native mutant anchor');
    source = source.replace(before, after);
  }
  const swift = join(root, 'fixture.swift'), binary = join(root, 'fixture');
  await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' +
    await readFile(new URL('./fixtures/gx1-result-weight.swift', import.meta.url), 'utf8'));
  const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
    { timeout: 300000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = async (fixture, requests) => {
    const result = await spawnDriver(binary, [], requests, { budget: 30000, setup: fixture, timeout: 30000, maxBuffer: 16 * 1048576 });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split('\n').map(line => JSON.parse(line));
  };

  await t.test('recorded Safari and Firefox pages print no line whose only actions are the defaults', async () => {
    // gbr3 live Safari checkout, gtr1 live Firefox survey p09, glr1e2 live Safari form settings.
    for (const name of ['gbr3-safari-checkout.txt', 'gtr1-firefox-survey-p09.txt', 'glr1e2-safari-form-settings.txt']) {
      const recorded = readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
      const [read] = await run(recordedFixture(recorded), [request(1, 'getAXState')]);
      assert.equal(read.ok, true, name + ' ' + JSON.stringify(read.error));
      const lines = read.result.text.split('\n');
      const recordedDefaults = recorded.split('\n').filter(line => DEFAULT_ONLY.test(line)).length;
      assert.ok(recordedDefaults > 20, name);
      assert.equal(lines.filter(line => DEFAULT_ONLY.test(line)).length, 0, name);
      assert.equal(lines.filter(line => /Secondary Actions: [^\n]*\b(?:show menu|AXScrollToVisible)\b/.test(line)).length, 0, name);
      t.diagnostic(`${name}: recorded ${recorded.length} characters, ${recordedDefaults} default-only lines; rendered ${read.result.text.length} characters`);
      if (name.startsWith('glr1e2'))
        assert.match(read.result.text, /\d+ slider \(collapsed, settable, float\) Alert volume, Value: 50, Secondary Actions: increment, decrement\n/);
      if (name.startsWith('gbr3'))
        assert.match(read.result.text, /\d+ menu button ID: TabGroupPickerButton[^\n]*, Secondary Actions: Move next, Remove from toolbar\n/);
    }
  });

  await t.test('performSecondaryAction admits show menu and AXScrollToVisible on a line that prints neither', async () => {
    // The E5 web text row shape (gwc1-web-controls.test.mjs scrollAction): AXShowMenu "show menu",
    // AXScrollToVisible "AXScrollToVisible".
    const fixture = recordedFixture('Window: "Fixture", App: Safari.\n0 standard window Fixture\n\t1 web area Description: Page\n\t\t2 text Northbound Supply');
    const text = fixture.trees['7'].children[0].children[0];
    Object.assign(text, { actions: ['AXShowMenu', 'AXScrollToVisible'],
      actionDescriptions: { AXShowMenu: 'show menu', AXScrollToVisible: 'AXScrollToVisible' } });
    for (const name of ['show menu', 'AXScrollToVisible']) {
      const [read, acted] = await run(fixture, [request(1, 'getAXState'),
        request(2, 'performSecondaryAction', { readId: 1, read: 'full', settleCapMs: 0, args: [2, name] })]);
      assert.equal(read.ok, true, JSON.stringify(read.error));
      assert.match(read.result.text, /\n\t\t2 text Northbound Supply(?:\n|$)/);
      assert.equal(acted.ok, true, name + ' ' + JSON.stringify(acted.error));
      assert.deepEqual(acted.performed, [name === 'show menu' ? 'AXShowMenu' : 'AXScrollToVisible']);
    }
  });
});
