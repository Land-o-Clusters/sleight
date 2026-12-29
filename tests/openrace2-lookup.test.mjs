// 2026-12-25: right after a start, macOS's lookup of TextEdit by its pid found nothing for 1.7 ms, just after it had found it.
// Glide took that for another app, and open_file refused 3 of 10 fresh starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

// Each planted fault (OPENRACE2_MUTANT) must turn a test here red.
const mutants = {
  'one look': ['            Thread.sleep(forTimeInterval: 0.001)\n', '            return false\n'],
  'a wrong fact waits': ['guard facts.allSatisfy({ $0.0 == nil || $0.0 == $0.1 }), driverStart(pid) != nil,', 'guard driverStart(pid) != nil,'],
  'an ended process waits': ['$0.0 == $0.1 }), driverStart(pid) != nil,', '$0.0 == $0.1 }),'],
  'the second step looks once': ['DriverAppIdentity.listed(pid, as: verified, before: deadline)', 'DriverAppIdentity.listed(pid, as: verified, before: 0)'],
};
const mutant = process.env.OPENRACE2_MUTANT && mutants[process.env.OPENRACE2_MUTANT];
const scripted = `
final class ScriptedApp {
    static var script: [String] = [], looks = 0
    let state: String
    init?(processIdentifier: pid_t) {
        state = Self.script[min(Self.looks, Self.script.count - 1)]; Self.looks += 1
        if state == "gone" { return nil }
    }
    var isTerminated: Bool { state == "ended" }
    var bundleIdentifier: String? { state.hasSuffix("no bundle") ? nil : state == "other bundle" ? "org.test.Other" : "org.test.Editor" }
    var bundleURL: URL? { state == "no path" ? nil : URL(fileURLWithPath: state == "other path" ? "/fixture/Other.app" : "/fixture/Editor.app") }
    var executableURL: URL? { state == "no program" ? nil
        : URL(fileURLWithPath: "/fixture/Editor.app/Contents/MacOS/" + (state.hasPrefix("other program") ? "Other" : "Editor")) }
}
`;

test('a lookup that finds nothing is no change of the app', { skip: process.platform !== 'darwin', timeout: 400000 }, async t => {
  const rows = replay(t, 'openrace2-lookup', {}, source => {
    if (process.env.OPENRACE2_MUTANT) {
      assert.equal(source.split(mutant[0]).length, 2, process.env.OPENRACE2_MUTANT);
      source = source.replace(mutant[0], mutant[1]);
    }
    const swap = (from, to, change) => {
      const at = source.indexOf(from), end = source.indexOf(to, at);
      assert.ok(at > 0 && end > at, from);
      source = source.slice(0, at) + change(source.slice(at, end)) + source.slice(end);
    };
    const app = text => text.replaceAll('NSRunningApplication', 'ScriptedApp');
    if (source.includes('static func listed(')) swap('static func listed(', '\n    }\n', app);
    // The program path from the kernel and the signature belong to a real app. They come after the lookup and didn't change.
    swap('static func running(_ pid', '\n    }\n', text => app(text).replace('        var buffer =', '        return expected\n        var buffer ='));
    swap('func prepareGateLaunch(', '\n    }\n', app);
    return source + scripted;
  });
  const row = name => name + ' ' + JSON.stringify(rows[name]);
  await t.test('an app that is there takes one look', () => {
    assert.deepEqual([rows.ready.running, rows.ready.second, rows.ready.looks], ['same', true, 1], row('ready'));
  });
  for (const name of ['gone for two looks', 'no bundle ID yet', 'no bundle path yet', 'no program path yet', 'reads as ended while it lives']) {
    await t.test(name + ': the running check looks again', () => assert.equal(rows[name].running, 'same', row(name)));
    await t.test(name + ': the second step of an open looks again', () => assert.equal(rows[name].second, true, row(name)));
  }
  for (const [name, looks] of [['another bundle ID', 1], ['another bundle path', 1], ['another program path', 1],
    ['gone, then another program path', 2], ['another program path, no bundle ID yet', 1], ['a process that ended', 1]])
    await t.test(name + ' is refused at once', () => assert.deepEqual([rows[name].running, rows[name].second, rows[name].looks],
      ['IDENTITY_CHANGED', false, looks], row(name)));
  await t.test('an app that never shows is refused within the time there is', () => {
    assert.deepEqual([rows.never.running, rows.never.second], ['IDENTITY_CHANGED', false], row('never'));
    assert.ok(rows.never.ms >= 200, row('never'));
  });
});
