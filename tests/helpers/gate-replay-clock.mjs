import { readFileSync } from 'node:fs';
import { replaceOnce } from './replace-once.mjs';

export const gateClock = readFileSync(new URL('../fixtures/gate-replay-clock.swift', import.meta.url), 'utf8');

// Only the complete, inert driver replays have these spacing loops. Advance
// by the requested wait at each iteration, retaining every intervening guard.
// Never substitute arbitrary sleeps (in particular the real D122 controls).
export function clockedDriver(source) {
  for (const duration of ['step.delay', 'min(0.02, max(0, until - ProcessInfo.processInfo.systemUptime))',
    'min(0.02, left, remaining)', 'remaining']) {
    source = replaceOnce(source, 'Thread.sleep(forTimeInterval: ' + duration + ')', 'GateReplayClock.wait(' + duration + ')');
  }
  return source + '\n' + gateClock;
}

// Charge the retained patch read and its final hit independently. The
// elapsed host delay is not a second AX read or an extra pointer event.
export function clockedPlacement(entry) {
  const capture = 'if gateCaptureInProgress {';
  // strip1a removed the gate's own hit test. The registrar's coordinate hit test carries the host stall.
  const hit = 'coordinateHitTest: hitTest)';
  if (entry.includes('let hitBegan =')) {
    entry = replaceOnce(entry, 'let hitBegan = ProcessInfo.processInfo.systemUptime',
      'let hitBegan = Foundation.ProcessInfo.processInfo.systemUptime');
    entry = replaceOnce(entry, '(ProcessInfo.processInfo.systemUptime - hitBegan)',
      '(Foundation.ProcessInfo.processInfo.systemUptime - hitBegan)');
    entry = replaceOnce(entry, 'else { Thread.sleep(forTimeInterval: $0) }', 'else { GateReplayClock.wait($0) }');
  } else {
    const pause = entry.includes('pause: { _ in }') ? '_ in' : 'Thread.sleep(forTimeInterval: $0)';
    entry = replaceOnce(entry, `pause: { ${pause} }, restore:`, 'pause: GateReplayClock.wait, restore:');
  }
  entry = replaceOnce(entry, capture, capture + '\n            GateReplayClock.wait(0.001)');
  entry = replaceOnce(entry, 'return ["events": events, "posts": posts', 'return ["stallMs": placementStall, "events": events, "posts": posts');
  entry = replaceOnce(entry, 'runtime.registerRuntimeInputs(', `var placementStall = 0
let placementHit: (CGPoint) throws -> DriverNode? = { point in
    GateReplayClock.stall(options["hostMs"] as? Int ?? 0)
    placementStall = options["hostMs"] as? Int ?? 0
    GateReplayClock.wait(0.001)
    return try hitTest(point)
}
runtime.registerRuntimeInputs(`);
  return replaceOnce(entry, hit, 'coordinateHitTest: placementHit)');
}

// These two recorded Word replays also supply templates for unrelated
// suites. Adapt only this assembly. Preserve the independent cost samples.
export function clockedCensus(entry) {
  entry = replaceOnce(entry, '"censusCopySeconds"] {', '"censusCopySeconds", "hostMs"] {');
  entry = replaceOnce(entry, '"clockOffset": gkw3ClockOffset', '"clockOffset": gkw3ClockOffset, "stalled": stalledCopy');
  const charge = 'gkw3ClockOffset += control["censusCopySeconds"] as? Double ?? 0';
  entry = replaceOnce(entry, 'func gkw3Now() -> Double { ProcessInfo.processInfo.systemUptime + gkw3ClockOffset }',
    'var stalledCopy = false');
  entry = replaceOnce(entry, charge, `if !stalledCopy, let ms = control["hostMs"] as? Int {
        stalledCopy = true
        GateReplayClock.stall(ms)
    }
    let cost = control["censusCopySeconds"] as? Double ?? 0
    gkw3ClockOffset += cost
    GateReplayClock.wait(cost)`);
  entry = replaceOnce(entry, 'now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }',
    'now: GateReplayClock.now, pause: GateReplayClock.wait');
  // strip3 deleted the census cost handler these two anchors timed.
  return entry;
}
