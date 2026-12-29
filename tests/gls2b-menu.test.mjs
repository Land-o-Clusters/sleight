import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const frame = { x: 0, y: 0, width: 100, height: 100 };
const item = (AXTitle, extra = {}) => ({ AXRole: 'AXMenuItem', AXTitle, AXEnabled: true, actions: ['AXPress'], children: [], ...extra });
const menu = (children, expanded = false) => ({ AXRole: 'AXMenu', AXExpanded: expanded, children });
const barItem = (AXTitle, children) => ({ AXRole: 'AXMenuBarItem', AXTitle, AXEnabled: true, children: [menu(children)] });
const binding = { windowId: '7', processStart: '1.2' };
const base = () => ({
  apps: [{ id: 'test.fixture', name: 'Fixture', pid: 42, processStart: '1.2' }],
  windows: [{ ...binding, pid: 42, bundleId: 'test.fixture', app: 'Fixture', title: 'Untitled', bounds: frame, onScreen: true, layer: 0, hidden: false }],
  trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Untitled', AXMinimized: false, AXFullScreen: false, frame,
    children: [{ AXRole: 'AXButton', AXTitle: 'Mode', AXIdentifier: 'Mode', pid: 42, frame, children: [] }] } },
  popup: menu([item('Basic'), item('Scientific'), item('Programmer')]),
  menu: { AXRole: 'AXMenuBar', children: [barItem('Apple', [item('About This Mac'), item('Recent Items', {
    children: [menu([item('private-file.txt', { AXIdentifier: '_recentItemRequested:' })], true)] }), item('Shut Down…', { AXIdentifier: '_shutDownRequested:' })]),
    barItem('View', [item('Basic'), item('Scientific')]),
    barItem('File', [item('Open Recent', { children: [menu([item('x.txt'), item('Clear Menu')], true)] })]),
    barItem('Format', [item('Font', { children: [menu([item('Bold')], true)] })]),
    barItem('Calculator', [item('Services', { children: [menu([item('Installed Software')], true)] })])] },
});
const req = (id, method, params = {}, extra = {}) => ({ protocol: 'sleight.driver/1', platform: 'darwin', nonce: 'a'.repeat(64),
  id, method, params: { ...binding, ...params }, deadline: Date.now() + 30000, ...extra });
// These cases exercise projected menu descendants. Default title-only reads
// have their own recording-based coverage in glr1e.test.mjs.
const read = (id, params, extra) => req(id, 'getAXState', { menuRequests: ['View', 'File', 'Format', 'Calculator'], ...params }, extra);
const click = (id, target, readId, extra) => req(id, 'click', { readId, read: 'full', args: [target] }, extra);
const variants = {
  'timing-success': ['result["timing"] = timing', '/* timing omitted */'],
  'timing-fault': ['mark(); fault.disposition["timing"] = timing', 'mark(); /* timing omitted */'],
  'apple': ['let hideApple = apple && !appleExpanded', 'let hideApple = false'],
  'submenu': ['let hideSubmenu = !submenu.isEmpty && !(requestedSubmenu && submenuExpanded || menuInspection.requested(node, root: root, attrs: attrs, window: window, sequence: person.inputSequence()))', 'let hideSubmenu = false'],
  'retained': ['if hideBar || hideApple || hideSubmenu { /* Intentionally omitted, not truncated. */ }', 'if false { }'],
  'localized': ['["", "Apple", ""].contains(driverClean(attrs[kAXTitleAttribute]))', 'driverClean(attrs[kAXIdentifierAttribute]) == "_aboutThisMacRequested:"'],
};

