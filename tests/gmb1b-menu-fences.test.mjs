import test from 'node:test';
import assert from 'node:assert/strict';
import { liveMenuReplay } from './helpers/ggate-menu-replay.mjs';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { validateMacRead } from '../plugins/sleight/lib/repl/arguments.mjs';
import { createCua } from '../plugins/sleight/lib/repl/cua.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
const tableRow = /\d+ menu item .*Table…/;
const fences = {
  sequence: ['disclosure.sequence == person.inputSequence()', 'true'],
  root: ['map.root.same(bound.root), let disclosure', 'true, let disclosure'],
  process: ['map.processStart == bound.window["processStart"] as? String,\n', 'true,\n'],
  readId: ['driverInteger(params["menuReadId"]) == map.id, !map.truncated,', 'true, !map.truncated,'],
};

test('model read options reject parent-only menuReadId', () => {
  assert.doesNotThrow(() => validateMacRead('getAXState', [{ depth: 64 }]));
  for (const value of [1, 2, 0, -1, '1', null]) {
    assert.throws(() => validateMacRead('getAXState', [{ menuReadId: value }]),
      { code: 'SLEIGHT_API_MISUSE', delivery: 'not-sent', retry: 'safe' });
  }
});

test('model code cannot forward menuReadId through the real Mac facade', async () => {
  const data = recordedFixture(await readFile(new URL('./fixtures/gmb1-textedit-format.txt', import.meta.url), 'utf8'));
  const calls = [];
  const cua = createCua({ platform: 'darwin', write() {}, emitImage() {}, request: async (method, params) => {
    calls.push({ method, params });
    assert.equal(method, 'getApp', 'invalid model read must never reach the parent');
    // The parent supplies these verified acquisition fields, not AX.
    return { window: { ...data.windows[0], bundleId: 'com.apple.TextEdit', identityVerified: true }, readId: 1, text: 'Fixture' };
  } });
  await assert.rejects(runInNewContext('(async () => { const app = await cua.getApp("TextEdit"); await app.getAXState({ menuReadId: 1 }); })()',
    { cua }, { timeout: 1000 }), error => {
    assert.equal(error.code, 'SLEIGHT_API_MISUSE');
    assert.equal(error.delivery, 'not-sent');
    assert.match(error.stack, /validateMacRead/);
    return true;
  });
  assert.deepEqual(calls.map(row => row.method), ['getApp']);
});

