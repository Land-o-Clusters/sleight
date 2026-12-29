import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { spawn } from './helpers/native-launch.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { settingsResultNotes } from '../plugins/sleight/lib/mac-driver/compound/notes.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
// ChatGPT engine Safari settings-helium, race-safari-B-r1 events.jsonl line 95, rows 55 to 58.
const safariComboOption = "Window: \"sleight benchmark — Settings · Relaybox\", App: Safari.\n0 standard window sleight benchmark — Settings · Relaybox, ID: SafariWindow?IsSecure=false&UUID=50B652B0-44A1-46E4-94D5-B21981DC5F56, Secondary Actions: Raise\n\t1 split group\n\t\t3 tab group\n\t\t\t4 scroll area\n\t\t\t\t5 HTML content Description: Settings · Relaybox, URL: 127.0.0.1:5413/settings\n\t\t\t\t\t8 container\n\t\t\t\t\t\t55 combo box (expanded, settable) Time zone, Value: UTC, Secondary Actions: Collapse\n\t\t\t\t\t\t\t56 text (settable) UTC\n\t\t\t\t\t\t57 list (settable) Time zones\n\t\t\t\t\t\t\t58 text UTC\n";
// ChatGPT engine Firefox form-settings, race-firefox-B-r1 events.jsonl line 42, rows 82 to 85.
const firefoxComboOption = "Window: \"Settings · Relaybox\", App: Firefox.\n0 standard window Settings · Relaybox, Secondary Actions: Raise\n\t1 container Settings · Relaybox\n\t\t25 scroll area\n\t\t\t26 HTML Content Description: Settings · Relaybox, URL: 127.0.0.1:5413/settings\n\t\t\t\t32 container\n\t\t\t\t\t58 container\n\t\t\t\t\t\t82 combo box (settable) Time zone, Value: Chatham\n\t\t\t\t\t\t\t83 text Chatham\n\t\t\t\t\t\t84 list Time zones\n\t\t\t\t\t\t\t85 text (selectable) Pacific/Chatham\n";
const typed = 'Pacific/Chatham'; // Firefox e5 form-settings T167.

function replace(source, before, after) {
  assert.equal(source.split(before).length, 2, before);
  return source.replace(before, after);
}

