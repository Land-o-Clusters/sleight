import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { waitForMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createOwnRuntime, prepareOwnRuntimeHost } from '../plugins/sleight/lib/runtime-select.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { decisions } from './fixtures/operation-runtime.mjs';

const frame = { x: 0, y: 0, width: 400, height: 300 };
const ids = ['AllClear', 'Three', 'Six', 'Multiply', 'Seven', 'Nine', 'Equals'];
const fixture = {
  apps: [{ id: 'test.fixture', name: 'Fixture', pid: 42, processStart: '1.2' }],
  windows: [{ windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.fixture', app: 'Fixture', title: 'Draft', bounds: frame,
    onScreen: true, layer: 0, hidden: false }],
  trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Draft', AXMinimized: false, AXFullScreen: false, pid: 42, frame,
    children: [{ AXRole: 'AXStaticText', AXValue: '0', pid: 42, frame }, ...ids.map(id => ({ AXRole: 'AXButton',
      AXIdentifier: id, AXTitle: id, AXEnabled: true, pid: 42, frame: { x: 10, y: 10, width: 20, height: 20 } }))] } },
  menu: { AXRole: 'AXMenuBar', pid: 42, children: [{ AXRole: 'AXMenuBarItem', AXTitle: 'View', pid: 42,
    children: [{ AXRole: 'AXMenu', pid: 42, children: Array.from({ length: 195 }, (_, i) => ({
      AXRole: 'AXMenuItem', AXTitle: 'Fixture item ' + i, AXEnabled: true, pid: 42, frame })) }] }] },
};

