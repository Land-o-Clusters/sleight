import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverReplaySource, recordSemanticSelectionWrite, recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const rules = JSON.parse(await readFile(new URL('../plugins/sleight/lib/app-policy/rules.json', import.meta.url)));
const facts = { bundleId: 'com.apple.TextEdit', executableName: 'TextEdit', windowTitle: 'Document',
  processAncestry: [{ kind: 'non-app' }], secureInput: false, focusedTextInput: true };
const binding = { windowId: '7', processStart: '1.2' }, fieldPath = '7/0/0';

test('GFX1B absent and failed focus samples permit keys, malformed facts refuse', () => {
  const failures = [];
  for (const operation of rules.keyInputMethods) {
    for (const focusedSecureField of [undefined, 'unavailable', null, 1]) {
      const result = evaluateAppPolicy({ ...facts, operation, focusedSecureField });
      if ([undefined, 'unavailable'].includes(focusedSecureField)) {
        assert.equal(result.allow, true);
        assert.equal(result.sentence, null);
        continue;
      }
      assert.equal(result.code, 'KEY_FOCUS_UNAVAILABLE');
      const advice = /Use setValue on the element/.test(result.sentence);
      if (advice) failures.push({ operation, focusedSecureField, advice });
    }
  }
  assert.deepEqual(failures, []);
});

