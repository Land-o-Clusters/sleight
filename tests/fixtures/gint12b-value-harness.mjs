import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../../bench/swift-cache.mjs';
import { macDriverReplaySource, recordSemanticValueWrite } from '../helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../../plugins/sleight/lib/mac-driver/client.mjs';
import { recordedFixture } from './mac-driver-recorded-tree.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
export async function valueHarness(t, { gated = false } = {}) {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gint12b-value-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  let source = macDriverReplaySource();
  if (!gated) {
    source = recordSemanticValueWrite(source);
  }
  const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
  let harness = await readFile(new URL('./glr1s-value.swift', import.meta.url), 'utf8');
  const replace = (before, after) => {
    assert.ok(harness.includes(before), before);
    harness = harness.replace(before, after);
  };
  replace('var lastPath = ""', 'var lastPath = ""\nvar chainWalks = 0, parentReads = 0, attributeReads = 0');
  replace('var lastPath = ""', 'var lastPath = ""\nvar gateReceiverMs = [Double]()');
  replace('let access = DriverSemanticAccess(attributes: { node, names, request in', `let access = DriverSemanticAccess(attributes: { node, names, request in
    attributeReads += 1
    if node.path == "7", names.contains(kAXRoleAttribute) { chainWalks += 1 }`);
  replace('parent: { current, _ in', 'parent: { current, _ in\n    parentReads += 1');
  replace('guards = 0; valueReads = 0', 'guards = 0; valueReads = 0; chainWalks = 0; parentReads = 0; attributeReads = 0; gateReceiverMs = []');
  replace('["writes": writes, "guards": guards,', '["chainWalks": chainWalks, "parentReads": parentReads, "attributeReads": attributeReads, "gateReceiverMs": gateReceiverMs, "writes": writes, "guards": guards,');
  if (gated) {
    // The startup JSON depth limit is independent of the native AX tree depth.
    const decodeFixture = 'let data = try DriverJSON.decode(Data(readLine()!.utf8))';
    replace(decodeFixture, `var data = try DriverJSON.decode(Data(readLine()!.utf8))
if let chain = data.removeValue(forKey: "fixtureValueChain") as? [DriverObject], let field = chain.first {
    var trees = data["trees"] as! DriverObject
    var root = trees["7"] as! DriverObject
    root["children"] = [chain.dropFirst().reduce(field) { child, parent in
        var group = parent
        group["children"] = [child]
        return group
    }]
    trees["7"] = root
    data["trees"] = trees
}`);
    const wireRequest = 'let request = try DriverRequest(raw, nonce: nonce, previous: previous); previous = request.id';
    replace(wireRequest, wireRequest + '\n    if request.isAction { request.inputRelease = runtime.inputRelease }');
  }
  const swift = join(bank, 'value.swift'), binary = join(bank, 'value');
  await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', ...(gated ? ['-D', 'SLEIGHT_DRIVER_FIXTURES'] : []),
    '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
    { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  assert.equal(compile.status, 0, compile.stderr);
  t.diagnostic(`inertValueBinaryBytes=${(await stat(binary)).size}`);
  // glr1e-live/safari-haiku-form-travel-G-r1/transcript.jsonl:99 supplies
  // the window, field, split-group role, labels, settable flag and inventory adapter.
  // Repeating those groups into a 30-node chain is an adversarial depth case.
  // No focus relation or AXWindowNumber is invented.
  const text = await readFile(new URL('./glr1e2-safari-form-travel.txt', import.meta.url), 'utf8');
  const recorded = recordedFixture(text);
  function find(node, predicate) {
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
  }
  const field = find(recorded.trees[7], node => node.AXRole === 'AXTextField' && node.AXTitle === 'Reference code');
  const group = find(recorded.trees[7], node => node.AXRole === 'AXSplitGroup');
  assert.ok(field); assert.ok(group);
  return async ({ depth = 30, control = {}, staleRead = false, wrongProcess = false, value = 'lane text 😀', rootTitle, ancestorNames = [] } = {}) => {
    assert.ok(Number.isInteger(depth) && depth >= 2 && depth <= 65);
    const fixture = structuredClone(recorded);
    fixture.windows[0].bundleId = fixture.apps[0].id;
    fixture.windows[0].secureInput = false;
    // GBF1's Safari form-travel transcript, row 77, shows this Reference
    // code field with a readable value after the first confirmed write.
    let chain = { ...structuredClone(field), AXValue: 'p01', AXEditable: field.settable === true };
    if (gated) fixture.fixtureValueChain = [chain];
    const names = new Map(ancestorNames);
    for (let i = 0; i < depth - 2; i++) {
      const parent = { ...structuredClone(group), children: gated ? [] : [chain] };
      if (names.has(i + 1)) parent.AXTitle = names.get(i + 1);
      if (gated) fixture.fixtureValueChain.push(parent);
      chain = parent;
    }
    fixture.trees[7].children = gated ? [] : [chain];
    if (rootTitle !== undefined) {
      fixture.trees[7].AXTitle = rootTitle;
      fixture.windows[0].title = rootTitle;
    }
    const path = '7' + '/0'.repeat(depth - 1);
    const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'setValue', 'fixtureControl', 'fixtureStats'],
      prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
        const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
      } }) });
    try {
      const read = await client.request('getAXState', binding);
      assert.equal(read.truncated, false);
      const row = read.text.split('\n').find(line => /text field .*Reference code/.test(line));
      assert.ok(row, read.text);
      const number = Number(/^\s*(\d+) /.exec(row)[1]);
      await client.request('fixtureControl', { args: [{ path, ...control }] });
      const personToken = (await client.request('personState', binding)).token;
      let result, error;
      try { result = await client.request('setValue', {
        ...binding, readId: read.readId + (staleRead ? 50 : 0), args: [number, value], personToken,
        ...(wrongProcess ? { processStart: '123.456' } : {}),
      }); }
      catch (fault) { error = fault; }
      return { result, error, stats: await client.request('fixtureStats'), path };
    } finally { await client.close(); }
  };
}