test('GMB1B native disclosure fences and real consequential-menu policy',
  { skip: process.platform !== 'darwin', timeout: 900000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gmb1b-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const original = macDriverReplaySource(), info = macDriverBuildInfo(original);
    let helper = await readFile(new URL('./fixtures/gmn1-menu.swift', import.meta.url), 'utf8');
    const anchor = 'var previous = 0';
    assert.equal(helper.split(anchor).length, 2);
    helper = helper.replace(anchor, `
// Test-only retained-map corruption isolates one continuation fence. The
// recorded inventory and each element's live node/root/identity stay intact.
runtime.register(method: "fixtureInspect") { request, core in
    let map = core.maps["7"]!
    let title = map.elements.values.first { $0.role == "AXMenuBarItem" && $0.label == "Format" }!
    let window = (core.inventory.fixture!["windows"] as! [DriverObject])[0]
    try core.menuInspection.record(title, window: window, sequence: personSequence, inventory: core.inventory)
    return [:]
}
runtime.register(method: "fixtureFence") { request, core in
    let kind = (request.params["args"] as! [String])[0]
    let old = core.maps["7"]!
    let root = kind == "root" ? DriverNode(fake: old.root.fake!, path: "replaced-root") : old.root
    var map = DriverReadMap(id: old.id, processStart: kind == "process" ? "old-process" : old.processStart,
        root: root, elements: old.elements)
    map.truncated = old.truncated; map.menuDisclosure = old.menuDisclosure
    core.maps["7"] = map
    if kind == "sequence" { personSequence += 1 }
    return [:]
}
` + anchor);
    const binaries = new Map();
    async function binary(variant = '') {
      if (binaries.has(variant)) return binaries.get(variant);
      let source = original.replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
      if (variant) {
        const [from, to] = fences[variant];
        assert.equal(source.split(from).length, 2, 'unique native fence anchor: ' + variant);
        source = source.replace(from, to);
      }
      const at = source.lastIndexOf('\ndriverMain()'); assert.ok(at > 0);
      const path = join(root, (variant || 'control') + '.swift'), output = join(root, variant || 'control');
      await writeFile(path, liveMenuReplay(source.slice(0, at), helper));
      const result = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', output],
        { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
      assert.equal(result.status, 0, result.stderr);
      t.diagnostic('nativeVariant=' + (variant || 'control') + ' bytes=' + (await stat(output)).size);
      binaries.set(variant, output); return output;
    }
    const formatText = await readFile(new URL('./fixtures/gmb1-textedit-format.txt', import.meta.url), 'utf8');
    // gkb1d notes-table T:74. Only AXPress is an inert test sink.
    function inventory(text = formatText) {
      const data = recordedFixture(text);
      data.apps[0].id = data.windows[0].bundleId = 'com.apple.TextEdit';
      function actions(node) {
        if (node.AXRole === 'AXMenuItem') node.actions = ['AXPress'];
        for (const child of node.children ?? []) actions(child);
      }
      actions(data.menu); return data;
    }
    async function clientFor(data, variant, run) {
      const executable = await binary(variant);
      const driver = createMacDriverClient({ platform: 'darwin',
        requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'inputGateState', 'personState', 'click'],
        prepare: async () => ({ status: 'ready', build: info.build, spawn: ({ nonce }) => {
          const child = spawn(executable, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(data) + '\n'); return child;
        } }) });
      try { return await run(driver); } finally { await driver.close(); }
    }
    async function fenceCase(kind, variant = '') {
      return clientFor(inventory(), variant, async driver => {
        // The native title request discloses Format without any input. A plain
        // read consumes the active bank and leaves only the latest disclosure.
        await driver.request('getAXState', binding);
        await driver.request('fixtureInspect', {});
        const shown = await driver.request('getAXState', binding);
        assert.match(shown.text, tableRow);
        assert.equal((await driver.request('fixtureStats', {})).retained, false);
        let menuReadId = shown.readId;
        if (kind === 'readId') {
          const latest = await driver.request('getAXState', { ...binding, menuRequests: [], menuReadId });
          assert.match(latest.text, tableRow);
          assert.ok(latest.readId > menuReadId, 'send a genuinely older disclosed read ID');
        } else await driver.request('fixtureFence', { args: [kind] });
        const next = await driver.request('getAXState', { ...binding, menuRequests: [], menuReadId });
        assert.doesNotMatch(next.text, tableRow, 'fence ' + kind + ' must hide Table');
        // An ordinary collapsed read replaces the disclosure; replay cannot
        // resurrect it even when the new read ID is supplied on a later hop.
        const replay = await driver.request('getAXState', { ...binding, menuReadId: next.readId });
        assert.doesNotMatch(replay.text, tableRow, 'retired disclosure must stay absent');
        assert.deepEqual((await driver.request('fixtureStats', {})).presses, []);
      });
    }
    for (const kind of Object.keys(fences)) await t.test('native ' + kind + ' fence; exact mutant failure', async () => {
      await fenceCase(kind);
      await assert.rejects(fenceCase(kind, kind), error => {
        assert.equal(error.code, 'ERR_ASSERTION', error.stack);
        assert.equal(error.operator, 'doesNotMatch');
        assert.equal(error.message, 'fence ' + kind + ' must hide Table');
        assert.match(error.actual, tableRow);
        assert.equal(String(error.expected), String(tableRow));
        return true;
      });
      t.diagnostic('killed native mutant=' + kind + ' at expected Table-disclosure assertion');
    });

    // D157 strip (strip1a): a disabled menu item (Edit > Delete) no longer refuses with ELEMENT_DISABLED, so the
    // reprinted-versus-opened parity case for that refusal is gone.
  });
