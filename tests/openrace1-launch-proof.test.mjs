// 2026-12-24: open_file on a busy Mac started TextEdit with the file and then said that nothing was sent. The gate looked once at
// what macOS had just launched. Here each fact can come late, and another app still never passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';

// Each planted fault (OPENRACE1_MUTANT) must turn a test here red.
const mutants = {
  'one look': ['            try request.pause(0.005)\n        }\n        // Which', '            break\n        }\n        // Which'],
  'another app waits': ['            if let bundle, bundle != identity.bundleId { break }\n', ''],
  'a quit app waits': ['while result.succeeded, !result.ended {', 'while result.succeeded {'],
  'an error waits': ['while result.succeeded, !result.ended {', 'while !result.ended {'],
  'no trace': ['"event": "launch-proof"', '"event": "launch"'],
};
const mutant = process.env.OPENRACE1_MUTANT && mutants[process.env.OPENRACE1_MUTANT];
const scripted = `
var scriptedTrace: DriverObject?
final class ScriptedLaunch {
    static var now: () -> Double = { 0 }
    static var pidAt = 0.0, startAt = 0.0, bundleAt = 0.0, endedAt = Double.infinity, bundle = "", looks = 0
    init() {}
    init?(processIdentifier: pid_t) { Self.looks += 1; guard processIdentifier == 77 else { return nil } }
    var processIdentifier: pid_t { Self.now() >= Self.pidAt ? 77 : -1 }
    var bundleIdentifier: String? { Self.now() >= Self.bundleAt ? Self.bundle : nil }
    var isTerminated: Bool { Self.now() >= Self.endedAt }
    static func start(_ pid: pid_t) -> String? { pid == 77 && now() >= startAt ? "7.5" : nil }
}
`;

test('a launch macOS confirmed is proven as soon as its facts can be read', { skip: process.platform !== 'darwin', timeout: 400000 }, async t => {
  const rows = replay(t, 'openrace1-launch-proof', {}, source => {
    if (process.env.OPENRACE1_MUTANT) {
      assert.equal(source.split(mutant[0]).length, 2, process.env.OPENRACE1_MUTANT);
      source = source.replace(mutant[0], mutant[1]);
    }
    const swap = (from, to, change) => {
      const at = source.indexOf(from), end = source.indexOf(to, at);
      assert.ok(at > 0 && end > at, from);
      source = source.slice(0, at) + change(source.slice(at, end)) + source.slice(end);
    };
    const app = text => text.replaceAll('NSRunningApplication', 'ScriptedLaunch').replaceAll('driverStart(', 'ScriptedLaunch.start(')
      .replace('driverInputDiagnostic(', 'scriptedTrace = (');
    swap('final class DriverLaunchResult {', '\n}\n', app);
    swap('func proveGateWorkspaceCompletion(', '\n}\n', app);
    return source + scripted;
  });
  const proven = name => assert.deepEqual([rows[name].pid, rows[name].start], [77, '7.5'], name + ' ' + JSON.stringify(rows[name]));
  const refused = name => assert.equal(rows[name].pid, 0, name + ' ' + JSON.stringify(rows[name]));
  await t.test('a launch that is ready at once takes one look', () => { proven('ready'); assert.equal(rows.ready.looks, 1); });
  for (const name of ['late pid', 'late start', 'late bundle', 'late all']) await t.test(name, () => {
    proven(name);
    assert.ok(rows[name].looks > 1, String(rows[name].looks));
  });
  // The deadline is 5 s away, so 4 s tells a failure at once from a wait for it, also on a slow Mac.
  for (const name of ['another app', 'another app, late', 'another app, no start time', 'quit', 'refused by macOS', 'no app']) await t.test(name + ' fails without waiting for the deadline', () => {
    refused(name);
    assert.ok(rows[name].ms < 4000, String(rows[name].ms));
  });
  await t.test('a fact that never comes ends before the request does', () => refused('never'));
  await t.test('a launch it gives up on leaves one trace line with what was missing, and a proven one none', () => {
    const missing = { app: 1, error: 0, ended: 0, pid: 1, start: 1, bundle: 0 };
    for (const [name, facts] of [['never', {}], ['another app', { bundle: 2 }], ['another app, no start time', { bundle: 2, start: 0 }], ['quit', { ended: 1 }],
      ['refused by macOS', { error: 7, start: 0 }], ['no app', { app: 0, pid: 0, start: 0 }]]) {
      const { event, version, call, waitedMs, ...row } = refusalDiagnostic(JSON.stringify(rows[name].trace)) ?? {};
      assert.deepEqual([event, version, call, row], ['launch-proof', 1, 1, { ...missing, ...facts }], name);
      assert.ok(waitedMs >= 0, String(waitedMs));
    }
    assert.equal(rows['late all'].trace, undefined);
  });
});
