import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
const facts = { bundleId: 'com.apple.Safari', executableName: 'Safari', windowTitle: 'Fixture',
  processAncestry: [{ kind: 'non-app' }], secureInput: false };

test('GFX4 secure field regressions through the real native client',
  { skip: process.platform !== 'darwin', timeout: 1200000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gfx4-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    let source = macDriverSource();
    const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    for (const [from, to] of [
      ['if maskResponder.map({ CFEqual($0, responder) }) != true || maskWindow.map({ CFEqual($0, window) }) != true {',
        'if gfx4Mutation != "no-mask-reset" && (maskResponder.map({ CFEqual($0, responder) }) != true || maskWindow.map({ CFEqual($0, window) }) != true) {'],
      ['if cache?.typed == true, cache!.plainMasks.contains(where: { CFEqual($0, node) }) { return }',
        'if cache?.typed == true && (gfx4Mutation == "skip-all-masks" || cache!.plainMasks.contains(where: { CFEqual($0, node) })) { return }'],
    ]) { assert.ok(source.includes(from), from); source = source.replace(from, to); }
    // strip2 F5: field names no longer decide a secure field, so the private unreadable-name marker is gone.
    const reset = 'responderCache.resetCall()';
    assert.equal(source.split(reset).length, 3);
    source = source.replaceAll(reset, '(gfx4Mutation == "call-evidence" ? responderCache.reset() : responderCache.resetCall())');
    let harness = await readFile(new URL('./fixtures/glr1s-value.swift', import.meta.url), 'utf8');
    harness = harness.replace('return try DriverNode(fake: records[node.path] ?? [:], path: node.path).attributes(names, request: request, strict: true)',
      'return try DriverSemanticAccess.system.attributes(DriverNode(fake: records[node.path] ?? [:], path: node.path), names, request)');
    harness = harness.replace('guard name == kAXValueAttribute else',
      'guard [kAXValueAttribute, kAXSelectedTextRangeAttribute].contains(name) else');
    harness = harness.replace('var previous = 0',
      await readFile(new URL('./fixtures/gfx4-keyboard.swift', import.meta.url), 'utf8') + '\nvar previous = 0');
    const swift = join(bank, 'fixture.swift'), binary = join(bank, 'fixture');
    await writeFile(swift, 'let gfx4Mutation = CommandLine.arguments.dropFirst().first ?? "none"\n' + source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);
    t.diagnostic(`inertBinaryBytes=${(await stat(binary)).size}`);
    // Safari roles, labels, IDs, flags and parent edges: glr1e-live/
    // safari-haiku-form-travel-G-r1/transcript.jsonl:99, via glr1e2's saved tree.
    // TextEdit AXTextArea: rel200-e5-gint13b/
    // native-haiku-textedit-replace-save-G-r1/transcript.jsonl:8.
    // Errors, password names, masking, selections and focus relations below
    // are explicit adversarial provider replies, not recorded AX attributes.
    // Neither recording exposes AXWindowNumber; no fixture adds it.
    async function attempt({ method = 'typeText', patch = {}, path, policyMode, semantic = false, switchedResponder = false,
      textArea = false, policy = false, snapshot = false, includeValue = false, echo = false,
      text = 'x', snapshotOnly = false, faultAttribute, faultCode, faultTimes, secondFaultCode, exhaustBudget = false, mutation = 'none', secondCall = false, maskSequence } = {}) {
      const fixture = recordedFixture(await readFile(new URL(textArea ? './fixtures/gfx1-textedit-replace-save.txt' :
        './fixtures/glr1e2-safari-form-travel.txt', import.meta.url), 'utf8'));
      let fieldPath, otherField;
      const find = (node, at = '7') => {
        if (node.AXRole === 'AXTextField' && node.AXIdentifier === 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD') otherField = at;
        if (textArea ? node.AXRole === 'AXTextArea' : node.AXTitle === 'Reference code') {
          fieldPath = at;
          if (semantic) { node.AXValue = 'first text'; node.AXSelectedTextRange = [0, 0]; }
        }
        node.children?.forEach((child, i) => find(child, `${at}/${i}`));
      };
      find(fixture.trees[7]); assert.ok(fieldPath);
      fixture.control = { fieldPath, otherField, switchOnSelection: switchedResponder, echo, snapshotOnly };
      // The TextEdit recording's setValue runs as TextEdit. Labelled Safari, the gate's Safari-only focused-element
      // proof for X2 writes (DriverGate.swift prepareAX) would read real AX for the fixture's pid and refuse.
      const bundleId = textArea && method === 'setValue' ? 'com.apple.TextEdit' : facts.bundleId;
      Object.assign(fixture.windows[0], { bundleId, secureInput: false });
      if (bundleId !== facts.bundleId) fixture.apps[0].id = bundleId;
      let wire = '';
      const client = createMacDriverClient({ platform: 'darwin',
        requiredMethods: ['getAXState', 'setValue', 'selectText', 'typeText', 'pressKey', 'paste', 'fixturePolicy'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [mutation], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdout.on('data', chunk => { wire += chunk; });
          child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
        } }) });
      try {
        const read = await client.request('getAXState', binding);
        const row = read.text.split('\n').find(line => textArea ? /ID: First Text View/.test(line) : /text field .*Reference code/.test(line));
        const number = Number(/^\s*(\d+)/.exec(row)?.[1]); assert.ok(Number.isSafeInteger(number));
        const before = await client.request('fixturePolicy', binding);
        assert.equal(before.focusedSecureField, false);
        if (switchedResponder) assert.ok(otherField && otherField !== fieldPath);
        await client.request('fixtureControl', { args: [{ path: switchedResponder ? otherField :
          path === 'parent' ? fieldPath.slice(0, fieldPath.lastIndexOf('/')) : fieldPath,
          immediate: snapshot || echo ? { AXEnabled: true, AXValue: '', AXSelectedTextRange: [0, 0], ...patch } : patch,
          policyMode, includeValue, faultAttribute, faultCode, faultTimes, secondFaultCode, exhaustBudget,
          ...switchedResponder ? { postResponder: otherField } : {} }] });
        const focus = await client.request('fixturePolicy', binding);
        const decision = evaluateAppPolicy({ ...facts, ...focus, operation: method });
        const personToken = (await client.request('personState', binding)).token;
        let result, error;
        try {
          if (policy && !decision.allow) error = { code: decision.code, delivery: 'not-sent' };
          else if (maskSequence) result = await client.request('fixtureMaskSequence', { args: [maskSequence] });
          else {
            if (secondCall) {
              const first = await client.request('typeText', { ...binding, readId: read.readId, personToken, args: ['x'] });
              assert.equal(first.charactersDelivered, 1);
              await client.request('fixtureKeyboardControl', { args: [{ AXValue: '••••' }] });
            }
            result = await client.request(snapshot ? 'fixtureTextSnapshot' : method, { ...binding, readId: read.readId, personToken,
            args: semantic ? [number, method === 'selectText' ? 'first' : 'replacement'] : [method === 'pressKey' ? 'Return' : text] });
          }
        } catch (fault) { error = fault; }
        return { snapshot: snapshot || !!maskSequence, result, error, before, focus, decision, wire, stats: await client.request('fixtureStats'),
          keyboard: await client.request('fixtureKeyboardState') };
      } finally { await client.close(); }
    }
    function delivered(row) {
      assert.equal(row.error, undefined, row.error?.message); assert.ok(row.result);
      assert.ok(row.keyboard.events.some(e => e.type === 'keyDown'));
    }
    function refused(row, code) {
      assert.equal(row.error?.code, code, JSON.stringify(row));
      assert.equal(row.error.delivery, row.snapshot ? undefined : 'not-sent'); assert.equal(row.result, undefined);
      assert.equal(row.stats.writes, 0); assert.deepEqual(row.keyboard.events, []);
    }
    const expiryCases = [
      ['responder change rereads a previously plain field', { maskSequence: 'responder' }, 'no-mask-reset'],
      ['window change rereads a previously plain field', { maskSequence: 'window' }, 'no-mask-reset'],
      ['typing still reads masks on newly encountered nodes', { maskSequence: 'new-node' }, 'skip-all-masks'],
    ];
    for (const [name, options, mutation] of expiryCases) await t.test(name + ' and mutant', async () => {
      const oracle = row => refused(row, 'SECURE_FIELD');
      oracle(await attempt(options));
      const broken = await attempt({ ...options, mutation });
      assert.throws(() => oracle(broken), assert.AssertionError);
      assert.equal(broken.error, undefined, broken.error?.message);
      if (options.secondCall) delivered(broken);
      t.diagnostic('mutant=' + mutation + ' oracle=FAIL control=PASS');
    });
    // clean1a (D157 protection 5): a masked field refuses at the policy sample before the first key.
    await t.test('mask-shaped text is judged before the call first key through the real client', async () => {
      const row = await attempt({ echo: true, text: '**bold**' }); delivered(row);
      assert.equal(row.keyboard.events.filter(e => e.type === 'keyDown').length, 8);
      refused(await attempt({ echo: true, policy: true, text: '**bold**', patch: { AXValue: '••••' } }), 'SECURE_FIELD');
    });
    // strip2 F5: names are never read for a secure decision, so only value reads can fault here.
    await t.test('per-post and text-snapshot faults keep budget, deadline and AX labels', async () => {
      // strip1a removed the per-post AX field sample from typing, so only the text snapshot reads a value here.
      for (const snapshot of [true]) for (const faultAttribute of ['AXValue']) {
        for (const faultCode of ['KEY_FOCUS_UNAVAILABLE', 'DEADLINE_EXCEEDED']) {
          const row = await attempt({ snapshot, includeValue: true, faultAttribute, faultCode });
          refused(row, faultCode);
          // Deadline faults retire the real client helper, so subsequent fixture
          // telemetry belongs to its replacement. The label must still survive.
          if (faultCode !== 'DEADLINE_EXCEEDED') assert.equal(row.keyboard.faults, 1, JSON.stringify({ snapshot, faultAttribute, faultCode, row }));
        }
        const transient = await attempt({ snapshot, includeValue: true, faultAttribute, faultCode: 'AX_UNAVAILABLE', faultTimes: 1 });
        assert.equal(transient.error, undefined, JSON.stringify(transient)); assert.equal(transient.keyboard.faults, 1);
        if (!snapshot) delivered(transient);
        const persistent = await attempt({ snapshot, includeValue: true, faultAttribute, faultCode: 'AX_UNAVAILABLE' });
        refused(persistent, 'AX_UNAVAILABLE');
        assert.equal(persistent.keyboard.faults, 2);
      }
    });
    await t.test('includeValue samples refuse masks and propagate value-read AX errors', async () => {
      refused(await attempt({ snapshot: true, includeValue: true, patch: { AXValue: '**' } }), 'SECURE_FIELD');
      refused(await attempt({ snapshot: true, includeValue: true, patch: { AXValue: { axError: -25204 } } }), 'AX_UNAVAILABLE');
    });
    await t.test('TextEdit AXTextArea name errors allow typing at the post layer', async () => {
      for (const name of ['AXHelp', 'AXTitle']) delivered(await attempt({ textArea: true, patch: { [name]: { axError: -25204 } } }));
    });
    // strip2 F5: a PIN or passcode label and an unreadable description no longer refuse typing.
    await t.test('GDS1 case 13 faulting descriptions and PIN names type through real typeText posts', async () => {
      delivered(await attempt({ textArea: true, patch: { AXDescription: { axError: -25200 } } }));
      delivered(await attempt({ textArea: true, patch: { AXDescription: { axError: -25200 }, AXHelp: 'PIN' } }));
      delivered(await attempt({ patch: { AXDescription: { axError: -25200 } } }));
    });
    await t.test('GDS1 case 14 policy allows labelled fields through the real native client', async () => {
      const multiline = await attempt({ textArea: true, policy: true,
        patch: { AXDescription: { axError: -25200 }, AXPlaceholderValue: 'passcode' } });
      assert.equal(multiline.focus.focusedSecureField, false); delivered(multiline);
      const single = await attempt({ policy: true, patch: { AXDescription: { axError: -25200 } } });
      assert.equal(single.focus.focusedSecureField, false); delivered(single);
    });
    for (const method of ['typeText', 'pressKey', 'paste']) {
      // strip2 F5: a field titled Password with an unreadable help name is an ordinary field.
      await t.test(`${method} policy allows a reached field titled Password with unreadable names`, async () => {
        const row = await attempt({ method, policy: true, patch: { AXTitle: 'Password', AXHelp: { axError: -25204 } } });
        assert.equal(row.focus.focusedSecureField, false);
        assert.equal(row.decision.allow, true, JSON.stringify(row.decision));
        if (method !== 'paste') delivered(row);
      });
      await t.test(`${method} refuses reached single-line field with unreadable value`, async () => {
        const row = await attempt({ method, policy: true, patch: { AXValue: { axError: -25204 } } });
        assert.equal(row.focus.focusedSecureField, 'unknown'); refused(row, 'SECURE_FIELD');
      });
    }
    // clean1a (D157 protection 5): a masked field focused when the call starts refuses before any post.
    await t.test('a masked responder refuses before the first keyboard post', async () => {
      refused(await attempt({ policy: true, patch: { AXValue: ' •●*· ' } }), 'SECURE_FIELD');
    });
    // strip2 F5: password-like names and unreadable names never refuse typing. Only the secure role, subrole or a
    // masked value does.
    await t.test('password names and failed names type through real posts', async () => {
      for (const attribute of ['AXTitle', 'AXDescription', 'AXIdentifier', 'AXHelp', 'AXPlaceholderValue']) {
        for (const value of ['Password', 'Secret Santa', 'PIN', { axError: -25204 }]) {
          delivered(await attempt({ patch: { [attribute]: value } }));
        }
      }
    });
    await t.test('the text snapshot refuses masks and ignores names without reading document values', async () => {
      const masked = await attempt({ patch: { AXValue: '••••' }, snapshot: true });
      assert.equal(masked.error?.code, 'SECURE_FIELD'); assert.equal(masked.result, undefined);
      assert.equal(masked.stats.writes, 0); assert.deepEqual(masked.keyboard.events, []);
      for (const patch of [{ AXTitle: 'Password' }, { AXHelp: { axError: -25204 } }]) {
        const row = await attempt({ patch, snapshot: true });
        assert.equal(row.error, undefined, JSON.stringify(row.error));
      }
    });
    for (const method of ['setValue', 'selectText']) {
      for (const path of ['field', 'parent']) {
        await t.test(`${method} refuses a ${path} subrole error before input`, async () => {
          for (const axError of [-25204, -25200]) {
            refused(await attempt({ method, semantic: true, path, patch: { AXSubrole: { axError } } }), 'AX_UNAVAILABLE');
          }
        });
      }
    }
    await t.test('TextEdit text area subrole error still permits setValue', async () => {
      const row = await attempt({ method: 'setValue', semantic: true, textArea: true, patch: { AXSubrole: { axError: -25204 } } });
      // strip1a: setValue returns sent-unverified without a value readback.
      assert.equal(row.error, undefined, row.error?.message); assert.equal(row.result.delivery, 'sent-unverified');
      assert.equal(row.stats.writes, 1);
    });
    for (const policyMode of ['absent', 'not-reached']) {
      await t.test(`${policyMode} policy sample still permits typeText through the real client`, async () => {
        const row = await attempt({ policyMode, policy: true });
        assert.equal(row.focus.focusedSecureField, policyMode === 'absent' ? undefined : 'unavailable');
        assert.equal(row.decision.allow, true); assert.equal(row.error, undefined, row.error?.message);
        assert.equal(row.keyboard.events.length, 2);
      });
    }
  });
