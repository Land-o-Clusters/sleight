import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { nativeReadReceipt, nativeReadSubtrees } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { calculatorTree, recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';

const expected = [[1, 28, 7], [2, 28, 7], [2, 28, 7], [3, 28, 7], [3, 28, 7], [3, 28, 7]];
const onlyNumbers = {
  axCalls: 0, axMs: 0, otherCalls: 0,
  ...Object.fromEntries(['bind', 'window', 'menu', 'digest', 'keyboard']
    .flatMap(part => [[part + 'Calls', 0], [part + 'Ms', 0]])),
  truncationCounts: { 'repeated-node': expected.length },
};

test('the private receipt accepts only bounded numeric repeat measurements', () => {
  const receipt = nativeReadReceipt({ ...onlyNumbers, repeatParents: expected });
  assert.deepEqual(receipt.repeatParents, expected);
  for (const repeatParents of [
    [], expected.slice(1), [...expected, expected[0]], [...expected.slice(1), [1, 28, 7, 0]],
    [...expected.slice(1), [0, 28, 7]], [...expected.slice(1), [4, 28, 7]],
    [...expected.slice(1), [1, 'PRIVATE', 7]], [...expected.slice(1), [1, 28, true]],
    [...expected.slice(1), [1, 28, 256]], [...expected.slice(1), [1, 28, 0.1]],
    [...expected.slice(1), [1, 28, -1]],
  ]) assert.equal(nativeReadReceipt({ ...onlyNumbers, repeatParents }).repeatParents, undefined);
});

test('cut diagnostics report the same AXParent samples when private tracing is enabled',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const dir = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gtr2-')));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let source = macDriverSource();
    // The fixture provider normally assigns a distinct path to every listing.
    // Give the duplicate the original object's identity, as CFEqual does live.
    const fixturePath = 'path: path + "/\\($0.offset)"';
    assert.equal(source.split(fixturePath).length, 2);
    source = source.replace(fixturePath, 'path: $0.element["gtr2Path"] as? String ?? (path + "/\\($0.offset)")');
    const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    const harness = await readFile(new URL('./fixtures/glr1s-value.swift', import.meta.url), 'utf8');
    const swift = join(dir, 'fixture.swift'), binary = join(dir, 'fixture');
    stageSwiftFixture(import.meta.url, swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(dir, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);

    // Calculator history, rows 1 to 9 from tests/fixtures/calculator-tree.txt.
    // The duplicates, AXParent responses and one foreign PID are injected.
    const fixture = recordedFixture(calculatorTree);
    Object.assign(fixture.windows[0], { bundleId: fixture.apps[0].id, secureInput: false });
    const split = fixture.trees[7].children[0], scroll = split.children[0], list = scroll.children[0];
    assert.deepEqual([split.AXRole, scroll.AXRole, list.AXRole], ['AXSplitGroup', 'AXScrollArea', 'AXList']);
    list.key = 'first'; scroll.key = 'second'; split.key = 'third';
    const parentResponses = [{ key: list.key }, { key: scroll.key }, { key: split.key }, { axError: -25204 }, undefined];
    for (const [index, AXParent] of parentResponses.entries()) {
      const row = list.children[index];
      assert.equal(row.AXRole, 'AXRow');
      scroll.children.push({ ...row, AXParent, gtr2Path: '7/0/0/0/' + index });
    }
    const foreign = list.children[parentResponses.length];
    assert.equal(foreign.AXRole, 'AXRow');
    foreign.pid = 43;
    scroll.children.push({ ...foreign, AXParent: { key: list.key }, gtr2Path: '7/0/0/0/' + parentResponses.length });

    async function read(enabled, privateTrace) {
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce,
            SLEIGHT_DRIVER_REPEAT_TRACE: enabled ? '1' : '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(fixture) + '\n');
          return child;
        } }) });
      const binding = { windowId: '7', processStart: '1.2' };
      if (!privateTrace) {
        try { return await client.request('getAXState', binding); }
        finally { await client.close(); }
      }
      const driver = { ...client, get helperGeneration() { return client.helperGeneration; },
        request(method, params, options) {
          // The fixture reader never enables the renderer.
          if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
          return client.request(method, params, options);
        } };
      const runtime = createOwnRuntime({ driver, privateTrace,
        lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
        approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
        ancestry: () => [{ pid: 90, path: '/fixture/host' }],
        permissions: { app() {}, page() {}, sitesLimited: () => false } });
      try {
        await runtime.safety.request('getApp', { selector: 'Calculator' });
        return await runtime.safety.request('getAXState', binding);
      } finally { await runtime.close(); }
    }
    const plain = await read(false), measured = await read(true);
    assert.deepEqual(nativeReadReceipt(measured.receipt).repeatParents, expected);
    assert.equal(plain.receipt.repeatParents, undefined);
    assert.equal(measured.truncated, true);
    assert.equal(measured.text, plain.text);
    assert.deepEqual(measured.receipt.truncationCounts, { 'foreign-pid': 1, 'repeated-node': expected.length });
    assert.deepEqual(measured.incompleteSubtrees, plain.incompleteSubtrees);
    assert.deepEqual(nativeReadSubtrees(measured), nativeReadSubtrees(plain));
    // The unrecognized second lister keeps every cut. The walk samples
    // the same parents with and without private tracing.
    assert.equal(measured.receipt.windowCalls, plain.receipt.windowCalls);
    const trace = [];
    const runtime = await read(true, (direction, entry) => trace.push({ direction, entry }));
    assert.equal(runtime.receipt.repeatParents, undefined);
    assert.deepEqual(trace.filter(row => row.direction === 'native-read-repeat-parents').at(-1), {
      direction: 'native-read-repeat-parents', entry: { readId: runtime.readId, repeatParents: expected },
    });
  });
