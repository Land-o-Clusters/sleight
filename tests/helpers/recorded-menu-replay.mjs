import assert from 'node:assert/strict';
import { liveMenuReplay } from './ggate-menu-replay.mjs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../../bench/swift-cache.mjs';
import { macDriverBuildInfo } from '../../plugins/sleight/lib/mac-driver/build.mjs';
import { macDriverReplaySource } from './ggate-replay-source.mjs';
import { createMacDriverClient } from '../../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety } from '../../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { recordedFixture } from '../fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
export async function menuReplay(t) {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gmd1-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = macDriverReplaySource(), info = macDriverBuildInfo(original);
  const helper = await readFile(new URL('../fixtures/gmn1-menu.swift', import.meta.url), 'utf8');
  const source = original.replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
  const at = source.lastIndexOf('\ndriverMain()'); assert.ok(at > 0);
  const path = join(root, 'control.swift'), executable = join(root, 'control');
  await writeFile(path, liveMenuReplay(source.slice(0, at), helper));
  const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', executable],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compiled.status, 0, compiled.stderr);

  async function run(recording, scenario) {
    const [file, menu, label] = recording;
    const text = await readFile(new URL('../fixtures/' + file, import.meta.url), 'utf8');
    const data = recordedFixture(text), app = file.includes('word') ? 'com.microsoft.Word' : 'com.apple.TextEdit';
    data.apps[0].id = data.windows[0].bundleId = app;
    function prepare(node) {
      if (['AXMenuBarItem', 'AXMenuItem'].includes(node.AXRole)) node.actions = ['AXPress'];
      if (node.AXTitle === 'Find (submenu, 7 items)') {
        node.AXTitle = 'Find'; node.children = [{ AXRole: 'AXMenu', children: Array.from({ length: 7 }, () => ({})) }];
      }
      node.children?.forEach(prepare);
    }
    prepare(data.menu);
    if (scenario === 'disabled') data.validateOnOpen = [];
    if (scenario === 'open-disabled') {
      data.validateOnOpen = [];
      const bar = data.menu.children.find(node => node.AXTitle === menu);
      bar.AXExpanded = bar.AXSelected = bar.children[0].AXExpanded = true;
    }
    const driver = createMacDriverClient({ platform: 'darwin',
      requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'inputGateState', 'personState', 'click'],
      prepare: async () => ({ status: 'ready', build: info.build, spawn: ({ nonce }) => {
        const child = spawn(executable, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(data) + '\n'); return child;
      } }) });
    let safety;
    try {
      const inputRegistrar = await prepareMacInputRegistrar(driver, info.build);
      safety = createMacSafety({ driver, inputRegistrar,
        lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: () => true,
        policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 999, path: '/fixture/host' }],
        permissions: { app() {}, page() {}, sitesLimited: () => false } });
      let leaf;
      safety.setPolicy({ checkPause() {}, menuReadRequests: () => [menu], beforeAction: async action => {
        if (scenario === 'decline' && action.args[0] === leaf) throw Object.assign(new Error('Declined'), { code: 'POLICY_REFUSED' });
        return { args: action.args, personToken: action.personToken };
      } });
      let current = await safety.request('getApp', { selector: app });
      const click = async number => current = await safety.request('click', { ...binding, readId: current.readId, args: [number] });
      if (scenario !== 'open-disabled') {
        const title = Number(new RegExp('^\\t(\\d+) ' + menu + '(?:,|$)', 'm').exec(current.text)[1]);
        await click(title);
        current = await safety.request('getAXState', binding);
      }
      const row = current.text.split('\n').find(line => line.includes(' menu item ') && line.includes(label));
      assert.ok(row, file + ': target disclosed');
      leaf = Number(row.trimStart().split(' ')[0]);
      if (scenario === 'stop') await driver.request('fixtureArmStop', {});
      if (scenario === 'person') await driver.request('fixturePersonInput', {});
      if (scenario === 'stop' || scenario === 'decline') {
        await assert.rejects(click(leaf), { code: scenario === 'stop' ? 'USER_STOPPED' : 'POLICY_REFUSED' });
        const stats = await driver.request('fixtureStats', {});
        assert.deepEqual(stats.presses, []);
        assert.deepEqual(stats.openedMenus, []);
        return;
      }
      const result = await click(leaf), stats = await driver.request('fixtureStats', {});
      assert.equal(result.semantics, 'menu-accessibility');
      assert.deepEqual(stats.presses, [label], 'recorded command pressed once');
      assert.deepEqual(stats.openedMenus, [], 'no parent press');
    } finally { await safety?.close(); await driver.close(); }
  }
  return run;
}
