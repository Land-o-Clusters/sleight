import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { resolveMacPolicyTargets } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const facts = { bundleId: 'com.apple.Safari', executableName: 'Safari', windowTitle: 'Fixture',
  processAncestry: [{ kind: 'non-app' }], secureInput: false, focusedTextInput: true };
test('GLR1E absent and failed focus permit input, malformed and secure facts refuse', () => {
  for (const operation of ['typeText', 'pressKey', 'paste', 'setValue', 'modifiers']) {
    for (const focusedSecureField of [undefined, 'unavailable', null, 'false', 0]) {
      const result = evaluateAppPolicy({ ...facts, operation, focusedSecureField });
      if ([undefined, 'unavailable'].includes(focusedSecureField)) { assert.equal(result.allow, true); continue; }
      assert.equal(result.allow, false);
      assert.equal(result.code, 'KEY_FOCUS_UNAVAILABLE');
      assert.equal(result.step, 'focus');
      assert.match(formatMacDriverError({ code: result.code, message: result.sentence }), /step=target-responder/);
    }
    assert.equal(evaluateAppPolicy({ ...facts, operation, focusedSecureField: true }).code, 'SECURE_FIELD');
    assert.equal(evaluateAppPolicy({ ...facts, operation, focusedSecureField: false }).allow, true);
    assert.equal(evaluateAppPolicy({ ...facts, operation, focusedSecureField: false, secureInput: true }).allow,
      operation === 'setValue');
  }
});

const textInputOracle = evaluate => {
  for (const operation of ['typeText', 'paste']) {
    for (const focusedTextInput of [undefined, null, 'true', 'false', 0, 1, false]) {
      const result = evaluate({ ...facts, focusedSecureField: false, operation, focusedTextInput });
      assert.equal(result.allow, true, `${operation}: ${focusedTextInput}`);
      assert.equal(result.code, null);
    }
    assert.equal(evaluate({ ...facts, focusedSecureField: false, operation }).allow, true);
    // An ignored fact cannot turn a valid secure-focus sample into a refusal.
    assert.equal(evaluate({ ...facts, focusedSecureField: false, operation,
      get focusedTextInput() { throw new Error('unused focus fact'); } }).allow, true);
  }
  for (const operation of ['pressKey', 'modifiers', 'setValue']) {
    assert.equal(evaluate({ ...facts, focusedSecureField: false, focusedTextInput: false, operation }).allow, true);
  }
};
test('GLR1E4 text entry ignores text-input facts and detects a restored gate', async t => {
  textInputOracle(evaluateAppPolicy);
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-glr1e4-policy-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const url = new URL('../plugins/sleight/lib/app-policy.mjs', import.meta.url);
  const source = await readFile(url, 'utf8');
  const anchor = "    if (focusedSecureField === true)";
  assert.ok(source.includes(anchor));
  const mutant = source.replace(anchor, `    if ((operation === 'typeText' || operation === 'paste') && metadata.focusedTextInput !== true) return { allow: false, code: 'KEY_FOCUS_UNAVAILABLE' };\n${anchor}`)
    .replace('import.meta.url', JSON.stringify(url.href));
  const file = join(bank, 'policy.mjs');
  await writeFile(file, mutant);
  const broken = await import(pathToFileURL(file).href);
  assert.throws(() => textInputOracle(broken.evaluateAppPolicy), assert.AssertionError);
});