test('gst1 Firefox settings through the real client and driver with inert input',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gst1-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    let source = macDriverSource();
    // This replay measures the two readbacks through its fake AX provider.
    // The callable gate fixture independently checks the typed AXSelected write.
    source = replace(source, 'let ticket = try request.requireGateTicket()\n            _ = try DriverGate.post(.ax(row.node, .setSelected(selected)), ticket) // X1',
      'try access.fixtureWrite(row.node, kAXSelectedAttribute, selected, request)');
    source = replace(source, 'keyboardBaselines = keyboardBaselines.filter {',
      'keyboardBaselines = keyboardBaselines.filter { if gst1Mutation == "stale-baseline" { return true }; return');
    source = replace(source, 'matched = first && second && core.person.inputSequence() == sequence',
      'matched = first && (gst1Mutation == "one-combo-read" || second) && core.person.inputSequence() == sequence');
    source = replace(source, 'driverBoolean(attrs[kAXExpandedAttribute]) == false,\n                              let current',
      '(gst1Mutation == "open-combo" || driverBoolean(attrs[kAXExpandedAttribute]) == false),\n                              let current');
    source = replace(source, 'first?.selected == expected && second?.selected == expected && core.person.inputSequence() == sequence',
      'first?.selected == expected && (gst1Mutation == "one-selection-read" || second?.selected == expected) && core.person.inputSequence() == sequence');
    source = replace(source, 'let command = context.commandClick',
      'let command = context.commandClick && gst1Mutation != "drop-command-flag"');
    source = 'let gst1Mutation = CommandLine.arguments.dropFirst().first ?? "none"\n' + source;
    const build = /^let driverBuild = "([a-f0-9]{64})"/m.exec(source)[1];
    let harness = await readFile(new URL('./fixtures/gkb1-keyboard-click.swift', import.meta.url), 'utf8');
    harness = replace(harness, 'core.keyboardTargetSnapshot =', 'core.keyboardAncestorAccess = access\ncore.keyboardTargetSnapshot =');
    harness = replace(harness, 'if name == kAXFocusedUIElementAttribute { return responder.map { $0 as CFString } }',
      'if name == kAXFocusedUIElementAttribute { return path == "app" || path == "7" ? responder.map { $0 as CFString } : nil }');
    // T143 names the visible row. R172 records the separate live list receiver.
    // The fixture injects that relation and flag through the inert AX provider.
    harness = replace(harness, 'if name == kAXFocusedAttribute { return nil }',
      'if name == kAXFocusedAttribute { return (path == responder) as CFBoolean }');
    harness = replace(harness, 'var sequence: UInt64 = 0', 'var sequence: UInt64 = 0\nvar physicalModifier = false\nvar postedCommand: [Bool] = []');
    harness = replace(harness, 'personProviders.inputSequence = { sequence }',
      'personProviders.inputSequence = { sequence }\npersonProviders.heldModifiers = { physicalModifier ? 0x100000 : 0 }');
    harness = replace(harness, 'pointerPosts += 1', `
        pointerPosts += 1
        postedCommand.append(steps[index].event.command)
        if steps[index].event.type == .leftMouseUp && steps[index].event.command,
           let old = records[clickedPath]?[kAXSelectedAttribute] as? Bool {
            records[clickedPath]?[kAXSelectedAttribute] = !old
        }
`);
    harness = replace(harness, 'control = (request.params["args"] as! [DriverObject])[0]',
      'control = (request.params["args"] as! [DriverObject])[0]\n    physicalModifier = control["physicalModifier"] as? Bool == true');
    harness = replace(harness, 'runtime.registerRuntimeInputs(pointerSink: GKB1Sink(), keyboard: keys)', `
var settingsWrites = 0
var comboSamples = 0
var comboClock = 1.0
var settingsAccess = DriverSemanticAccess.system
settingsAccess.fixtureWrite = { node, name, value, _ in
    settingsWrites += 1
    if name == kAXSelectedAttribute { records[node.path]?[name] = value }
}
settingsAccess.parent = { node, _ in parents[node.path].map { DriverNode(fake: records[$0]!, path: $0) } }
settingsAccess.children = { node, _ in (children[node.path] ?? []).map { DriverNode(fake: records[$0]!, path: $0) } }
settingsAccess.attributes = { node, names, request in
    var attrs = try DriverSemanticAccess.system.attributes(node, names, request)
    if let selected = records[node.path]?[kAXSelectedAttribute], names.contains(kAXSelectedAttribute) {
        attrs[kAXSelectedAttribute] = node.path == clickedPath && settingsWrites > 0 &&
            comboClock > 1 && control["selectionReverts"] as? Bool == true ? false : selected
    }
    if node.path == setup["combo"] as? String, pointerPosts >= 2 {
        if names.contains(kAXExpandedAttribute) {
            if control["comboCollapseUnavailable"] as? Bool == true { attrs.removeValue(forKey: kAXExpandedAttribute) }
            else { attrs[kAXExpandedAttribute] = control["comboStaysOpen"] as? Bool == true }
        }
        if names.contains(kAXValueAttribute) {
            comboSamples += 1
            let chosen = records[clickedPath]?[kAXTitleAttribute] as? String ?? "UTC"
            attrs[kAXValueAttribute] = comboSamples == 2 && control["comboReverts"] as? Bool == true ? "Chatham" : chosen
        }
    }
    return attrs
}
runtime.registerRuntimeInputs(pointerSink: GKB1Sink(), keyboard: keys,
    semantic: DriverSemantic(access: settingsAccess, beforeInput: { _, _ in },
        valueClock: { comboClock }, valueWait: { comboClock += $0 }))
runtime.register(method: "fixtureWrites") { _, _ in
    driverFlushInputDiagnosticsForFixture()
    return ["writes": settingsWrites, "comboSamples": comboSamples, "comboClock": comboClock,
        "postedCommand": postedCommand]
}
`);
    harness = harness.replace(/runtime.registerAction\(method: "setValue"\) \{[^]*?\n\}\n/, '');
    const swift = join(bank, 'fixture.swift'), binary = join(bank, 'fixture');
    await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);

    async function withFixture(name, receiver, mutation, exercise, route) {
      const recordedCombo = { 'combo-option': safariComboOption, 'firefox-combo-option': firefoxComboOption }[name];
      const fixture = recordedFixture(recordedCombo ?? await readFile(new URL(`./fixtures/gst1-${name}.txt`, import.meta.url), 'utf8'));
      const paths = new Map();
      function walk(node, path) {
        if (node.AXTitle) paths.set(node.AXTitle, path);
        if (node.AXRole === 'AXStaticText' && node.AXValue) paths.set(node.AXValue, path);
        node.children.forEach((child, index) => walk(child, `${path}/${index}`));
      }
      walk(fixture.trees['7'], '7');
      const comboPath = paths.get('Time zone');
      const option = name === 'combo-option' ? paths.get('UTC') : name === 'firefox-combo-option' ? paths.get('Pacific/Chatham') :
        route !== undefined ? paths.get('Japanese') : undefined;
      fixture.control = { clicked: option ?? comboPath, before: paths.get(receiver), combo: comboPath };
      assert.ok(fixture.control.clicked && fixture.control.before);
      const bundle = name === 'combo-option' ? 'com.apple.Safari' : 'org.mozilla.firefox';
      fixture.apps[0].id = bundle;
      Object.assign(fixture.windows[0], { bundleId: bundle, secureInput: false });
      const client = createMacDriverClient({ platform: 'darwin',
        requiredMethods: ['getAXState', 'click', 'typeText', 'personState', 'fixtureControl'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [mutation], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, SLEIGHT_SETTINGS_SELECT_ROUTE: route ?? '' },
            stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(fixture) + '\n');
          return child;
        } }) });
      const diagnostics = [];
      client.onPrivateDiagnostic(row => diagnostics.push(row));
      try {
        const read = await client.request('getAXState', binding);
        assert.equal(read.truncated, false);
        const combo = Number(/^\s*(\d+) combo box .*Time zone/m.exec(read.text)?.[1]);
        assert.ok(combo);
        return await exercise(client, read, combo, diagnostics);
      } finally { await client.close(); }
    }

    // D157 strip (strip1a): typing no longer proves the keyboard receiver (the combo's focus claim after a click, or a
    // focused web list row), so S1 to S3 type normally now.

    await t.test('S4 measures one AXSelected write on the recorded Firefox Languages rows', async () => {
      async function attempt(mutation, controls) {
        return withFixture('form-settings-helium', 'Korean', mutation, async (client, read, _, diagnostics) => {
          const japanese = Number(/^\s*(\d+) text \(selectable\) Japanese/m.exec(read.text)?.[1]);
          assert.ok(japanese);
          await client.request('fixtureControl', { args: [controls] });
          const person = await client.request('personState', binding);
          const click = await client.request('click', { ...binding, readId: read.readId,
            personToken: person.token, args: [japanese, { key: 'super' }] }).catch(error => error);
          assert.equal((await client.request('fixtureState')).pointerPosts, 0);
          const writes = await client.request('fixtureWrites');
          assert.equal(writes.writes, 1, JSON.stringify({ code: click.code, message: click.message, writes, diagnostics }));
          const trace = diagnostics.find(row => row.event === 'settings-selection');
          assert.ok(trace, JSON.stringify(diagnostics));
          return { click, trace };
        }, 'ax-selected');
      }
      const result = await attempt('none', {});
      assert.equal(result.click.delivery, 'sent-verified');
      assert.equal(result.click.settingsSelectionRoute, 1);
      assert.deepEqual(result.trace.first, [1, 1, 0]);
      assert.deepEqual(result.trace.second, [1, 1, 0]);
      const reverted = await attempt('none', { selectionReverts: true });
      assert.equal(reverted.click.code, 'ACTION_UNCONFIRMED');
      assert.equal(reverted.click.delivery, 'unknown');
      assert.deepEqual(reverted.trace.second, [0, 0, 0]);
      assert.equal((await attempt('one-selection-read', { selectionReverts: true })).click.delivery, 'sent-verified');
      assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...result.trace, label: 'never forwards' })), result.trace);
      assert.equal(refusalDiagnostic(JSON.stringify({ ...result.trace, second: [0, 'value', 0] })), undefined);
    });

    // No route is set outside a measurement. The engine's click(row, {key: "command"}) adds an option; Glide refused it.
    await t.test('a Command-click adds one option to the list by default', async () => {
      const { click, writes, posts } = await withFixture('form-settings-helium', 'Korean', 'none', async (client, read) => {
        const japanese = Number(/^\s*(\d+) text \(selectable\) Japanese/m.exec(read.text)?.[1]);
        const person = await client.request('personState', binding);
        const click = await client.request('click', { ...binding, readId: read.readId, personToken: person.token,
          args: [japanese, { key: 'super' }] }).catch(error => error);
        return { click, writes: (await client.request('fixtureWrites')).writes, posts: (await client.request('fixtureState')).pointerPosts };
      }, '');
      assert.equal(click.delivery, 'sent-verified', `${click.code} ${click.message}`);
      assert.deepEqual([writes, posts], [1, 0]);
    });

    await t.test('S5 measures one pid-click with Command on both events', async () => {
      const attempt = (mutation, control, options = { key: 'super' }) =>
        withFixture('form-settings-helium', 'Korean', mutation, async (client, read, _, diagnostics) => {
          const row = Number(/^\s*(\d+) text \(selectable\) Japanese/m.exec(read.text)?.[1]);
          assert.ok(row);
          await client.request('fixtureControl', { args: [control] });
          const person = await client.request('personState', binding);
          const click = await client.request('click', { ...binding, readId: read.readId,
            personToken: person.token, args: [row, options] }).catch(error => error);
          const evidence = await client.request('fixtureWrites');
          assert.equal(evidence.writes, 0);
          assert.deepEqual((await client.request('fixtureState')).events, []);
          return { click, posted: evidence.postedCommand, trace: diagnostics.find(record => record.event === 'settings-selection') };
        }, 'command-flag');
      const valid = await attempt('none', {});
      assert.equal(valid.click.delivery, 'sent-verified');
      assert.equal(valid.click.settingsSelectionRoute, 2);
      assert.deepEqual(valid.posted, [true, true]);
      assert.deepEqual(valid.trace.first, [1, 1, 0]);
      assert.deepEqual(valid.trace.second, [1, 1, 0]);
      const unflagged = await attempt('drop-command-flag', {});
      assert.equal(unflagged.click.code, 'ACTION_UNCONFIRMED');
      assert.deepEqual(unflagged.posted, [false, false]);
      assert.deepEqual(unflagged.trace.second, [0, 0, 0]);
      for (const [controls, options] of [[{ physicalModifier: true }, { key: 'super' }], [{}, { key: 'shift' }],
        [{}, { key: 'super', clickCount: 2 }], [{}, { key: 'super+alt' }]]) {
        const refused = await attempt('none', controls, options);
        // strip2 F6: a physically held modifier waits for its release until the deadline instead of refusing at once,
        // so that refusal may report delivery unknown. Nothing posts either way.
        if (controls.physicalModifier) assert.ok(['not-sent', 'unknown'].includes(refused.click.delivery), refused.click.delivery);
        else assert.equal(refused.click.delivery, 'not-sent', JSON.stringify(options));
        assert.deepEqual(refused.posted, []);
      }
    });

    await t.test('S7 the recorded Safari option needs two equal collapsed value reads', async () => {
      const attempt = (mutation, state = {}) => withFixture('combo-option', 'Time zone', mutation,
        async (client, read) => {
          const option = Number(/^\s*(\d+) text UTC$/m.exec(read.text.split('list Time zones')[1])?.[1]);
          assert.ok(option, read.text);
          await client.request('fixtureControl', { args: [state] });
          const person = await client.request('personState', binding);
          const click = await client.request('click', { ...binding, readId: read.readId,
            personToken: person.token, args: [option] });
          const proof = await client.request('fixtureWrites');
          assert.equal((await client.request('fixtureState')).pointerPosts, 2);
          return { click, proof };
        });
      const proper = await attempt('none');
      assert.equal(proper.click.delivery, 'sent-verified');
      assert.equal(proper.click.comboChoice, 'chosen');
      assert.equal(proper.proof.comboSamples, 2);
      assert.equal(proper.proof.comboClock, 1.1);
      for (const [state, mutant] of [[{ comboReverts: true }, 'one-combo-read'], [{ comboStaysOpen: true }, 'open-combo']]) {
        const correct = await attempt('none', state);
        assert.equal(correct.click.delivery, 'sent-unverified');
        assert.equal(correct.click.comboChoice, 'value-changed');
        assert.equal(correct.click.requiresRead, true);
        assert.equal((await attempt(mutant, state)).click.comboChoice, 'chosen', mutant);
      }
    });

    await t.test('S7 Firefox lists its open option without an expanded flag and still needs an explicit collapse', async () => {
      for (const missing of [false, true]) await withFixture('firefox-combo-option', 'Time zone', 'none', async (client, read) => {
        const option = Number(/^\s*(\d+) text \(selectable\) Pacific\/Chatham$/m.exec(read.text)?.[1]);
        assert.ok(option, read.text);
        await client.request('fixtureControl', { args: [{ comboCollapseUnavailable: missing }] });
        const person = await client.request('personState', binding);
        const click = await client.request('click', { ...binding, readId: read.readId, personToken: person.token, args: [option] });
        assert.equal((await client.request('fixtureState')).pointerPosts, 2);
        assert.equal(click.comboChoice, missing ? 'value-changed' : 'chosen');
        assert.equal(click.delivery, missing ? 'sent-unverified' : 'sent-verified');
      });
    });

    // strip1a: the combo-box advice for setValue lived in valueField, which is no longer on the setValue path, so S7's
    // ACTION_UNSUPPORTED with click/type/pick advice is gone (the recorded fixture's write is still refused by the gate).
  });
