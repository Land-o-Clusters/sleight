import { assertCurrent } from './fixtures/legacy-read.mjs';
import { fixture as relayFixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveMenuReplay } from './helpers/ggate-menu-replay.mjs';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { createActionLedger } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// gfx3-live/native-haiku-textedit-notes-table-G-r1/transcript.jsonl:
// T:143 supplies window rows 0..41, T:122 supplies inspected rows 42..56.
// Keep those titles, IDs, flags and parent relationships. The recording reports
// closed-menu enabled state as unknown. The gmb1b live refusals prove that
// this means AXEnabled=false before opening. Opening outcomes are inert controls.
// AXPress is the inert menu mechanism under test, never a live AX operation.
const recorded = await readFile(new URL('./fixtures/gmn1-textedit-format.txt', import.meta.url), 'utf8');
function fixture({ disabled = false, withoutContent = false } = {}) {
  const data = recordedFixture(recorded);
  data.apps[0].id = 'com.apple.TextEdit';
  data.windows[0].bundleId = 'com.apple.TextEdit';
  function menuActions(node) {
    if (node.AXRole === 'AXMenuItem') node.actions = ['AXPress'];
    if (node.AXIdentifier === '_NS:717' && disabled) node.AXEnabled = false;
    for (const child of node.children ?? []) menuActions(child);
  }
  menuActions(data.menu);
  if (disabled) data.validateOnOpen = [];
  // Document content cannot certify reuse. This case prunes that content;
  // its later explicit Format request projects every recorded menu row.
  if (withoutContent) {
    data.trees[7].children = [];
    // The adapter's empty inventory title cannot validate a reused header.
    // Use the same recorded window title already printed by the AX root.
    data.windows[0].title = data.trees[7].AXTitle;
  }
  // Deliberate recipient changes are negative controls, not recorded windows.
  data.apps.push({ id: 'test.other', name: 'Other', pid: 43, processStart: 'other' });
  for (const [id, pid, processStart, app, bundleId] of [['8', 43, 'other', 'Other', 'test.other'],
    ['9', 42, '1.2', 'TextEdit', 'com.apple.TextEdit']]) {
    data.windows.push({ ...data.windows[0], windowId: id, pid, processStart, app, bundleId });
    data.trees[id] = structuredClone(data.trees[7]);
    const recipient = node => { node.pid = pid; for (const child of node.children ?? []) recipient(child); };
    recipient(data.trees[id]);
  }
  return data;
}
const binding = { windowId: '7', processStart: '1.2' };

