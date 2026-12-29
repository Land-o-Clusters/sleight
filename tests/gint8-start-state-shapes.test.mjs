import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Recorded nine2-live shapes: 86f24f8f has a Finder window with no AXTitle;
// b9f29427 has a running application whose launchDate is nil. No AXWindowNumber
// or other window identity is invented. The production snapshot block runs
// against inert providers, so neither compilation nor execution inspects apps.
test('production snapshot accepts the recorded untitled Finder and missing launch-date shapes', { skip: process.platform !== 'darwin' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gint8-state-shapes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = readFileSync(new URL('../bench/glf5-start-state.swift', import.meta.url), 'utf8');
  const birth = source.slice(source.indexOf('func birth('), source.indexOf('func perform('));
  const snapshot = source.slice(source.indexOf('    if action == "snapshot" {'), source.indexOf('    guard let bundle = request["bundle"]'));
  assert.ok(birth.length > 0 && snapshot.length > 0);
  const swift = `import Foundation
  typealias AXUIElement = [String: Any]
  let allowed = Set(["com.apple.finder"])
  let missingDate = CommandLine.arguments.contains("missing-date")
  let untitled = CommandLine.arguments.contains("untitled")
  class NSRunningApplication {
      let processIdentifier: Int32 = 101
      let bundleIdentifier: String? = "com.apple.finder"
      var launchDate: Date? { missingDate ? nil : Date(timeIntervalSince1970: 1) }
      static func runningApplications(withBundleIdentifier bundle: String) -> [NSRunningApplication] { [NSRunningApplication()] }
  }
  class NSWorkspace {
      static let shared = NSWorkspace()
      var frontmostApplication: NSRunningApplication? { NSRunningApplication() }
  }
  func fail(_ message: String) throws -> Never { throw NSError(domain: "StartState", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
  func windows(_ app: NSRunningApplication) throws -> [AXUIElement] { untitled ? [[:]] : [["AXTitle": "Files-ab12-0123456789abcdef"]] }
  func attr(_ window: AXUIElement, _ key: String) -> Any? { window[key] }
  func hasDialog(_ windows: [AXUIElement]) -> Bool { false }
  func documentsSaved(_ windows: [AXUIElement], _ bundle: String) -> Bool { true }
  ${birth}
  func perform(_ request: [String: Any]) throws -> [String: Any] {
      let action = "snapshot"
      ${snapshot}
      try fail("Invalid action")
  }
  do {
      let result = try perform(["bundles": ["com.apple.finder"]])
      print(String(data: try JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
  } catch { fputs("\\(error.localizedDescription)\\n", stderr); exit(1) }
  `;
  const file = join(dir, 'snapshot.swift'), binary = join(dir, 'snapshot'); writeFileSync(file, swift);
  const compile = spawnSync('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(dir, 'modules'), file, '-o', binary],
    { encoding: 'utf8', timeout: 180000, killSignal: 'SIGKILL' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = args => spawnSync(binary, args, { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  await t.test('untitled Finder window does not count as a fixture', () => {
    const result = run(['untitled']); assert.equal(result.status, 0, result.stderr);
    const state = JSON.parse(result.stdout); assert.equal(state.finderFixtureWindowCount, 0);
    assert.equal(state.targets[0].windowCount, 1);
    assert.equal(state.targets[0].processes[0].processStartedAtMs, 1000);
  });
  await t.test('missing launch date is recorded as null while fixture detection remains active', () => {
    const result = run(['missing-date']); assert.equal(result.status, 0, result.stderr);
    const state = JSON.parse(result.stdout); assert.equal(state.finderFixtureWindowCount, 1);
    assert.equal(state.targets[0].processes[0].processStartedAtMs, null);
  });
});
