// The compiled helper and its drivers for the gshown1-native-reuse*.test.mjs files.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc, stageSwiftFixture } from '../../bench/swift-cache.mjs';
import { trackTemp } from '../../scripts/temp-leftovers.mjs';
import { macDriverReplaySource } from '../helpers/ggate-replay-source.mjs';
import { nativeToolsSkip } from './mac-driver-tools.mjs';
import { spawn } from 'node:child_process';
import { createMacDriverClient } from '../../plugins/sleight/lib/mac-driver/client.mjs';

const MUTANTS = {
  root: ['           io.isAcquiredRoot(String(number), start, target), target.bool("AXMain") == true { reused = true }',
    '           target.bool("AXMain") == true { reused = true }'],
  main: ['           io.isAcquiredRoot(String(number), start, target), target.bool("AXMain") == true { reused = true }',
    '           io.isAcquiredRoot(String(number), start, target) { reused = true }'],
  reuseonly: ['        if args["reuseOnly"] as? Bool == true && !reused { throw LocalToolError("Window reuse unavailable; nothing was raised") }',
    '        if false { }'],
  rootgen: ['            if !last.same(bound.root) { rootGenerations[key, default: 0] += 1; lastRoots[key] = bound.root }',
    '            if !last.same(bound.root) { lastRoots[key] = bound.root }'],
  modal: ['            let modal = driverBoolean(attrs["AXModal"]).map { $0 ? "modal" : "modeless" } ?? "unknown"',
    '            let modal = "unknown"'],
  nosubrole: ['                  let subrole = attrs[kAXSubroleAttribute] as? String, !subrole.isEmpty else { return nil }',
    '                  let subrole = Optional(attrs[kAXSubroleAttribute] as? String ?? "") else { return nil }'],
  fakefault: ['                    if !strict && driverAttributeFault(Int32(failure)) { faults?.count += 1 }', ''],
  strictcount: ['            if driverAttributeFault(code) { faults?.count += 1 }', '            faults?.count += 1'],
  titles: ['            catch { throw LocalToolError("A window\'s title or document could not be read; nothing was selected", selectionCritical: true) }', '            catch { }'],
  bound: ['            if let listed = nodes[0].ax, let bound = root.ax { return CFEqual(listed, bound) }\n            guard let listed = nodes[0].fake?["key"] as? String, let bound = root.fake?["key"] as? String else { return false }\n            return listed == bound',
    '            return true'],
  renderedweb: ['            "walkStrict": fingerprinting && !renderedWeb, "helperIncarnation": incarnation,', '            "walkStrict": fingerprinting, "helperIncarnation": incarnation,'],
  critical: ['catch { throw LocalToolError("A window\'s title or document could not be read; nothing was selected", selectionCritical: true) }', 'catch { throw LocalToolError("A window\'s title or document could not be read; nothing was selected") }'],
  walkedroot: ['        if let root = root, !last.same(root) { return nil }\n', ''],
  censuswalked: ['        census["bound"] = nodes.count == 1 && walked.map { root in',
    '        census["bound"] = nodes.count == 1 && ((window["windowId"] as? String).flatMap { id in (window["processStart"] as? String).flatMap { lastRoots[id + "|" + $0] } }).map { root in'],
  listed: ['           listed.contains(where: { $0["windowId"] as? String == String(number) && $0["processStart"] as? String == start && driverInteger($0["pid"]) == pid }),',
    '           !listed.isEmpty,'],
};
const mutant = process.env.GSHOWN1_NATIVE_MUTANT;
let runner, binaryPath, rootDir;
// The fixture bank is keyed on the test file that compiles; it sets this first.
let testFile;
export function useTestFile(url) { testFile = url; }
export function compiled() {
  if (!binaryPath) {
    const root = rootDir = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gshown1-native-')));
    process.on('exit', () => rmSync(root, { recursive: true, force: true }));
    let composed = macDriverReplaySource();
    if (mutant) {
      assert.ok(Object.hasOwn(MUTANTS, mutant), 'known mutant');
      const [before, after] = MUTANTS[mutant];
      assert.equal(composed.split(before).length, 2, 'mutation anchor matches exactly once');
      composed = composed.replace(before, after);
    }
    const at = composed.lastIndexOf('\ndriverMain()');
    const source = join(root, 'tools.swift'), binary = join(root, 'tools');
    stageSwiftFixture(testFile, source, composed.slice(0, at) + '\n' + readFileSync(new URL('./mac-driver-tools.swift', import.meta.url), 'utf8'));
    const r = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), source, '-o', binary],
      { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 400000, maxBuffer: 65536 });
    assert.equal(r.status, 0, r.stderr);
    binaryPath = binary;
  }
  return binaryPath;
}
export function select(args, fixture, script = 'select-window.js') {
  if (!runner) {
    const binary = compiled();
    runner = (a, f, s) => {
      const out = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 10000,
        // gland1: each row starts through DriverRuntime.handle, which starts the request's person history and gate
        // runtime as a live request does; the gate's admission refuses a raise without them.
        input: JSON.stringify({ script: s, args: a, fixture: f }) + '\n', maxBuffer: 1048576 });
      assert.equal(out.status, 0, out.stderr);
      return JSON.parse(out.stdout.trim().split('\n').at(-1));
    };
  }
  return runner(args, fixture, script);
}

export const pid = 50545, processStart = '1796631223.212756', number = 375518;
export const arrival = 'sleight benchmark — Held-out new-tab 9b8ae8ec';
export const window = (key, title, extra = {}) => ({ key, AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXTitle: title,
  AXWindowNumber: number, AXPosition: [0, 33], AXSize: [1280, 900], AXMain: true, ...extra });
export function run({ windows = [window('w', arrival)], title = 'Held-out new-tab 9b8ae8ec', acquiredRoots = [{ windowId: String(number), processStart, key: 'w' }],
  reuseAcquired = [{ windowId: String(number), processStart, pid }], boundStart = processStart, reuseOnly = false, bound = true } = {}) {
  const fixture = { frontPID: pid, apps: [{ appId: 'com.apple.Safari', name: 'Safari', path: '/Applications/Safari.app', pid, active: true,
    tree: { AXWindows: windows } }], cg: windows.map(w => ({ kCGWindowOwnerPID: pid, kCGWindowNumber: w.AXWindowNumber, kCGWindowLayer: w.layer ?? 0,
    kCGWindowBounds: { X: w.AXPosition[0], Y: w.AXPosition[1], Width: w.AXSize[0], Height: w.AXSize[1] } })),
    driverIdentities: [{ pid, processStart }], acquiredRoots };
  const args = { app: 'Safari', title, ...bound ? { boundProcess: { pid, processStart: boundStart } } : {}, ...reuseAcquired ? { reuseAcquired } : {},
    ...reuseOnly ? { reuseOnly } : {} };
  const { result, events } = select(args, fixture);
  const raised = events.filter(e => e[0] === 'action' && e[2] === 'AXRaise').map(e => e[1]);
  return { result, raised, mained: events.filter(e => e[0] === 'main').map(e => e[1]) };
}
const skip = nativeToolsSkip;
export const opts = { skip, timeout: 500000 };

let wires = 0;
export function wire(fixture) {
  const binary = compiled(), path = join(rootDir, `wire-${++wires}.json`);
  writeFileSync(path, JSON.stringify(fixture));
  return createMacDriverClient({ platform: 'darwin', requiredMethods: ['ping', 'localTool'], prepare: async () => ({
    status: 'ready', spawn: ({ nonce }) => spawn(binary, ['--wire', path], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }),
  }) });
}