test('GFX1B secure selection and failed focus samples through the real client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gfx1b-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const source = recordSemanticSelectionWrite(recordSemanticValueWrite(macDriverReplaySource()));
    const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    let harness = await readFile(new URL('./fixtures/glr1s-value.swift', import.meta.url), 'utf8');
    // Extend only the inert provider to retain selection writes as well as values.
    harness = harness.replace('guard name == kAXValueAttribute else',
      'guard [kAXValueAttribute, kAXSelectedTextRangeAttribute].contains(name) else');
    harness = harness.replace('if let name = control["errorAttribute"] as? String', `
    if names.contains(kAXNumberOfCharactersAttribute), let patch = control["changeOnCount"] as? DriverObject {
        change(node.path, patch); return [:]
    }
    if let name = control["errorAttribute"] as? String`);
    const policy = `
runtime.register(method: "fixturePolicy") { request, _ in
    let input = (request.params["args"] as! [DriverObject])[0]
    var rootData = records["7"]!; rootData["key"] = "gfx1b-root"
    let root = DriverNode(fake: rootData, path: "7")
    func sample() throws -> DriverNode? {
        if let code = input["sampleError"] as? String { throw DriverFault(code) }
        return (input["focused"] as? DriverObject).map { DriverNode(fake: $0, path: "focus") }
    }
    return try driverWindowPolicy(["focusedSecureField": false, "focusedTextInput": true],
        root: root, focused: try sample(), secureInput: false, request: request)
}
`;
    harness = harness.replace('var previous = 0', policy + '\nvar previous = 0');
    const swift = join(bank, 'fixture.swift'), binary = join(bank, 'fixture');
    stageSwiftFixture(import.meta.url, swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);
    t.diagnostic(`inertBinaryBytes=${(await stat(binary)).size}`);
    // Recorded roles, IDs, labels, settable flags and parent edges:
    // rel200-e5-gint13b/native-haiku-textedit-replace-save-G-r1/transcript.jsonl:8.
    // No AXWindowNumber is added. Selection range and provider faults below are
    // controlled replies, not claims about attributes present in that recording.
    const recorded = recordedFixture(await readFile(new URL('./fixtures/gfx1-textedit-replace-save.txt', import.meta.url), 'utf8'));
    Object.assign(recorded.windows[0], { bundleId: facts.bundleId, secureInput: false });
    async function withClient(run) {
      const fixture = structuredClone(recorded);
      fixture.trees[7].children[0].children[0].AXSelectedTextRange = [0, 0];
      const client = createMacDriverClient({ platform: 'darwin',
        requiredMethods: ['getAXState', 'setValue', 'selectText', 'fixtureControl', 'fixtureStats', 'fixturePolicy'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
        } }) });
      try { return await run(client); } finally { await client.close(); }
    }
    await t.test('selection matches setValue field, nearest-label and mask evidence before searching', async () => {
      const failures = [];
      // D157 (strip2 F5): a field's names are not a secure signal, so password, passcode, PIN and secret names are
      // ordinary fields. Protection 5 stays: a secure role, subrole or ancestor, or a masked value, refuses before any
      // write and without reading the value.
      const cases = [
        ['plain', {}, false],
        ['revealed password', { immediate: { AXTitle: 'Password', AXValue: 'first' } }, false],
        ['password reminder hint', { immediate: { AXTitle: 'Password reminder hint' } }, false],
        ['secret identifier', { immediate: { AXIdentifier: 'secret' } }, false],
        ['passcode description', { immediate: { AXDescription: 'Passcode' } }, false],
        ['PIN placeholder', { immediate: { AXPlaceholderValue: 'PIN' } }, false],
        ['nearest password label', { path: '7/0', immediate: { AXTitle: 'Password' } }, false],
        ['nearest secret label', { path: '7/0', immediate: { AXHelp: 'Secret' } }, false],
        ['window password title', { path: '7', immediate: { AXTitle: 'Reset password' } }, false],
        ['spinning hint', { immediate: { AXHelp: 'Spinning hint' } }, false],
        // D157 (strip1a): setValue no longer reads the field's value first, so only selectText, which must read the
        // value to find its text, can see a masked value. It still refuses without a match count or range.
        ['masked bullets', { immediate: { AXValue: ' ••● ' } }, 'select'],
        ['masked stars', { immediate: { AXValue: '****' } }, 'select'],
        ['secure subrole', { immediate: { AXSubrole: 'AXSecureTextField' }, noValueRead: true }, true],
        ['secure ancestor', { path: '7/0', immediate: { AXSubrole: 'AXSecureTextField' }, noValueRead: true }, true],
        ['name changes during count query', { changeOnCount: { AXTitle: 'Password' } }, false],
        ['name changes during value query', { changeOnValueRead: 1, patch: { AXTitle: 'Password' } }, false],
      ];
      for (const [name, control, secure] of cases) {
        const codes = [];
        for (const method of name === 'name changes during count query' ? ['selectText'] : ['setValue', 'selectText']) {
          await withClient(async client => {
            const read = await client.request('getAXState', binding);
            // Provider fault controls are adversarial mutations after the shown read.
            await client.request('fixtureControl', { args: [{ path: fieldPath, ...control }] });
            const personToken = (await client.request('personState', binding)).token;
            let result, error;
            try { result = await client.request(method, { ...binding, readId: read.readId, personToken,
              args: [2, method === 'setValue' ? 'replacement' : name.startsWith('masked') ? '•' : 'first'] }); }
            catch (fault) { error = fault; }
            const stats = await client.request('fixtureStats');
            codes.push(error?.code ?? 'ok');
            try {
              if (secure === true || secure === 'select' && method === 'selectText') {
                assert.equal(error?.code, 'SECURE_FIELD');
                assert.equal(error.delivery, 'not-sent');
                assert.equal(error.matchCount, undefined); assert.equal(error.selectedRange, undefined);
                assert.equal(result, undefined); assert.equal(stats.writes, 0);
                if (control.noValueRead) assert.equal(stats.valueReads, 0);
              } else {
                assert.equal(error, undefined, error?.message);
                assert.equal(stats.writes, 1);
                if (method === 'selectText') { assert.deepEqual(result.selectedRange, [0, 5]); assert.equal(result.matchCount, 1); }
                else assert.match(result.delivery, /^sent-/);
              }
            } catch (fault) { failures.push({ name, method, code: error?.code, message: fault.message }); }
          });
        }
        if (secure !== 'select' && codes.length === 2 && codes[0] !== codes[1]) failures.push({ name, codes });
      }
      assert.deepEqual(failures, []);
    });
    await t.test('absent, failed, timed-out and malformed focus samples remain distinct', async () => {
      await withClient(async client => {
        const root = { ...recorded.trees[7], key: 'gfx1b-root' };
        // Focus relations are controlled provider replies layered on recorded roles.
        const plain = { ...recorded.trees[7].children[0].children[0], AXParent: root };
        const cases = [
          ['absent', {}, undefined],
          ['plain', { focused: plain }, false],
          ['sample failed', { sampleError: 'AX_UNAVAILABLE' }, 'unavailable'],
          ['sample timed out', { sampleError: 'DEADLINE_EXCEEDED' }, 'unavailable'],
          ['ancestry unavailable', { focused: { ...plain, AXParent: null } }, 'unavailable'],
          ['strict attribute error', { focused: { ...plain, AXRole: { axError: -25204 } } }, 'unavailable'],
          ['secure', { focused: { ...plain, AXSubrole: 'AXSecureTextField' } }, true],
        ];
        const failures = [];
        for (const [name, input, expected] of cases) {
          let result, error;
          try { result = await client.request('fixturePolicy', { args: [input] }); } catch (fault) { error = fault; }
          try {
            assert.equal(error, undefined, error?.message);
            assert.equal(result.focusedSecureField, expected);
            assert.equal(result.focusedTextInput, typeof expected === 'boolean' ? true : undefined);
            for (const operation of [...rules.readMethods, ...rules.pointerMethods, ...rules.keyInputMethods, ...rules.semanticWriteMethods, 'unknown']) {
              const safe = rules.readMethods.includes(operation) || rules.pointerMethods.includes(operation);
              const verdict = evaluateAppPolicy({ ...facts, ...result, operation });
              assert.equal(verdict.allow, safe || expected !== true, `${name}: ${operation}`);
            }
          } catch (fault) { failures.push({ name, code: error?.code, result, message: fault.message }); }
        }
        assert.deepEqual(failures, []);
      });
    });
  });