test('seven recorded click targets return native send, settle and post-read timings',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gls1-timing-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    let source = macDriverSource();
    if (process.env.GLS1_TIMING_MUTANT === 'settle') {
      const anchor = 'if request.operation == \"getAXState\", request.params[\"read\"] as? String == \"full\"';
      assert.ok(source.includes(anchor)); source = source.replace(anchor, 'if false, request.operation == \"getAXState\", request.params[\"read\"] as? String == \"full\"');
    }
    if (process.env.GLS1_TIMING_MUTANT === 'native') source = source.replaceAll('result["timing"] = timing', '/* omit native timing */');
    const info = macDriverBuildInfo(source), at = source.lastIndexOf('\ndriverMain()');
    assert.ok(at > 0, 'the fixture must remove the production entry point before compiling');
    const path = join(root, 'timing.swift'), binary = join(root, 'driver'), dataPath = join(root, 'fixture.json');
    const recorder = await readFile(new URL('./fixtures/gated-pointer-recorder.swift', import.meta.url), 'utf8');
    await writeFile(path, source.slice(0, at) + '\n' + recorder + '\n' + await readFile(new URL('./fixtures/gls1-timing.swift', import.meta.url), 'utf8'));
    await writeFile(dataPath, JSON.stringify(fixture));
    let compiled = false;
    const host = await prepareOwnRuntimeHost({ lazy: true, driverOptions: { platform: 'darwin',
      requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'inputGateState', 'personState', 'click'],
      async prepare({ signal, onProgress }) {
        onProgress({ stage: 'compile', helper: 'glide-engine' });
        await new Promise((resolve, reject) => {
          const child = spawn('/usr/bin/xcrun', ['swiftc', ...process.env.GLS1_OPTIMIZE === '1' ? ['-O'] : [],
            '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
          { signal, timeout: 240000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
          let stderr = '';
          child.stdout.resume(); child.stderr.on('data', bytes => { stderr += bytes; });
          child.once('error', reject);
          child.once('close', code => code === 0 ? resolve() : reject(Error('fixture compiler: ' + stderr)));
        });
        compiled = true; onProgress({ stage: 'publish' });
        return { status: 'ready', origin: 'source', build: info.build, spawn: ({ nonce }) => spawn(binary, [dataPath], {
          env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) };
      } } });
    const runtime = createOwnRuntime({ ...host, stopControl: { beginGlideStop: async () => () => {}, close() {} },
      lease: { acquire: () => 'lease', grant: () => ({ token: 'lease' }), renewGrant() {}, renew() {}, release() {}, close() {} }, approve: () => true,
      policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 999, path: '/fixture/host' }],
      permissions: { app() {}, page() {}, sitesLimited: () => false } });
    t.after(() => runtime.close());
    runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args, personToken }) => ({ args, personToken }) });
    let id = 0, buffer = '';
    const pending = new Map();
    runtime.serverOut.on('data', bytes => {
      buffer += bytes;
      for (let lf; (lf = buffer.indexOf('\n')) >= 0;) {
        const message = JSON.parse(buffer.slice(0, lf)); buffer = buffer.slice(lf + 1);
        if (message.result) {
          runtime.safety.guardResult(message);
          message.result = runtime.safety.displayResult(message.id, message.result);
          runtime.safety.recordDelivery(message.result);
        }
        pending.get(message.id)?.(message.result); pending.delete(message.id);
      }
    });
    const call = (method, params) => new Promise(resolve => {
      pending.set(++id, resolve);
      runtime.serverIn.write(JSON.stringify({ id, method, params }) + '\n');
    });
    const js = (code, timeout_ms = 30000) => call('tools/call', { name: 'js', arguments: { code, timeout_ms } });
    const listingStart = performance.now();
    const listing = await call('tools/list');
    assert.ok(listing.tools.some(tool => tool.name === 'js'));
    assert.equal(compiled, false, 'tools/list waited for compilation');
    t.diagnostic('cold tools/list ms=' + (performance.now() - listingStart));
    const cold = await js('throw Error("must not evaluate")', 40);
    assert.match(JSON.stringify(cold.content), /DRIVER_PREPARING/);
    assert.doesNotMatch(JSON.stringify(cold.content), /REPL_TIMEOUT|must not evaluate/);
    await waitForMacInputRegistrar(host.inputRegistrar, host.driver, 240000);
    const first = await js('var app = await cua.getApp("Fixture"); await app.getAXState()');
    assert.notEqual(first.isError, true, JSON.stringify(first.content));
    const rows = decisions(first);
    assert.deepEqual(rows.map(row => row.op), ['getApp', 'getAXState']);
    assert.deepEqual(rows.filter(row => row.state).map(row => [row.op, row.state.window, row.state.title]),
      [['getAXState', '7', 'Draft']]);
    assert.ok(!first.content.some(item => /^Window: /m.test(item.text)));
    t.diagnostic('cold preparation receipt ' + JSON.stringify(first.timing) + ' binaryBytes=' + (await stat(binary)).size);
    const phasesBefore = await host.driver.request('fixtureStats', {});
    const result = await js(ids.map(id => `await app.click({id:${JSON.stringify(id)}});`).join('\n'));
    if (result.isError) t.diagnostic('seven-click result timing ' + JSON.stringify(result.timing));
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    assert.equal(result.timing.actions.length, 7);
    t.diagnostic('seven-click cell ms=' + result.timing.cellMs);
    for (const [index, row] of result.timing.actions.entries()) {
      assert.ok(row.sendMs > 0, 'missing native send timing');
      if (index === result.timing.actions.length - 1) {
        assert.ok(row.settleMs >= 55, 'the last action receives the bounded native quiet wait');
        assert.ok(row.postReadMs > 0, 'one end-of-cell post read');
        const [read] = row.postReads;
        assert.equal(read.nativeSettle.reason, 'quiet');
        assert.equal(read.nativeSettle.quietBasis, 'notification-none');
        assert.equal(read.nativeSettle.capMs, 180);
        assert.equal(read.nativeSettle.digestComplete, true);
        assert.ok(Math.abs(read.elapsedMs - read.nativeSettleMs - read.fullReadMs -
          read.loadingPollMs - read.typingPollMs - read.overheadMs) < 0.01);
        assert.ok(read.elapsedMs <= result.timing.cellMs);
      } else { assert.equal(row.settleMs, 0); assert.equal(row.postReadMs, 0); }
    }
    t.diagnostic('seven-click phase ms ' + JSON.stringify(result.timing.actions.map((row, i) => ({ id: ids[i], ...row }))));
    const phasesAfter = await host.driver.request('fixtureStats', {});
    assert.equal(phasesAfter.clicks, 7);
    assert.equal(phasesAfter.reads - phasesBefore.reads, 1, 'one final observation');
    assert.equal(phasesAfter.settles - phasesBefore.settles, 1, 'one final native settle phase');
    await host.driver.request('fixtureEnableChanges', {});
    const read = await runtime.safety.request('getAXState', { windowId: '7', processStart: '1.2' });
    const cell = { cell: 'explicit-read' };
    const full = await runtime.safety.request('click', { windowId: '7', processStart: '1.2', readId: read.readId,
      args: [{ id: 'Equals' }], read: 'full' }, cell);
    assert.equal(full.settled, true);
    assert.ok(full.timing.settleMs >= 55);
    assert.ok(full.timing.postReadMs > 0);
    assert.match(full.text, /^\t1 text 8$/m);
    assert.equal(full.timing.nativeSettle.quietBasis, 'digest');
    t.diagnostic('explicit full-read control ' + JSON.stringify(full.timing));
    const binding = { windowId: '7', processStart: '1.2', read: 'full', settleCapMs: 1500 };
    for (const scenario of [
      { delayMs: -1, elapsedMs: 60, reason: 'quiet', value: /^\t1 text 8$/m, prior: true, basis: 'stable-digest' },
      { delayMs: 380, elapsedMs: 540, reason: 'quiet', value: /42/, prior: true },
      { delayMs: 550, elapsedMs: 660, reason: 'quiet', value: /\bsheet\b/i, sheet: true },
      { delayMs: 1500, elapsedMs: 1200, reason: 'busy-cap', value: /^\t1 text 42$/m, prior: true },
    ]) await t.test('full protocol read after delay ' + scenario.delayMs, async () => {
      await host.driver.request('fixtureDelayedChange', { args: [scenario.delayMs, scenario.sheet ?? false, scenario.delayMs === 1500 ? '43' : '42'] });
      const reply = await host.driver.request('getAXState', { ...binding,
        ...scenario.prior ? { settlePriorEffect: true } : {} });
      assert.equal(reply.nativeSettle.reason, scenario.reason);
      assert.equal(reply.nativeSettle.elapsedMs, scenario.elapsedMs);
      assert.equal(reply.nativeSettle.capMs, scenario.delayMs < 0 ? 180 : 1200);
      assert.equal(reply.nativeSettle.quietBasis, scenario.basis ?? (scenario.reason === 'quiet' ? 'digest' : undefined));
      assert.equal(reply.settled, scenario.reason === 'quiet');
      assert.match(reply.text, scenario.value);
    });

    await assert.rejects(runtime.safety.request('click', { windowId: '7', processStart: '1.2', readId: full.readId,
      args: [999999] }, cell), error => {
      assert.equal(error.delivery, 'not-sent');
      assert.ok(error.timing.sendMs > 0, 'native refusal lost its measured send phase');
      assert.equal(error.timing.settleMs, 0); assert.equal(error.timing.postReadMs, 0);
      return true;
    });
  });