test('GLR1E recorded menu projection and focus policy through the native helper and real client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-glr1e-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  let source = macDriverSource();
  const at = source.lastIndexOf('\ndriverMain()');
  assert.ok(at > 0);
  // Compile each broken behavior into one inert binary. Requests select the
  // variant, then the same behavioral oracle must reject its result.
  for (const [before, after] of [
    ['let appFocus = try focus(access.application(pid), "app-focus-read")', 'let appFocus = glr1e3Mutation == "ignore-app" ? nil : try focus(access.application(pid), "app-focus-read")'],
    ['let windowFocus = try focus(root, "window-focus-read")', 'let windowFocus = glr1e3Mutation == "ignore-window" ? nil : try focus(root, "window-focus-read")'],
    ['guard seen.count < 256 else', 'guard seen.count < (glr1e3Mutation == "node-bound" ? 257 : 256) else'],
    ['guard access.pid(node) == pid else', 'guard glr1e3Mutation == "walk-pid" || access.pid(node) == pid else'],
    ['children.count <= 256 - seen.count - pending.count', 'children.count <= (glr1e3Mutation == "node-bound" ? 257 : 256) - seen.count - pending.count'],
    ['for _ in 0..<8 {', 'for _ in 0..<(glr1e3Mutation == "link-bound" ? 9 : 8) {'],
    ['if viaWeb, driverBoolean(try copy(current, kAXFocusedAttribute)) != true', 'if viaWeb, glr1e3Mutation != "no-field-focus", driverBoolean(try copy(current, kAXFocusedAttribute)) != true'],
    ['guard driverBoolean(try copy(candidate, kAXFocusedAttribute)) == true', 'guard try glr1e3Mutation == "no-field-focus" || driverBoolean(copy(candidate, kAXFocusedAttribute)) == true'],
    ['focusedResponder(pid, root: root, access: access, cache: cache, expectedRole: DriverAXComparison.role(identity?.chain.first?.role),',
      'focusedResponder(pid, root: root, access: access, cache: glr1e3Mutation == "per-post-walk" ? nil : cache, expectedRole: DriverAXComparison.role(identity?.chain.first?.role),'],
    ['result["focusedTextInput"] = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role)',
      'result["focusedTextInput"] = glr1e3Mutation == "button-is-text" && role == "AXButton" || ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role)'],
  ]) {
    assert.ok(source.includes(before), before);
    if (before.startsWith('focusedResponder(pid')) assert.equal(source.split(before).length, 2, 'unique responder cache mutation');
    // Scope shared loop syntax to every occurrence so adding a second bounded
    // verifier cannot silently redirect the original sampler's mutant.
    source = before === 'for _ in 0..<8 {' ? source.replaceAll(before, after) : source.replace(before, after);
  }
  // Only the structural census uses an injected clock. Its provider walks a
  // synthetic 256-node tree and has no desktop wait to budget.
  const sampleStart = source.indexOf('    private static func read(_ pid: Int32, windowID: String, budget: Double,');
  const sampleEnd = source.indexOf('        return DriverKeyboardTarget(window: window, responder: responder, modals: modals, chain: chain)', sampleStart);
  assert.ok(sampleStart >= 0 && sampleEnd > sampleStart);
  const sample = source.slice(sampleStart, sampleEnd).replaceAll('ProcessInfo.processInfo.systemUptime', 'glr1e3SampleTime()');
  source = source.slice(0, sampleStart) + sample + source.slice(sampleEnd);
  // Adversarial provider change, not an attribute from a live recording.
  // The first role must supply both facts even if another AX read would differ.
  source = source.replace('var result = fake.filter { names.contains($0.key) }', `
            var result = fake.filter { names.contains($0.key) }
            if names.contains(kAXRoleAttribute), let roles = fake["gint12bRoles"] as? [String] {
                let index = min(gint12bRoleReads, roles.count - 1)
                result[kAXRoleAttribute] = roles[index]; gint12bRoleReads += 1
            }`);
  const policy = `
var gint12bRoleReads = 0
var glr1e3Census = false
func glr1e3SampleTime() -> Double { glr1e3Census ? 10.0 : ProcessInfo.processInfo.systemUptime }
runtime.register(method: "fixturePolicy") { request, _ in
    gint12bRoleReads = 0
    let root = DriverNode(fake: ["AXRole": "AXWindow", "key": "bound"], path: "policy")
    let input = (request.params["args"] as? [DriverObject])?.first ?? request.params
    let focused = (input["focused"] as? DriverObject).map { DriverNode(fake: $0, path: "focus") }
    var result = try driverWindowPolicy([:], root: root, focused: focused, secureInput: false, request: request)
    result["roleReads"] = gint12bRoleReads
    return result
}
`;
  assert.match(source, /focusedResponder\(Int32\(pid\), root: ax, access: access, cache: request\.keyboardResponderCache\)/);
  const responderHarness = await readFile(new URL('./fixtures/glr1e2-focus.swift', import.meta.url), 'utf8');
  const harness = (await readFile(new URL('./fixtures/glc1-menu.swift', import.meta.url), 'utf8'))
    .replace('var previous = 0', policy + responderHarness + '\nvar previous = 0');
  const swift = join(bank, 'fixture.swift'), binary = join(bank, 'fixture');
  await writeFile(swift, 'var glr1e3Mutation = "none"\n' + source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
    { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  assert.equal(compile.status, 0, compile.stderr);
  const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
  const withClient = async (fixture, run) => {
    const client = createDriverClient({ driverPlatform: 'darwin', platform: 'darwin', requiredMethods: ['getAXState', 'click', 'fixturePolicy', 'fixtureFocus'],
      prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
        const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, GPM5_CLIENT_FIXTURE: '1' },
          stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(fixture) + '\n');
        return child;
      } }) });
    try { return await run(client); } finally { await client.close(); }
  };
  // Safari engine recording: safari-sleight-b10-r1/demoid/events.jsonl:7.
  // Glide recordings: gint11c-fresh-e5/<slot>/transcript.jsonl, Safari line 94
  // (depth 2), notes-table line 8. AX roles, flags, titles and IDs come from
  // those rows through the existing recordedFixture adapter, with no AXWindowNumber.
  const engine = JSON.parse(await readFile(new URL('./fixtures/browser-open-real-trees.json', import.meta.url), 'utf8'))[1];
  const safari = await readFile(new URL('./fixtures/glr1e-safari-shallow.txt', import.meta.url), 'utf8');
  const notes = await readFile(new URL('./fixtures/glr1e-notes-table.txt', import.meta.url), 'utf8');
  const binding = { windowId: '7', processStart: '1.2' };
  for (const [name, text] of [['Safari engine', engine.tree], ['Safari Glide shallow', safari], ['TextEdit notes-table', notes]]) {
    await t.test(name + ' defaults to menu titles only', async () => {
      const fixture = recordedFixture(text);
      await withClient(fixture, async client => {
        const read = await client.request('getAXState', binding);
        assert.equal(read.truncated, false);
        const suffix = read.text.slice(read.text.indexOf(' menu bar'));
        assert.doesNotMatch(suffix, /\n\t\t\d+ /);
        assert.ok(read.text.length < 10000);
        if (name === 'TextEdit notes-table') {
          await assert.rejects(client.request('click', { ...binding, readId: read.readId, args: [{ label: 'Table…' }] }),
            { code: 'STALE_ELEMENT' });
        }
        const reread = await client.request('getAXState', binding);
        assert.equal(reread.text, read.text, 'cache and fresh walk agree');
        t.diagnostic(JSON.stringify({ recording: name, beforeCharacters: text.length, afterCharacters: read.text.length,
          beforeBytes: Buffer.byteLength(text), afterBytes: Buffer.byteLength(read.text) }));
      });
    });
  }
  await t.test('recorded notes-table dormant state is unknown, open state stays disabled', async () => {
    for (const expanded of [false, true]) {
      const fixture = recordedFixture(notes);
      const format = fixture.menu.children.find(node => node.AXTitle === 'Format');
      assert.ok(format);
      format.AXExpanded = expanded;
      await withClient(fixture, async client => {
        const read = await client.request('getAXState', { ...binding, menuRequests: ['Format'] });
        const row = read.text.split('\n').find(line => /menu item .*Table…/.test(line));
        assert.ok(row, read.text);
        assert.match(row, expanded ? /disabled/ : /state unknown until opened/);
        if (!expanded) assert.doesNotMatch(row, /disabled/);
        // D157 (strip1a) deleted the disabled-command refusal at the press; the printed state stays.
      });
    }
  });
  await t.test('title inspection exposes enabled commands for the real client menu press', async () => {
    const fixture = recordedFixture(notes);
    await withClient(fixture, async client => {
      const first = await client.request('getAXState', binding);
      assert.doesNotMatch(first.text, /menu item .*Font/);
      const inspected = await client.request('click', { ...binding, readId: first.readId, args: [{ label: 'Format' }] });
      // D157 (strip1a): the inspection reply no longer carries its own tree text.
      assert.equal(inspected.semantics, 'menu-inspection');
    });
  });
  await t.test('GINT12B secure and text-input facts retain one role despite label-batch resampling', async () => {
    for (const [roles, secure, textInput] of [
      [['AXButton', 'AXTextField'], false, false],
      // D157 (strip2 F5): the Password title is not a secure signal, so the text field is a plain text input.
      [['AXTextField', 'AXButton'], false, true],
    ]) {
      const focused = { AXRole: roles[0], AXTitle: 'Password', gint12bRoles: roles,
        AXParent: { AXRole: 'AXWindow', key: 'bound' } };
      await withClient(recordedFixture(notes), async client => {
        const result = await client.request('fixturePolicy', { args: [{ focused }] });
        assert.equal(result.focusedSecureField, secure);
        assert.equal(result.focusedTextInput, textInput);
        // D157 (strip2 F5) deleted the text-name batch that re-read AXRole, so the role is read once, from the
        // ancestry proof, and both policy facts use it.
        assert.equal(result.roleReads, 1);
        assert.equal(evaluateAppPolicy({ ...facts, ...result, operation: 'typeText' }).allow, !secure);
      });
    }
  });
  await t.test('focus ancestry and password or masked fields never become plain evidence', async () => {
    const root = { AXRole: 'AXWindow', key: 'bound' };
    const plain = { AXRole: 'AXTextField', AXTitle: 'Search', AXParent: root };
    const focusedCases = [
      [undefined, undefined], [plain, false],
      [{ AXRole: 'AXSecureTextField', forbidReads: ['AXValue'] }, true],
      [{ AXSubrole: 'AXSecureTextField', forbidReads: ['AXValue'] }, true],
      [{ ...plain, AXSubrole: 'AXSecureTextField', forbidReads: ['AXValue'] }, true],
      [{ ...plain, AXParent: { AXRole: 'AXGroup', AXSubrole: 'AXSecureTextField', forbidReads: ['AXValue'] } }, true],
      [{ ...plain, AXParent: { AXRole: 'AXSecureTextField', forbidReads: ['AXValue'] } }, true],
      // D157 (strip2 F5): names are not a secure signal; a secure role, subrole, ancestor or masked value still is.
      [{ ...plain, AXTitle: 'Password' }, false], [{ ...plain, AXIdentifier: 'password' }, false],
      [{ ...plain, AXValue: '••••' }, true], [{ ...plain, AXValue: '****' }, true],
      [{ ...plain, AXValue: ' •••• ' }, true],
      [{ ...plain, AXValue: 'hello' }, false], [{ ...plain, AXParent: null }, 'unavailable'],
      [{ ...plain, AXTitle: 'Password', AXHelp: { axError: -25204 } }, false],
      [{ ...plain, AXValue: { axError: -25204 } }, 'unknown'],
      [{ ...plain, AXParent: { AXRole: 'AXWindow', key: 'other' } }, 'unavailable'],
      [{ ...plain, AXRole: 'AXTextArea', forbidReads: ['AXValue'] }, false],
      [{ ...plain, AXRole: 'AXComboBox' }, false],
      [{ ...plain, AXRole: 'AXSearchField' }, false],
      [{ ...plain, AXRole: { axError: -25204 } }, 'unavailable'],
      [{ ...plain, AXParent: { AXRole: 'AXGroup', AXParent: { axError: -25204 } } }, 'unavailable'],
    ];
    await withClient(recordedFixture(notes), async client => {
      for (const [focused, expected] of focusedCases) {
        const result = await client.request('fixturePolicy', { args: [focused ? { focused } : {}] });
        assert.equal(result.focusedSecureField, expected, JSON.stringify(focused));
        const textInput = typeof expected !== 'boolean' || !focused?.AXRole ? undefined :
          ['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSearchField'].includes(focused.AXRole);
        assert.equal(result.focusedTextInput, textInput, JSON.stringify(focused));
        const decision = evaluateAppPolicy({ ...facts, ...result, operation: 'typeText' });
        assert.equal(decision.allow, expected !== true && expected !== 'unknown', String(JSON.stringify(focused)));
      }
    });
  });
  await t.test('Safari recorded web fields use proven window or web-area focus through the real client', async () => {
    for (const task of ['form-travel', 'form-settings']) {
      // glr1e-live/safari-haiku-<task>-G-r1/transcript.jsonl:99 and :71.
      // The recording supplies roles, ancestry, labels and the absence of a
      // focused row. AX focus relations below are controlled provider variants,
      // not attributes claimed to have been captured by the text recording.
      const text = await readFile(new URL(`./fixtures/glr1e2-safari-${task}.txt`, import.meta.url), 'utf8');
      const fixture = recordedFixture(text), nodes = {};
      const visit = (node, parent, path = '7') => {
        const { children, ...attrs } = node;
        nodes[path] = { ...attrs, key: path, ...parent ? { AXParent: parent } : {},
          children: children.map((_, i) => path + '/' + i) };
        children.forEach((child, i) => visit(child, path, path + '/' + i));
      };
      visit(fixture.trees['7']);
      // calculator-tree.txt rows 0 to 3 record window > split group > scroll
      // area > AXList HistoryView. Graft that recorded subtree under the bound
      // window only for controlled native-focus variants, without adding it
      // to Safari's discovery children.
      const calculator = recordedFixture(await readFile(new URL('./fixtures/calculator-tree.txt', import.meta.url), 'utf8'));
      visit(calculator.trees['7'].children[0], '7', 'calculator');
      const list = Object.keys(nodes).find(key => nodes[key].AXRole === 'AXList');
      const field = Object.keys(nodes).find(key => nodes[key].AXRole === 'AXTextField' && nodes[key].AXTitle === 'Reference code');
      const web = Object.keys(nodes).find(key => nodes[key].AXRole === 'AXWebArea');
      const toolbar = Object.keys(nodes).find(key => nodes[key].AXRole === 'AXToolbar');
      const button = Object.keys(nodes).find(key => nodes[key].AXIdentifier === 'NewTabButton');
      const address = Object.keys(nodes).find(key => nodes[key].AXIdentifier === 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD');
      assert.ok(toolbar && button && address && list);
      assert.ok(field && web);
      assert.equal(Object.values(nodes).some(node => node.AXFocused), false);
      await withClient(fixture, async client => {
        const read = await client.request('getAXState', binding);
        assert.match(read.text, /Reference code/);
        const variants = [
          ['unknown', {}, undefined],
          ['app field', { appFocus: field }, false],
          ['window field', { windowFocus: field }, false],
          ['window focus is not a text input', { windowFocus: field, nonText: true }, false, field],
          ['bound window is the responder', { windowFocus: '7' }, false, '7'],
          ['app web area', { appFocus: web, webFocus: field, fieldFocused: true }, false],
          ['window web area', { windowFocus: web, webFocus: field, fieldFocused: true }, false],
          ['web-area relation', { webFocus: field, fieldFocused: true }, false],
          ['page focus without field focus', { webFocus: field }, undefined],
          ['page focus with false field focus', { webFocus: field, fieldFocused: false }, undefined],
          ['native window button vetoes stale page', { windowFocus: button, webFocus: field, fieldFocused: true }, false, button],
          ['native app button vetoes stale page', { appFocus: button, webFocus: field, fieldFocused: true }, false, button],
          ['native toolbar vetoes app page', { appFocus: web, windowFocus: toolbar, webFocus: field, fieldFocused: true }, false, toolbar],
          ['native toolbar vetoes stale page', { windowFocus: toolbar, webFocus: field, fieldFocused: true }, false, toolbar],
          ['native list vetoes stale page', { windowFocus: list, webFocus: field, fieldFocused: true }, false, list],
          ['conflicting native responders refuse', { appFocus: button, windowFocus: toolbar }, undefined],
          ['native secure button subrole wins', { windowFocus: field, nonText: true, secure: 'subrole' }, true],
          ['named page link cannot borrow second page', { appFocus: web, webFocus: button, twoWebAreas: true, fieldFocused: true }, undefined],
          ['named empty page cannot borrow second page', { appFocus: web, twoWebAreas: true, fieldFocused: true }, undefined],
          ['foreign walk sibling', { foreign: toolbar, webFocus: field, fieldFocused: true }, undefined],
          ['foreign pid', { windowFocus: field, foreign: field }, undefined],
          ['foreign ancestor', { windowFocus: field, foreign: web }, undefined],
          ['ambiguous web focus', { webFocus: field, fieldFocused: true, twoWebAreas: true }, undefined],
          ['ambiguous focus in reverse order', { webFocus: field, fieldFocused: true, twoWebAreas: true, reverseChildren: true }, undefined],
          ['secure walk sibling', { secureWalkNode: toolbar, webFocus: field, fieldFocused: true }, true],
          ['other window', { windowFocus: field, otherWindow: true }, undefined],
          ['secure role', { windowFocus: field, secure: 'role' }, true],
          ['secure subrole', { windowFocus: field, secure: 'subrole' }, true],
          ['secure ancestor', { appFocus: web, webFocus: field, secure: 'ancestor' }, true],
          ['password name', { windowFocus: field, password: true }, false], // D157 (strip2 F5)
          ['masked value', { windowFocus: field, masked: true }, true],
          ['broken ancestry', { windowFocus: field, brokenParent: true }, undefined],
          ['unreadable', { webFocus: field, unreadable: true }, undefined],
          ['cyclic focus', { appFocus: web, webFocus: web }, undefined],
          ['too many nodes', { overflow: true }, undefined],
        ];
        const query = control => client.request('fixtureFocus', { args: [{ nodes, field, web, ...control }] });
        for (const [name, control, expected, native] of variants) {
          const result = await client.request('fixtureFocus', { args: [{ nodes, field, web, ...control }] });
          assert.equal(result.focusedSecureField, expected, `${task}: ${name}`);
          const verdict = evaluateAppPolicy({ ...facts, ...result, focusedTextInput: result.focusedTextInput, operation: 'typeText' });
          assert.equal(verdict.allow, expected !== true, `${task}: ${name}`);
          const keyVerdict = evaluateAppPolicy({ ...facts, ...result, operation: 'pressKey' });
          assert.equal(keyVerdict.allow, expected !== true, `${task}: ${name}: pressKey`);
          if (expected === false) {
            assert.equal(result.responder, native ?? field);
            assert.equal(result.focusedTextInput, !native, `${task}: ${name}: text-input`);
          }
          if (expected === true) assert.equal(verdict.code, 'SECURE_FIELD');
        }
        // Address focus is a proven native responder. A stale page relation
        // must never redirect it to Reference code.
        for (const control of [{ windowFocus: address }, { appFocus: web, windowFocus: address }]) {
          const r = await query({ ...control, webFocus: field, fieldFocused: true });
          assert.equal(r.responder, address);
          assert.equal(r.childReads, 0);
        }
        const plainOracle = r => {
          assert.notEqual(r.focusedTextInput, true, 'the native sample must not invent a text responder');
          for (const operation of ['typeText', 'paste']) {
            assert.equal(evaluateAppPolicy({ ...facts, ...r, focusedTextInput: r.focusedTextInput, operation }).allow, true);
          }
        };
        for (const responder of [button, toolbar, list, '7']) {
          const control = { windowFocus: responder, webFocus: field, fieldFocused: true };
          const result = await query(control);
          plainOracle(result);
          assert.equal(result.responder, responder);
          assert.equal(result.focusedTextInput, false);
          for (const chord of ['Return', 'cmd+s']) {
            const keyed = await query({ ...control, chord });
            assert.equal(keyed.keyboard.ok, true, JSON.stringify(keyed));
            assert.equal(keyed.keyboard.delivery, 'sent-unverified');
            assert.equal(keyed.events.filter(row => row.type === 'keyDown').length, 1);
            assert.ok(keyed.events.every(row => row.pid === 42));
          }
        }
        const buttonMutant = await query({ windowFocus: button, webFocus: field, fieldFocused: true, mutation: 'button-is-text' });
        assert.throws(() => plainOracle(buttonMutant), assert.AssertionError);
        for (const [mutation, control] of [
          ['ignore-window', { windowFocus: button }],
          ['ignore-window', { windowFocus: toolbar }],
          ['ignore-app', { appFocus: button }],
          ['walk-pid', { foreign: toolbar }],
          ['no-field-focus', { fieldFocused: false }],
        ]) {
          const c = { webFocus: field, fieldFocused: true, ...control };
          plainOracle(await query(c));
          const broken = await query({ ...c, mutation });
          assert.throws(() => plainOracle(broken), assert.AssertionError, mutation);
        }
        for (const [mutation, control] of [['node-bound', { nodeCount: 257 }], ['link-bound', { focusLinks: 8 }]]) {
          const c = { ...control, webFocus: field, fieldFocused: true };
          plainOracle(await query(c));
          const broken = await query({ ...c, mutation });
          assert.equal(broken.responder, field, mutation + ' ' + JSON.stringify({ failure: broken.sampleCode, samples: broken.samples }));
          assert.throws(() => plainOracle(broken), assert.AssertionError, mutation);
        }
        assert.equal((await query({ nodeCount: 256, webFocus: field, fieldFocused: true })).responder, field);
        assert.equal((await query({ focusLinks: 7, webFocus: field, fieldFocused: true })).responder, field);
        const typedOracle = r => {
          assert.equal(r.typing.ok, true, JSON.stringify(r));
          assert.equal(r.typing.charactersDelivered, 3);
          assert.equal(r.events.filter(row => row.type === 'keyDown').length, 3);
          assert.ok(r.events.every(row => row.pid === 42));
        };
        const typed = await query({ webFocus: field, fieldFocused: true, typing: true });
        typedOracle(typed);
        t.diagnostic(JSON.stringify({ recording: task, providerOnly: true, samples: typed.samples }));
        // D157 (strip1a) deleted the per-key focus samples while typing, their per-post-walk mutant and the mid-text
        // change refusals.
      });
    }
  });
});
