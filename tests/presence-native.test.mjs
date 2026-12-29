import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

const read = file => readFileSync(new URL('../plugins/sleight/lib/' + file, import.meta.url), 'utf8');
test('presence with frozen and healthy counters in the stage and status click', { skip: process.platform !== 'darwin' }, async t => {
  const stage = read('direct-browser/native/character-stage.swift');
  const gate = read('mac-driver/native/DriverGate.swift');
  const input = stage.slice(stage.indexOf('func stageInputAge()'), stage.indexOf('func stageRectValid('));
  const motion = gate.slice(gate.indexOf('    private static func statusCursorMotion()'), gate.indexOf('    private static func statusCursorPosition()'));
  assert.ok(input && motion);
  const simulate = s => s.replaceAll('CGEventSource.', 'Sensor.');
  const source = `import Foundation
import CoreGraphics
var device = 60.0, hidAge = 60.0, sessionAge = 60.0
var hid: UInt32 = 10, session: UInt32 = 10
func deviceIdleSeconds() -> Double { device }
enum Sensor {
    static func counterForEventType(_ state: CGEventSourceStateID, eventType: CGEventType) -> UInt32 {
        guard eventType == .mouseMoved else { return 0 }
        return state == .hidSystemState ? hid : session
    }
    static func secondsSinceLastEventType(_ state: CGEventSourceStateID, eventType: CGEventType) -> Double {
        guard eventType == .mouseMoved || eventType.rawValue == UInt32.max else { return 3600 }
        return state == .hidSystemState ? hidAge : sessionAge
    }
}
${simulate(input)}
enum Gate {
${simulate(motion)}
    static func check(_ action: () -> Void) -> Bool {
        let before = statusCursorMotion()
        action()
        return statusCursorMotion() == before
    }
}
var rows: [String: Bool] = [:]
hidAge = 194195; sessionAge = 5; device = 4.9
rows["stage first read with frozen HID"] = stageInputAge() == 5
sessionAge = 1924.3; device = 4.9
rows["our typing leaves a frozen stage idle"] = stageInputAge() == 1924.3
device = 0
rows["unreadable device yields on frozen HID"] = stageInputAge() == 0
device = 90; sessionAge = 1
rows["older device wins on frozen HID"] = stageInputAge() == 90
hidAge = 60; sessionAge = 60; device = 60
rows["stage baseline"] = stageInputAge() == 60
device = 0; hidAge = 61
rows["resting finger keeps HID age"] = stageInputAge() == 61
rows["healthy motion cancels cursor restore"] = !Gate.check {
    hid += 1; session += 1; hidAge = 0.397; sessionAge = 0.397; device = 0.1
}
rows["healthy stage preserves 0.297 s gap"] = stageInputAge() == 0.397
hidAge += 10; device += 10
_ = stageInputAge()
rows["session post alone leaves cursor restore intact"] = Gate.check {
    session += 1; sessionAge = 0; hidAge += 1; device += 1
}
rows["session post alone leaves stage idle"] = stageInputAge() == hidAge
rows["session-only motion cannot identify the person"] = Gate.check {
    session += 1; device = 0.1; sessionAge = 0.397; hidAge += 1
}
rows["stage yields on frozen motion"] = stageInputAge() < 1
device += 2; sessionAge += 2; hidAge += 2
rows["stage follows the older of the two clocks"] = abs(stageInputAge() - 2.397) < 1e-9
hidAge = 5.25; sessionAge = 0.25; device = 0
rows["stage requires more than the margin"] = stageInputAge() == 5.25
hid += 1; session += 1; device = 0; hidAge = 0.32
rows["stage recovers with HID"] = stageInputAge() == 0.32
print(String(data: try JSONSerialization.data(withJSONObject: rows), encoding: .utf8)!)`;
  assert.doesNotMatch(source, /IORegistryEntry|CGEventSource\./);
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-presence-')));
  const file = join(root, 'main.swift'), binary = join(root, 'presence');
  writeFileSync(file, source);
  const build = spawnSync('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), file, '-o', binary],
    { encoding: 'utf8', timeout: 180000, killSignal: 'SIGKILL' });
  assert.equal(build.status, 0, build.stderr);
  const run = spawnSync(binary, [], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(run.status, 0, run.stderr);
  for (const [name, ok] of Object.entries(JSON.parse(run.stdout))) await t.test(name, () => assert.equal(ok, true));
});