test('GLS2 native printer and retained menu presses', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gls2b-'))); t.after(() => rm(root, { recursive: true, force: true }));
  // Mutable fake inventory is compiled into this harness only.
  let source = macDriverSource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
  if (process.env.GLS2B_NATIVE_MUTANT) {
    const [before, after] = variants[process.env.GLS2B_NATIVE_MUTANT];
    assert.ok(source.includes(before), 'variant anchor'); source = source.replace(before, after);
    if (process.env.GLS2B_NATIVE_MUTANT === 'timing-success') source = source.replaceAll(before, after);
  }
  const at = source.lastIndexOf('\ndriverMain()'); assert.ok(at > 0);
  const swift = join(root, 'fixture.swift'), binary = join(root, 'fixture');
  stageSwiftFixture(import.meta.url, swift, source.slice(0, at) + '\n' + await readFile(new URL('./fixtures/gls2b-menu.swift', import.meta.url), 'utf8'));
  // The fake app is a fixture inventory: the gate's fixture seams (its live-process check and AX effect hook) need
  // SLEIGHT_DRIVER_FIXTURES, as in the other gate-era menu harnesses.
  const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compiled.status, 0, compiled.stderr);
  // Gate-era wire (ggconvC GLS2B fixtures): like the real client, the harness keeps each delivered read's input
  // lineage token by read ID and sends it as `readLineages.input` with the next request that names that read, so an
  // input binds to its read through the production gate (INPUT_TICKET step=gate-binding otherwise). The helper mints
  // the token at run time, so requests go one at a time. `{ lineage: false }` is the mutant that drops it.
  const run = async (fixture, requests, { lineage = true } = {}) => {
    const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    let stdout = '', stderr = '';
    const waiting = [];
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk;
      for (let end; (end = stdout.indexOf('\n')) >= 0;) {
        const line = stdout.slice(0, end); stdout = stdout.slice(end + 1);
        waiting.shift()?.resolve(JSON.parse(line));
      }
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const exited = new Promise(resolve => child.on('close', code => { clearTimeout(timer); resolve(code); }));
    exited.then(code => { for (const pending of waiting.splice(0)) pending.reject(Error('helper exited ' + code + ': ' + stderr)); });
    child.stdin.write(JSON.stringify(fixture) + '\n');
    const lineages = new Map(), replies = [];
    for (const request of requests) {
      const token = lineages.get(request.params.readId);
      const sent = lineage && token !== undefined ? { ...request, readLineages: { input: token } } : request;
      const reply = new Promise((resolve, reject) => waiting.push({ resolve, reject }));
      child.stdin.write(JSON.stringify(sent) + '\n');
      const value = await reply;
      replies.push(value);
      const result = value.result;
      if (Number.isSafeInteger(result?.readId) && typeof result.inputLineage === 'string') {
        // Like the client, a read ID keeps one token; a conflicting one is a harness failure, never an overwrite.
        const known = lineages.get(result.readId);
        assert.ok(known === undefined || known === result.inputLineage, 'one lineage per read ' + result.readId);
        lineages.set(result.readId, result.inputLineage);
      }
    }
    child.stdin.end();
    assert.equal(await exited, 0, stderr);
    return replies;
  };
  const popupRun = (fixture = base(), extras = [], options) => run(fixture, [read(1), click(2, 1, 1), ...extras], options);
  const ownPopup = async (name, label, body) => t.test(name, () => body({}));
  const refused = (reply, code) => {
    assert.equal(reply.ok, false, JSON.stringify(reply)); if (code) assert.equal(reply.error.code, code, JSON.stringify(reply));
    assert.deepEqual(reply.presses, []); assert.equal(reply.error.delivery, 'not-sent');
  };
  await t.test('C1 collapsed Apple prints only its bar row; C2 hidden numbers and selectors have no candidate', async () => {
    const fixture = base();
    for (const target of [{ label: 'Shut Down…' }, { id: '_shutDownRequested:' }, { id: '_recentItemRequested:' }]) {
      const [before, after] = await run(fixture, [read(1), click(2, target, 1)]);
      assert.doesNotMatch(before.result.text, /private-file|_recentItemRequested:|Shut Down/);
      assert.match(before.result.text, /\n\t\d+ Apple\n\t\d+ View/);
      assert.equal(before.retained.length, [...before.result.text.matchAll(/^\t*\d+ /gm)].length);
      refused(after, 'STALE_ELEMENT');
    }
  });
  await t.test('C5 expanded Apple prints top level only, including submenu count', async () => {
    const fixture = base(); fixture.menu.children[0].AXExpanded = true;
    const [reply] = await run(fixture, [read(1)]);
    assert.match(reply.result.text, /menu bar item \(expanded\) Apple/);
    assert.match(reply.result.text, /Recent Items \(submenu, 1 items\)/);
    assert.match(reply.result.text, /Shut Down/); assert.doesNotMatch(reply.result.text, /private-file/);
  });
  await t.test('C2 a hidden session-item selector cannot reach native input', async () => {
    const [, reply] = await run(base(), [read(1), click(2, { id: '_shutDownRequested:' }, 1)]);
    refused(reply, 'STALE_ELEMENT'); assert.equal(reply.posts, 0);
  });
  for (const [title, secret] of [['Open Recent', 'x.txt'], ['Font', 'Bold'], ['Services', 'Installed Software']])
    await t.test(`C6-8 ${title} collapses in every menu`, async () => {
      const [reply] = await run(base(), [read(1)]);
      assert.ok(reply.result.text.includes(`${title} (submenu, `)); assert.ok(!reply.result.text.includes(secret));
    });
  await t.test('C9 content ID is no privacy heuristic; localized and empty Apple titles collapse structurally', async () => {
    for (const title of ['', '']) {
      const fixture = base(); fixture.menu.children[0].AXTitle = title;
      fixture.trees[7].children.push(item('content item', { AXIdentifier: '_recentItemRequested:' }));
      const [reply] = await run(fixture, [read(1)]);
      assert.match(reply.result.text, /content item, ID: _recentItemRequested:/); assert.doesNotMatch(reply.result.text, /private-file/);
      assert.doesNotMatch(reply.result.text, /About This Mac|Shut Down/);
    }
  });
  await t.test('C requested expanded submenu can print; collapsed submenu still hides', async () => {
    const fixture = base();
    const [reply] = await run(fixture, [read(1, { menuRequests: ['Open Recent'] })]);
    assert.match(reply.result.text, /menu item x.txt/); assert.doesNotMatch(reply.result.text, /private-file|Installed Software/);
    fixture.menu.children[2].children[0].children[0].children[0].AXExpanded = false;
    assert.doesNotMatch((await run(fixture, [read(1, { menuRequests: ['Open Recent'] })]))[0].result.text, /x.txt/);
  });
  await t.test('C10 persisted bytes are the printer bytes; C11 emit:false observations cannot add private diff rows', async () => {
    const [reply] = await run(base(), [read(1)]), path = join(root, 'persisted.txt');
    await writeFile(path, reply.result.text); assert.equal(await readFile(path, 'utf8'), reply.result.text);
    assert.doesNotMatch(await readFile(path, 'utf8'), /private-file|x.txt|Installed Software/);
    const state = createMacReadState(); state.read(reply.result);
    const printed = state.prepareDisplay([], [], { compact: true });
    assert.doesNotMatch(JSON.stringify(printed.content ?? []), /private-file|x.txt/);
  });
  await t.test('Calculator recorded read rows and bytes before and after', async () => {
    for (const file of ['glc1-calculator-closed.txt', 'glc2-calculator-after-seven.txt']) {
      const before = await readFile(new URL('./fixtures/' + file, import.meta.url), 'utf8');
      const fixture = recordedFixture(before); fixture.popup = base().popup;
      const [reply] = await run(fixture, [read(1)]);
      assert.equal(reply.ok, true); assert.equal(reply.result.truncated, false);
      const count = text => [...text.matchAll(/^\t*\d+ /gm)].length;
      assert.ok(count(reply.result.text) < count(before) - 70);
      assert.doesNotMatch(reply.result.text, /Memo-acda03e0|_recentItemRequested:/);
      // The archived call 3 starts with click(150). Privacy pruning removes
      // that old number, so its literal replay stops before the second click.
      const [, archived] = await run(fixture, [read(1), click(2, 150, 1)]);
      refused(archived, 'STALE_ELEMENT');
      t.diagnostic(JSON.stringify({ calculator: { fixture: file, beforeRows: count(before), beforeBytes: Buffer.byteLength(before),
        afterRows: count(reply.result.text), afterBytes: Buffer.byteLength(reply.result.text) } }));
    }
  });
  await t.test('C compound-compatible View > Basic remains numbered and pressable', async () => {
    const [before] = await run(base(), [read(1)]);
    const number = Number(/^\t*(\d+) menu item Basic$/m.exec(before.result.text)[1]);
    const [, reply] = await run(base(), [read(1), click(2, number, 1)]);
    assert.equal(reply.ok, true, JSON.stringify(reply)); assert.deepEqual(reply.presses, ['Basic']);
  });
  await ownPopup('D1 own popup returned expanded and pressed through its owner root in the next cell', 'D1 own popup press', async options => {
    const replies = await popupRun(base(), [click(3, 4, 2)], options);
    assert.match(replies[1].result.text, /menu \(expanded\)/);
    assert.equal(replies[2].ok, true, 'D1 own popup press: ' + JSON.stringify(replies[2]));
    assert.deepEqual(replies[2].presses, ['Scientific']); assert.equal(replies[2].result.semantics, 'menu-accessibility');
    for (const reply of replies.slice(1)) for (const key of ['sendMs', 'settleMs', 'postReadMs'])
      assert.ok(Number.isFinite(reply.result.timing?.[key]) && reply.result.timing[key] >= 0, key);
  });
  await ownPopup('D1 an expanded popup may also report focus', 'D1 focused popup press', async options => {
    const fixture = base(); fixture.popup.AXFocused = true;
    const replies = await popupRun(fixture, [click(3, 4, 2)], options);
    assert.match(replies[1].result.text, /menu \(focused, expanded\)/);
    assert.equal(replies[2].ok, true, 'D1 focused popup press: ' + JSON.stringify(replies[2]));
  });
  await ownPopup('D1 dormant menu nodes gain provenance only when own input expands them', 'D1 dormant menu press', async options => {
    const fixture = base(); fixture.trees[7].children[0].children = [menu([])];
    const replies = await popupRun(fixture, [click(3, 4, 2)], options);
    assert.equal(replies[2].ok, true, 'D1 dormant menu press: ' + JSON.stringify(replies[2]));
  });
  await t.test('D2 an open popup accepts a retained item without an opener record', async () => {
    const [, reply] = await run(base(), [read(1, {}, { fixtureOpen: true }), click(2, { label: 'Programmer' }, 1)]);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.presses, ['Programmer']);
  });
  for (const lateHiddenCount of [false, true]) {
    const name = 'D a collapsed submenu sibling keeps its count, drift=' + lateHiddenCount;
    const body = async options => {
      const fixture = base(); fixture.control = { lateHiddenCount, noSiblingActions: true };
      fixture.popup.children.push(item('More', { children: [{ ...menu([item('Private child')], true), privateSubmenu: true },
        { AXRole: 'AXImage', AXTitle: 'Private badge' }] }));
      const reply = (await popupRun(fixture, [click(3, 4, 2)], options))[2];
      assert.equal(reply.ok, true, JSON.stringify(reply)); assert.deepEqual(reply.presses, ['Scientific']);
      assert.doesNotMatch(JSON.stringify(reply), /Private child|Extra private item|Private badge/);
    };
    await t.test(name, () => body({}));
  }
  await t.test('D secure popup item cannot be pressed', async () => {
    const fixture = base(); fixture.popup.children[1].AXSubrole = 'AXSecureTextField';
    refused((await popupRun(fixture, [click(3, 4, 2)]))[2], 'SECURE_FIELD');
  });
  await t.test('D8 duplicate popup items refuse ambiguity', async () => {
    const fixture = base(); fixture.popup.children.push(item('Programmer'));
    refused((await popupRun(fixture, [click(3, { label: 'Programmer' }, 2)]))[2], 'AMBIGUOUS_ELEMENT');
  });
  await ownPopup('D9 ownership survives an intervening cell and read', 'D9 press after a later read', async options => {
    const replies = await popupRun(base(), [read(3), click(4, { label: 'Programmer' }, 3)], options);
    assert.equal(replies[3].ok, true, 'D9 press after a later read: ' + JSON.stringify(replies[3])); assert.deepEqual(replies[3].presses, ['Programmer']);
  });
  await ownPopup('D11 coordinate input establishes the same owner record', 'D11 coordinate popup press', async options => {
    // The fixture geometry is injected in the production pointer registrar by
    // the harness; no image or host event is produced.
    const replies = await run(base(), [read(1), click(2, [50, 50], 1), click(3, { label: 'Programmer' }, 2)], options);
    assert.equal(replies[1].ok, true, 'D11 coordinate opening: ' + JSON.stringify(replies));
    assert.equal(replies[2].ok, true, 'D11 coordinate popup press: ' + JSON.stringify(replies));
  });
});
