import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverReplaySource, recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createActionLedger, setValueErrorStep } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GFX1F fresh field failures through the real native client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gfx1f-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const source = recordSemanticValueWrite(macDriverReplaySource()), build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    let harness = await readFile(new URL('./fixtures/glr1s-value.swift', import.meta.url), 'utf8');
    harness = harness.replace('let access = DriverSemanticAccess', `
var fieldReads = 0, parentReads = 0, pauses = [Double]()
func providerFailure(_ request: DriverRequest) throws {
    let code = control["axError"] as? Int ?? -25204
    _ = try DriverNode(fake: [kAXRoleAttribute: ["axError": code]], path: "fault")
        .attributes([kAXRoleAttribute], request: request, strict: true)
}
let access = DriverSemanticAccess`);
    harness = harness.replace('    if names.contains(kAXValueAttribute) {', `
    if node.path == "7/0/0", names.contains("AXPlaceholderValue") {
        fieldReads += 1
        if control["source"] as? String == "read", fieldReads <= (control["failures"] as? Int ?? 1) {
            try providerFailure(request)
        }
    }
    if names.contains(kAXValueAttribute) {`);
    harness = harness.replace('return try DriverNode(fake: records[node.path] ?? [:], path: node.path).attributes(names, request: request, strict: true)', `
    var attrs = try DriverSemanticAccess.system.attributes(DriverNode(fake: records[node.path] ?? [:], path: node.path), names, request)
    if node.path == "7/0/0", names.contains("AXPlaceholderValue"), let raw = control["rawSubrole"] as? String {
        if raw == "error" {
            var failure = AXError.cannotComplete
            attrs[kAXSubroleAttribute] = AXValueCreate(.axError, &failure)!
        } else {
            var point = CGPoint(x: 1, y: 2)
            attrs[kAXSubroleAttribute] = AXValueCreate(.cgPoint, &point)!
        }
    }
    return attrs`);
    harness = harness.replace('parent: { current, _ in', `parent: { current, request in
    if current.path == "7/0/0" {
        parentReads += 1
        if control["source"] as? String == "parent", parentReads <= (control["failures"] as? Int ?? 1) {
            try providerFailure(request)
        }
    }`);
    harness = harness.replace('    try core.checkPersonBeforeInput(request)\n})', `
    try core.checkPersonBeforeInput(request)
}, pause: { seconds in
    pauses.append(seconds)
    Thread.sleep(forTimeInterval: seconds)
    if let patch = control["afterPause"] as? DriverObject { change("7/0/0", patch) }
    if control["loseReadOnPause"] as? Bool == true { core.maps.removeValue(forKey: "7") }
    if let map = core.maps["7"], control["loseWindowOnPause"] as? Bool == true {
        core.maps["7"] = DriverReadMap(id: map.id, processStart: map.processStart,
            root: DriverNode(fake: [:], path: "other"), elements: map.elements)
    }
    if let map = core.maps["7"], control["loseProcessOnPause"] as? Bool == true {
        core.maps["7"] = DriverReadMap(id: map.id, processStart: "9.9", root: map.root, elements: map.elements)
    }
})`);
    harness = harness.replace('result: try runtime.handle(request)', `result: try runtime.handle(
        request.method == "setValue" && control["shortDeadline"] as? Bool == true
            ? DriverRequest(copying: request, method: request.method, params: request.params, reserving: max(0, request.remaining - 0.030))
            : request)`);
    harness = harness.replace('"path": lastPath]', '"path": lastPath, "fieldReads": fieldReads, "parentReads": parentReads, "pauses": pauses]');
    const swift = join(bank, 'fixture.swift'), binary = join(bank, 'fixture');
    await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);
    t.diagnostic(`inertBinaryBytes=${(await stat(binary)).size}`);
    // rel200-e5-gint13b/native-haiku-textedit-replace-save-G-r1/transcript.jsonl:8.
    // Roles, IDs, labels, flags and parent edges come from this recording.
    // Inventory/geometry use recordedFixture; AXWindowNumber stays absent.
    // All errors and changes below are explicit provider faults, not recorded AX fields.
    const fixture = recordedFixture(await readFile(new URL('./fixtures/gfx1-textedit-replace-save.txt', import.meta.url), 'utf8'));
    fixture.apps[0].id = 'com.apple.TextEdit';
    Object.assign(fixture.windows[0], { bundleId: 'com.apple.TextEdit', secureInput: false });
    const binding = { windowId: '7', processStart: '1.2' };
    async function attempt(control) {
      const client = createMacDriverClient({ platform: 'darwin',
        requiredMethods: ['getAXState', 'setValue', 'fixtureControl', 'fixtureStats'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
        } }) });
      try {
        const read = await client.request('getAXState', binding);
        assert.match(read.text, /2 text entry area .*ID: First Text View/);
        await client.request('fixtureControl', { args: [{ path: '7/0/0', ...control }] });
        const personToken = (await client.request('personState', binding)).token;
        let result, error;
        try { result = await client.request('setValue', { ...binding, readId: read.readId, personToken, args: [2, 'replacement\n'] }); }
        catch (fault) { error = fault; }
        return { result, error, stats: await client.request('fixtureStats') };
      } finally { await client.close(); }
    }
    // strip1a deleted the setValue field reads before the write, with their one transient-fault retry and pause, so the
    // retry cases are gone. setValue now sends without a readback (sent-unverified).
    await t.test('subrole errors are optional while malformed values still refuse with a fixed label', async () => {
      for (const control of [
        { immediate: { AXSubrole: { axError: -25204 } } },
        { immediate: { AXSubrole: { axError: -25200 } } },
        { immediate: { AXSubrole: null } }, { rawSubrole: 'error' },
      ]) {
        const { result, error, stats } = await attempt(control);
        assert.equal(error, undefined, error?.message); assert.equal(result.delivery, 'sent-unverified');
        assert.equal(stats.writes, 1); assert.deepEqual(stats.pauses, []);
      }
      for (const control of [{ immediate: { AXSubrole: 42 } }, { rawSubrole: 'point' }]) {
        const { error, stats } = await attempt(control);
        assert.equal(error?.code, 'AX_UNAVAILABLE'); // strip1a: the outer setValue step label (set-value-field) now wraps the subrole read.
        assert.equal(error.step, 'set-value-field');
        assert.equal(error.delivery, 'not-sent'); assert.equal(stats.writes, 0); assert.deepEqual(stats.pauses, []);
      }
    });
    await t.test('a secure or unreadable field still refuses before the write', async () => {
      const secure = await attempt({ immediate: { AXSubrole: 'AXSecureTextField' } });
      assert.equal(secure.error?.code, 'SECURE_FIELD'); assert.equal(secure.stats.writes, 0);
      const role = await attempt({ immediate: { AXRole: { axError: -25204 } } });
      assert.equal(role.error?.code, 'AX_UNAVAILABLE'); assert.equal(role.stats.writes, 0);
    });
  });

test('GFX1F field sub-labels pass the internal timing validator only', () => {
  for (const source of ['read', 'parent', 'subrole']) {
    const step = `set-value-field-${source}`, error = { code: 'AX_UNAVAILABLE', step, delivery: 'not-sent' };
    assert.equal(setValueErrorStep('setValue', error), step);
    const ledger = createActionLedger(), row = ledger.arrive({ method: 'setValue', params: { args: [2, 'value'] } });
    ledger.settle(row, 'setValue', { error: { code: error.code, delivery: error.delivery } }, undefined, error);
    assert.equal(row.step, step); assert.doesNotMatch(ledger.format(true), /set-value-field/);
  }
});
