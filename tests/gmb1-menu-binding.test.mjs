import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveMenuReplay } from './helpers/ggate-menu-replay.mjs';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// gkb1d-live/native-haiku-<task>-G-r1/transcript.jsonl, numbered transcript lines.
// All window/menu labels, IDs, flags and ancestry come from these four reads.
// No AXWindowNumber is added. AXPress is an inert sink, not a recorded action.
const cases = [
  ['textedit-format', 'textedit-notes-table T:74', 'Format', 'Table…'],
  ['word-format', 'word-brief T:54', 'Format', 'Paragraph...'],
  ['word-edit', 'word-brief T:115', 'Edit', 'Find (submenu, 7 items)'],
  ['textedit-window', 'textedit-window-drag T:87', 'Window', 'Source-38ccf151.txt'],
];
const binding = { windowId: '7', processStart: '1.2' };
test('GMB1 recorded menu rows dispatch through the real client',
  { skip: process.platform !== 'darwin', timeout: 900000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gmb1-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const original = macDriverReplaySource(), info = macDriverBuildInfo(original);
    let source = original.replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
    const at = source.lastIndexOf('\ndriverMain()'); assert.ok(at > 0);
    let helper = await readFile(new URL('./fixtures/gmn1-menu.swift', import.meta.url), 'utf8');
    const loop = 'var previous = 0';
    assert.ok(helper.includes(loop));
    helper = helper.replace(loop, `
// Replace the inert inventory only. Existing maps keep their old node identity.
runtime.register(method: "fixtureRequestFind") { _, core in core.requestedMenuTitles = ["Find"]; return [:] }
runtime.register(method: "fixtureReplace") { request, core in
    core.inventory.fixture = (request.params["args"] as? [DriverObject])?.first
    return [:]
}
` + loop);
    const path = join(root, 'fixture.swift'), binary = join(root, 'fixture');
    await writeFile(path, liveMenuReplay(source.slice(0, at), helper));
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);
    t.diagnostic('nativeBinaryBytes=' + (await stat(binary)).size);
    for (const [file, recording, menuTitle, itemTitle] of cases) {
      const text = await readFile(new URL('./fixtures/gmb1-' + file + '.txt', import.meta.url), 'utf8');
      const data = recordedFixture(text);
      const appId = file.startsWith('word') ? 'com.microsoft.Word' : 'com.apple.TextEdit';
      data.apps[0].id = appId; data.windows[0].bundleId = appId;
      function actions(node) {
        if (node.AXRole === 'AXMenuItem') node.actions = ['AXPress'];
        for (const child of node.children ?? []) actions(child);
      }
      actions(data.menu);
      const isFind = file === 'word-edit';
      // The printed submenu marker proves one menu and a child count, not
      // child identities. Seven opaque dictionaries reproduce only that count;
      // no child label, role, ID, action or enabled bit is invented.
      if (isFind) {
        const find = data.menu.children.find(n => n.AXTitle === 'Edit').children[0].children.find(n => n.AXTitle === itemTitle);
        find.AXTitle = 'Find';
        find.children = [{ AXRole: 'AXMenu', children: Array.from({ length: 7 }, () => ({})) }];
      }
      async function run(scenario) {
        const client = createMacDriverClient({ platform: 'darwin',
          requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'inputGateState', 'personState', 'click'],
          prepare: async () => ({ status: 'ready', build: info.build, spawn: ({ nonce }) => {
            const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
            child.stdin.write(JSON.stringify(data) + '\n'); return child;
          } }) });
        const driver = client;
        let safety;
        try {
          const inputRegistrar = await prepareMacInputRegistrar(driver, info.build);
          safety = createMacSafety({ driver, inputRegistrar,
            lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: () => true,
            policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 999, path: '/fixture/host' }],
            permissions: { app() {}, page() {}, sitesLimited: () => false } });
          safety.setPolicy({ checkPause() {}, menuReadRequests: () => [], beforeAction: async ({ args, personToken }) => {
            // A named request is still required by the existing submenu guard.
            // Supply it at policy admission, after the numbered row was bound.
            if (isFind) await driver.request('fixtureRequestFind', {});
            return { args, personToken };
          } });
          const reads = createMacReadState();
          let current, cell = 0, snapshots = [];
          const observe = result => { snapshots.push(reads.read(result)); };
          const context = () => ({ cell, observe, beforeRequest: (method, params) => assertCurrent(reads, method, params, cell), fullTree: params => reads.fullTree(params) });
          const deliver = (hideFrom) => {
            const snapshot = snapshots.at(-1);
            const shown = hideFrom === undefined ? current.text : current.text.slice(0, current.text.indexOf('\n\t\t\t' + hideFrom + ' ')) +
              '\nsleight: 99 tree lines omitted.';
            const display = reads.prepareDisplay([{ type: 'text', text: shown }], snapshots,
              { compact: false, projections: new Map([[snapshot, shown]]) });
            display.commit(); reads.finishCell(cell); snapshots = []; cell++;
          };
          current = await safety.request('getApp', { selector: appId }); observe(current); deliver();
          const click = async n => {
            current = await safety.request('click', { ...binding, readId: current.readId, args: [n] }, context());
            reads.returnToCell(snapshots.at(-1), cell); return current;
          };
          const menuNumber = Number(new RegExp('^\\t(\\d+) ' + menuTitle + '(?:,|$)', 'm').exec(current.text)[1]);
          await click(menuNumber);
          current = await safety.request('getAXState', binding, context()); observe(current);
          reads.returnToCell(snapshots.at(-1), cell);
          // The helper returns offsets. Name the row from the same projection the runtime delivers.
          current = reads.projectReply(current, snapshots.at(-1));
          const row = current.text.split('\n').find(line => line.includes(' menu item ') && line.includes(itemTitle));
          assert.ok(row, recording + ': inspected row');
          const number = Number(row.trimStart().split(' ')[0]);
          assert.equal((await driver.request('fixtureStats', {})).retained, false);
          if (scenario !== 'same-cell') deliver(scenario === 'unshown' ? number : undefined);
            const result = await click(number);
            assert.equal(result.semantics, 'menu-accessibility');
            assert.deepEqual((await driver.request('fixtureStats', {})).presses, [isFind ? 'Find' : itemTitle]);
        } finally { await safety?.close(); await client.close(); }
      }
      for (const scenario of ['next-cell', 'same-cell', 'unshown']) {
        await t.test(recording + ' ' + scenario, () => run(scenario));
      }
    }
  });