test('relay presses the displayed Table… number after its native row moves', { skip: replWorkerSkip }, async t => {
  const lines = recorded.trimEnd().split('\n');
  const order = lines.slice(1).map((_, i) => i);
  const presses = [];
  const h = await relayFixture(t, { wireClient: true, realPolicy: true,
    windowPatch: { app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Notes-688de4ab.rtf' },
    onRequest(method, params, state) {
      if (method === 'resolveApp') {
        const { bundleId: id, app: name, pid, processStart } = state.window;
        return { app: { id, name, pid, processStart }, windows: [state.window] };
      }
      if (method === 'getAXState') {
        const rows = order.map((n, i) => lines[n + 1].replace(/^(\t*)\d+ /, (_, tabs) => tabs + i + ' '));
        return { window: state.window, readId: state.nextReadId(), truncated: false,
          text: [lines[0], ...rows].join('\n'), rowKeys: [order.map(n => n + 1)] };
      }
      if (method === 'click') presses.push(lines[order[params.args[0]] + 1]);
    } });
  const read = async code => {
    const result = await h.js(code);
    const text = result.content.map(item => item.text).join('\n');
    assert.equal(result.isError, false, text);
    return Number(/^\s*(\d+) menu item .*Table…/m.exec(text)?.[1]);
  };
  const number = await read('var app = await cua.getApp("TextEdit"); await app.getAXState({disableDiffing:true});');
  assert.equal(number, 53);
  [order[50], order[53]] = [order[53], order[50]];
  assert.equal(await read('await app.getAXState({disableDiffing:true});'), number);
  const result = await h.js(`await app.click(${number});`);
  assert.equal(result.isError, false, JSON.stringify(result.content));
  assert.deepEqual(presses, [lines[54]]);
  assert.match(presses[0], /Table…, ID: _NS:717/);
});

test('GMN1 inspected TextEdit menu survives parent admission through the real native client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gmn1-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    let source = macDriverReplaySource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
    if (process.env.GMN1_BASE === '1') {
      for (const name of ['DriverCompoundMenuInspection.swift', 'DriverTree.swift', 'DriverSemantic.swift', 'DriverBinding.swift']) {
        const file = 'plugins/sleight/lib/mac-driver/native/' + name;
        const old = spawnSync('/usr/bin/git', ['show', '2fefda81:' + file],
          { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 2 << 20 });
        assert.equal(old.status, 0, old.stderr);
        const current = await readFile(new URL('../' + file, import.meta.url), 'utf8');
        assert.ok(source.includes(current)); source = source.replace(current, old.stdout);
      }
    }
    const info = macDriverBuildInfo(source), at = source.lastIndexOf('\ndriverMain()');
    assert.ok(at > 0);
    const path = join(root, 'driver.swift'), binary = join(root, 'driver');
    let fixtureSource = await readFile(new URL('./fixtures/gmn1-menu.swift', import.meta.url), 'utf8');
    if (process.env.GMN1_BASE === '1') fixtureSource = fixtureSource.replaceAll(', inventory: core.inventory)', ')');
    await writeFile(path, liveMenuReplay(source.slice(0, at), fixtureSource));
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);
    t.diagnostic(`nativeBinaryBytes=${(await stat(binary)).size}`);

    async function harness(options, run) {
      const driver = createMacDriverClient({ platform: 'darwin',
        requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'inputGateState', 'personState', 'click'],
        prepare: async () => ({ status: 'ready', build: info.build,
        spawn: ({ nonce }) => {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(fixture(options)) + '\n'); return child;
        } }) });
      let safety;
      try {
        const inputRegistrar = await prepareMacInputRegistrar(driver, info.build);
        safety = createMacSafety({ driver, inputRegistrar,
          lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: () => true,
          policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 999, path: '/fixture/host' }],
          permissions: { app() {}, page() {}, sitesLimited: () => false } });
        safety.setPolicy({ checkPause() {}, beforeAction: ({ args, personToken }) => ({ args, personToken }) });
        const reads = createMacReadState(); let current, cell = 0, snapshots = [];
        const observe = result => { const snapshot = reads.read(result); snapshots.push(snapshot); };
        const context = () => ({ cell, observe, beforeRequest: (method, params) => assertCurrent(reads, method, params, cell),
          fullTree: params => reads.fullTree(params) });
        const deliver = () => {
          const display = reads.prepareDisplay([{ type: 'text', text: snapshots.at(-1).text }], snapshots, { compact: true });
          display.commit(); reads.finishCell(cell); snapshots = []; cell++;
          return display.content.map(item => item.text ?? '').join('\n');
        };
        current = await safety.request('getApp', { selector: 'TextEdit' }); observe(current); deliver();
        // Keep the recorded native offset assertion, but use the public number for admission.
        let table;
        const click = async target => {
          if (target === 53) {
            assert.ok(Number.isSafeInteger(table));
            target = table;
          }
          current = await safety.request('click', { ...binding, readId: current.readId, args: [target] }, context());
          reads.returnToCell(snapshots.at(-1), cell); return current;
        };
        const read = async () => {
          current = await safety.request('getAXState', binding, context()); observe(current);
          const shown = reads.projectReply(current, snapshots.at(-1));
          table = Number(/^\s*(\d+) menu item .*Table…/m.exec(shown.text)?.[1]);
          reads.returnToCell(snapshots.at(-1), cell); return current;
        };
        await run({ driver, safety, reads, click, read, deliver, context, observe, current: () => current });
      } finally { await safety?.close(); await driver.close(); }
    }
    for (const nextCell of [false, true]) await t.test('GMB1 explicit read then numbered press, nextCell=' + nextCell,
      async () => harness({}, async h => {
        await h.click(41);
        const shown = await h.read();
        assert.match(shown.text, /53 menu item .*Table…/);
        assert.equal((await h.driver.request('fixtureStats', {})).retained, false);
        if (nextCell) h.deliver();
        const pressed = await h.click(53);
        assert.equal(pressed.semantics, 'menu-accessibility');
        assert.deepEqual((await h.driver.request('fixtureStats', {})).presses, ['Table…']);
      }));
    for (const target of [53, { id: '_NS:717' }, { label: 'Table…' }]) {
      await t.test('next cell presses ' + JSON.stringify(target), async () => harness({}, async h => {
        assert.doesNotMatch(h.current().text, /menu item .*Table/);
        const inspected = await h.click(41);
        assert.equal(inspected.semantics, 'menu-inspection'); assert.equal(inspected.delivery, 'not-sent');
        assert.deepEqual((await h.driver.request('fixtureStats', {})).presses, []);
        const rows = await h.read();
        assert.match(rows.text, /53 menu item .*Table…/);
        h.deliver();
        const pressed = await h.click(target);
        assert.equal(pressed.semantics, 'menu-accessibility'); assert.equal(pressed.delivery, 'sent-unverified');
        assert.deepEqual((await h.driver.request('fixtureStats', {})).presses, ['Table…']);
      }));
    }
    for (const [windowId, processStart] of [['8', 'other'], ['9', '1.2']])
      await t.test('another app or window cannot borrow inspection: ' + windowId, async () => harness({}, async h => {
        await h.click(41); await h.read(); h.deliver();
        const other = await h.safety.request('getApp', { selector: { windowId } });
        assert.doesNotMatch(other.text, /menu item .*Table/);
        h.observe(other);
        await assert.rejects(h.safety.request('click', { windowId, processStart, readId: other.readId, args: [{ id: '_NS:717' }] }, h.context()),
          { code: 'ELEMENT_NOT_FOUND', delivery: 'not-sent' });
        assert.deepEqual((await h.driver.request('fixtureStats', {})).presses, []);
      }));
    await t.test('the first explicit read retires an unused inspection', async () => harness({}, async h => {
      await h.click(41);
      assert.equal((await h.driver.request('fixtureStats', {})).retained, true);
      const first = await h.driver.request('getAXState', binding);
      assert.match(first.text, /menu item .*Table…/);
      assert.equal((await h.driver.request('fixtureStats', {})).retained, false);
      const next = await h.driver.request('getAXState', binding);
      assert.doesNotMatch(next.text, /menu item .*Table…/);
    }));
    await t.test('a failed read does not consume inspection', async () => harness({}, async h => {
      await h.click(41);
      await assert.rejects(h.driver.request('getAXState', { ...binding, depth: -1 }), { code: 'INVALID_PARAMS' });
      assert.equal((await h.driver.request('fixtureStats', {})).retained, true);
    }));
    await t.test('successful press retires inspection and read reuse resumes', async () => harness({ withoutContent: true }, async h => {
      const step = (name, promise) => promise.catch(error => { error.message += ' fixture-step=' + name; throw error; });
      const format = Number(/^\s*(\d+) Format,/m.exec(h.current().text)[1]);
      await step('inspect', h.click(format));
      await h.read();
      const table = Number(/^\s*(\d+) menu item .*Table…/m.exec(h.current().text)[1]);
      const person = await h.driver.request('personState', binding);
      // Exercise the successful native press without an intervening admission
      // read consuming the entry. Only this inert sink gets direct admission.
      const pressed = await step('press', h.driver.request('click', { ...binding, readId: h.current().readId, args: [table], personToken: person.token },
        { beforeInput() {} }));
      assert.equal(pressed.semantics, 'menu-accessibility');
      assert.equal((await h.driver.request('fixtureStats', {})).retained, false);
      const first = await h.driver.request('getAXState', { ...binding, menuRequests: ['Format'], reuseIfUnchanged: 0 });
      const second = await h.driver.request('getAXState', { ...binding, menuRequests: ['Format'], reuseIfUnchanged: first.readId });
      assert.equal(second.reused, true);
      assert.equal((await h.driver.request('fixtureStats', {})).retained, false);
    }));
    await t.test('same-window-id relaunch refuses the old menu item', async () => harness({}, async h => {
      await h.click(41); await h.read(); h.deliver();
      await h.driver.request('fixtureRelaunch', {});
      await assert.rejects(h.click(53), { code: 'IDENTITY_CHANGED' });
      assert.deepEqual((await h.driver.request('fixtureStats', {})).presses, []);
      const fresh = await h.driver.request('getAXState', { ...binding, processStart: 'relaunch' });
      assert.doesNotMatch(fresh.text, /menu item .*Table…/);
    }));
    for (const missing of [false, true]) await t.test('129 inspections evict ' + (missing ? 'absent windows before the oldest' : 'the oldest'),
      async () => harness({}, async h => {
        const result = await h.driver.request('fixtureCapacity', { args: [missing] });
        assert.equal(result.newest, true);
        assert.equal(result.requested, true);
        assert.equal(result.oldest, missing);
        assert.equal(result.missing, false);
        assert.equal(result.count, 128);
      }));
    await t.test('recorded TextEdit read cost over twenty reads per arm', async () => harness({}, async h => {
      for (const retained of [false, true]) {
        const cost = await h.driver.request('fixtureReadCost', { args: [retained] });
        assert.equal(cost.reads, 20);
        assert.equal(cost.retiredReads, 20);
        assert.equal(cost.retainedAtEnd, false);
        t.diagnostic(JSON.stringify(cost));
      }
    }));
  });
