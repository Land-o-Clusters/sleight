// 2026-12-27: open_file on a cold TextEdit refused with step=renderer-process. The renderer checks looked the app up by
// pid once and took an empty answer, which a fresh app can give for a millisecond or two (openrace2), for another app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

const scripted = `
final class ScriptedApp {
    // Building the providers looks an app up too, before a row sets its script.
    static var script = ["ok"], looks = 0
    let state: String
    init?(processIdentifier: pid_t) {
        state = Self.script[min(Self.looks, Self.script.count - 1)]; Self.looks += 1
        if state == "gone" { return nil }
    }
    var isTerminated: Bool { false }
    var bundleIdentifier: String? { state == "no bundle" ? nil : state == "other bundle" ? "org.test.Other" : "org.test.Editor" }
    var bundleURL: URL? { URL(fileURLWithPath: "/fixture/Editor.app") }
    var executableURL: URL? { URL(fileURLWithPath: "/fixture/Editor.app/Contents/MacOS/Editor") }
}
`;

// The checks skip themselves over a fixture inventory. Here they run, against the scripted lookups and this process.
function seams(source) {
  const swap = (from, to, change) => {
    const at = source.indexOf(from), end = source.indexOf(to, at + from.length);
    assert.ok(at > 0 && end > at, from);
    source = source.slice(0, at) + change(source.slice(at, end)) + source.slice(end);
  };
  const app = text => text.replaceAll('NSRunningApplication(processIdentifier:', 'ScriptedApp(processIdentifier:');
  const once = (from, to) => { assert.equal(source.split(from).length, 2, from); source = source.replace(from, () => to); };
  swap('static func listed(', '\n    }\n', app);
  swap('// Source: DriverRenderer.swift', '// Source: ', app);
  swap('// Source: DriverGateRenderer.swift', '// Source: ', app);
  swap('func proveGateRendererEnable(', '\n    }\n', text => text
    .replace('if let fixture = inventory.fixture {', 'if inventory.fixture == nil, let fixture = inventory.fixture {')
    .replace('app = DriverNode(AXUIElementCreateApplication(pid))', 'app = DriverNode(fake: inventory.fixture!["gateRendererApp"] as! DriverObject, path: "renderer")'));
  once('private func rendererProviders(', 'func rendererProviders(');
  once('let app = inventory.fixture == nil ? AXUIElementCreateApplication', 'let app = true ? AXUIElementCreateApplication');
  once('guard self.inventory.fixture == nil else { return true }\n', '\n');
  once('if core.inventory.fixture == nil {\n                    guard driverStart', 'if true {\n                    guard driverStart');
  once('if inventory.fixture != nil { return true }\n        return driverStart(proof.process.pid)', 'return driverStart(proof.process.pid)');
  return source + scripted;
}

test('a renderer check waits out an empty lookup of a living process', { skip: process.platform !== 'darwin', timeout: 400000 }, async t => {
  const rows = replay(t, 'blink20-lookup', {}, seams);
  for (const site of ['identity', 'restore', 'read', 'hold', 'activation']) {
    const row = name => `${site}, ${name}: ${JSON.stringify(rows[site]?.[name])}`;
    for (const name of ['ready', 'gone for two looks'])
      await t.test(`${site}: ${name} passes`, () => assert.equal(rows[site][name].passed, true, row(name)));
    // An app object with no bundle ID is an answer too. Only an empty lookup is waited out.
    for (const [name, what] of [['another bundle ID', 'another bundle ID'], ['no bundle ID yet', 'an app object with no bundle ID']])
      await t.test(`${site}: ${what} is refused at once`, () =>
        assert.deepEqual([rows[site][name].passed, rows[site][name].looks], [false, 1], row(name)));
    await t.test(`${site}: an app that never shows is refused within the time there is`, () => {
      assert.equal(rows[site].never.passed, false, row('never'));
      assert.ok(rows[site].never.looks > 1 && rows[site].never.ms < 3000, row('never'));
    });
    // The read's own check runs many times in one read, so only the others count their looks.
    if (site !== 'read') await t.test(`${site}: an app that is there takes one look`, () => assert.equal(rows[site].ready.looks, 1, row('ready')));
  }
  await t.test('a process that ended is refused without waiting', () => {
    for (const site of ['identity', 'restore', 'hold'])
      assert.deepEqual([rows.ended[site].passed, rows.ended[site].looks], [false, 0], site + JSON.stringify(rows.ended[site]));
  });
});
