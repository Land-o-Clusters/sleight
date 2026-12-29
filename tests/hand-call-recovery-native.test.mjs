import { readConsentHostSource } from '../bench/consent-host-source.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { swiftModuleCache } from '../bench/swift-cache.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';

const root = realpathSync(trackTemp(mkdtempSync(join(tmpdir(), 'sleight-call-recovery-'))));
after(() => rmSync(root, { recursive: true, force: true }));
const variant = process.env.CHV4R_BROKEN;
let binary;
function host() {
  if (binary) return binary;
  let source = readConsentHostSource(new URL('../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url));
  // The compile-only selftest accepts only this test's owned bank, on every system temp volume.
  const bankGuard = `arguments[1].hasPrefix(${JSON.stringify(join('/', 'private', 'tmp') + '/')})`;
  assert.ok(source.includes(bankGuard), 'production selftest bank guard');
  source = source.replace(bankGuard, `arguments[1].hasPrefix(${JSON.stringify(root + '/')})`);
  const mutations = {
    'drop-callback': ['self?.invalidate() }', '/* dropped input callback */ }'],
    'drop-fallback': ['if request != 1 && !ready && result < 2 { result += 3 }', 'if request != 1 && !ready { result = 2 }'],
    'drop-safety': ['if result == 0 { return 2 }', 'if result == 0 { continue }'],
    'drop-restart': ['self?.invalidate(reset: true)', 'self?.invalidate()'],
    'drop-observing-reset': ['if failed || fallback { self?.observing = false }', '/* lost observing reset */'],
    'drop-wake-reset': ['func refreshSubscription() { worker.refreshSubscription() }', 'func refreshSubscription() {}'],
    'drop-hide': ['if self.stageActive, self.stage.event != nil {', 'if false, self.stage.event != nil {'],
    'dirty-before-write': ['if write(pipeEnds[1], &byte, 1) == 1 { dirty = true }', 'dirty = true; _ = write(pipeEnds[1], &byte, 1)'],
    'drop-removal-deadline': ['if changed == 2 { alarm(2); watch.stop(); alarm(0) }', 'if changed == 2 { watch.stop() }'],
  };
  if (variant) {
    const pair = mutations[variant]; assert.ok(pair && source.includes(pair[0]), 'production mutation site');
    source = source.replace(pair[0], pair[1]);
  }
  // Inject time only into the generated worker's safety wait. Production remains unchanged.
  const waitStart = source.indexOf('    func waitForChange() -> Int {');
  const waitEnd = source.indexOf('\nfunc stageCallQueryMain()', waitStart);
  const originalWait = source.slice(waitStart, waitEnd);
  assert.match(originalWait, /let deadline = CACurrentMediaTime\(\) \+ 120/);
  source = source.replace(originalWait, originalWait.replaceAll('CACurrentMediaTime()', 'testSafetyNow()')
    .replace('let deadline = testSafetyNow() + 120',
      'let deadline = testSafetyNow() + 120; testRecord("waiting")')
    .replace('poll(&fds, 2, Int32(ceil(remaining * 1000)))', 'testSafetyPoll(&fds, 2, Int32(ceil(remaining * 1000)))')
    .replace('if result == 0 { return 2 }', 'if result == 0 { testRecord("safety-fired"); return 2 }'));
  source = source.replace('if arguments == ["--stage-call-worker"]', 'if arguments.first == "--stage-call-worker"');
  source = source.replace('let stageCall = StageCallMonitor()',
    'let stageCall = StageCallMonitor(arguments: ["--stage-call-worker", "--test-audio", CommandLine.arguments.last!])');
  let worker = source.slice(source.indexOf('struct StageCallWatchAudio {'), source.indexOf('final class StageCallMonitor {'));
  const originalWorker = worker;
  worker = worker.replace('processes: NarrationAudio.system.processes', 'processes: testAudio.processes')
    .replace('AudioObjectAddPropertyListenerBlock(object, &address, queue, block)', 'testAdd(object, selector, queue, block)')
    .replace('AudioObjectRemovePropertyListenerBlock(object, &address, queue, block)', 'testRemove(object, selector)')
    .replaceAll('NarrationAudio.system.', 'testAudio.')
    .replace('write(pipeEnds[1], &byte, 1)', 'testWakeWrite(pipeEnds[1], &byte, 1)');
  source = source.replace(originalWorker, worker);
  source = source.replace('        } else if let state = row["sample"] as? String,', `
        } else if row["retryReady"] as? Bool == true {
            testAwait("previous reading completion") { !perch.stageCall.pending }
            testPrefetchClock = max(CACurrentMediaTime(), perch.stageCall.retryAt)
        } else if let data = row["audio"] as? [String: Any] {
            let previousSample = perch.stageCall.sampled
            let previousWaits = testEvents().filter { $0 == "waiting" }.count
            if !perch.stageActive, perch.runtime.timers.contains(where: { $0.action == "park" }), let plan = perch.runtime.plan {
                perch.callTestClock = max(perch.now, perch.runtime.began + plan.duration + 0.001)
                perch.perform(perch.runtime.advance(to: perch.now, env: perch.environment))
            }
            // Only the production monitor completion may hide, never a renderer timer.
            perch.wake?.cancel(); perch.wake = nil
            let bank = CommandLine.arguments.last!, file = bank + "/state.json"
            try! FileManager.default.createDirectory(atPath: bank, withIntermediateDirectories: true)
            var state = data
            let oldClock = testSafetyNow()
            state["safetyClock"] = oldClock
            func publish() { try! JSONSerialization.data(withJSONObject: state).write(to: URL(fileURLWithPath: file), options: .atomic) }
            publish()
            let generation = data["generation"] as? Int ?? 0
            if data["wake"] as? Bool == true { perch.stageCall.refreshSubscription() }
            if data["prefetch"] as? Bool == true {
                perch.stageCall.requested = -Double.infinity
                perch.stageCall.prefetch(max(CACurrentMediaTime(), testPrefetchClock))
            }
            if data["failWakeWrite"] as? Bool == true {
                // A failed read can reap its worker before a post-callback receipt is written.
                // Only the deliberately lost write needs this receipt instead of a completion.
                testAwait("failed-write callback for generation \\(generation)") { testEvents().contains("callback:\\(generation)") }
            }
            if let advance = data["advanceSafety"] as? Double {
                testAwait("lost notification for generation \\(generation)") { testEvents().contains("silent:\\(generation)") }
                state["safetyClock"] = oldClock + advance
                publish()
                testAwait("worker observing virtual clock \\(oldClock + advance)") {
                    testEvents().contains("clock-seen:\\(oldClock + advance)")
                }
            }
            let completion = data["prefetch"] as? Bool == true || data["wake"] as? Bool == true ||
                data["event"] as? String == "input" && data["failWakeWrite"] as? Bool != true ||
                data["expectSafety"] as? Bool == true
            if completion {
                let expected = data["unavailable"] as? Bool == true || data["hangRemove"] as? Bool == true ? "unavailable" :
                    data["active"] as? Bool == true ? "input-active" : "quiet"
                testAwait("monitor \\(expected) reading for generation \\(generation), state \\(data)") {
                    perch.stageCall.sampled != previousSample && !perch.stageCall.pending && perch.stageCall.sampleState == expected
                }
                if data["failAdd"] as? Bool != true && data["unavailable"] as? Bool != true && data["hangRemove"] as? Bool != true {
                    // The next request owns its deadline before the next row may advance time.
                    testAwait("next subscribed worker request after generation \\(generation)") {
                        testEvents().filter { $0 == "waiting" }.count > previousWaits
                    }
                }
            }
            if let expected = data["waitForAdds"] as? Int {
                testAwait("\\(expected) installed listeners") { testEvents().filter { $0 == "add" }.count >= expected }
            }
        } else if let state = row["sample"] as? String,`);
  source = source.replace('"shown": perch.stageActive ? perch.stage.shown', '"callState": perch.stageCall.sampleState, "shown": perch.stageActive ? perch.stage.shown');
  source = source.replace('    perch.takeDown()\n}\n#endif', '    stageCallWorker.stop(); perch.takeDown()\n}\n#endif');
  const adapter = readFileSync(new URL('fixtures/call-recovery-audio.swift', import.meta.url), 'utf8');
  source = source.replace('let arguments = Array(CommandLine.arguments.dropFirst(channelValidationOnly ? 2 : 1))',
    adapter + '\nlet arguments = Array(CommandLine.arguments.dropFirst(channelValidationOnly ? 2 : 1))');
  const file = join(root, 'host.swift'); binary = join(root, 'host'); writeFileSync(file, source);
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_CALL_SELFTEST', '-module-cache-path', swiftModuleCache(), file, '-o', binary],
    { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assertChildStatus(built, 0, built.stderr); return binary;
}
const entry = { sheet: 'sheet', row: 0, frames: [0, 1], ms: [200, 200], loop: true, flip: false,
  hotspot: [96, 104], size: [1536, 208], scale: 0.5 };
const states = ['perch', 'perch-peek', 'perch-hop', 'perch-point-left', 'perch-point-right', 'sleep', 'high-five', 'perch-wait',
  'startle', 'jumping', 'running-right', 'running-left', 'error', 'handoff', 'paused'];
const character = size => ({ character: { hand: 'character', nonce: 'a'.repeat(64), seq: 1, id: 'fixture',
  sheet: join(root, 'sheet.png'), extra: null, cell: [192, 208], table: { idle: { ...entry, frames: 2 } },
  perch: { anchor: [96, 150], table: Object.fromEntries(states.map(state => [state, entry])) }, size, stageAttention: false } });
function dump(t, rows, size = 'small') {
  const bank = mkdtempSync(join(root, 'audio-'));
  const result = spawnSync(host(), ['--call-host-selftest', bank], {
    input: [character(size), { ring: true, state: 'paused' }, ...rows].map(JSON.stringify).join('\n') + '\n',
    encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' });
  assertChildStatus(result, 0, result.stderr);
  const replies = result.stdout.trim().split('\n').map(JSON.parse);
  for (const row of replies) { assert.equal(row.windows, 0); assert.equal(row.layers, 0); }
  const events = readFileSync(join(bank, 'events'), 'utf8').trim().split('\n');
  t.diagnostic(JSON.stringify({ size, states: replies.map(r => r.callState), adds: events.filter(e => e === 'add').length }));
  return { replies, events };
}
const native = { skip: process.platform !== 'darwin' };
for (const size of ['small', 'medium', 'stage']) {
  test('native listener callback reaches monitor and hides parked ' + size, native, t => {
    const { replies } = dump(t, [{ audio: { active: false, prefetch: true } },
      { audio: { active: true, event: 'input', generation: 1 } }], size);
    assert.equal(replies.at(-2).visible, true);
    assert.equal(replies.at(-1).callState, 'input-active'); assert.equal(replies.at(-1).visible, false);
    assert.equal(replies.at(-1).reason, 'call');
  });
}
test('listener-add failure keeps per-wake active census hiding and retries subscription', native, t => {
  const { replies, events } = dump(t, [{ audio: { active: false, failAdd: true, prefetch: true } },
    { retryReady: true }, { audio: { active: true, failAdd: true, prefetch: true } },
    { retryReady: true }, { audio: { active: false, prefetch: true } },
    { audio: { active: true, event: 'input', generation: 1 } }]);
  assert.equal(replies[2].callState, 'quiet'); assert.equal(replies[4].callState, 'input-active');
  assert.equal(replies[4].visible, false); assert.equal(replies[6].visible, true);
  assert.equal(replies[7].visible, false); assert.ok(events.filter(e => e === 'add-failed').length >= 2);
});
test('120-second safety branch catches an active reading with no notification', native, t => {
  const { replies, events } = dump(t, [{ audio: { active: false, prefetch: true } },
    { audio: { active: true, event: 'silent', generation: 1, advanceSafety: 119 } },
    { audio: { active: true, event: 'silent', generation: 2, advanceSafety: 1, expectSafety: true } }]);
  const deadlineSeen = events.indexOf('clock-seen:120.0');
  assert.ok(deadlineSeen >= 0, 'worker observes the 120-second deadline');
  assert.ok(events.indexOf('safety-fired') > deadlineSeen, 'safety fires after the worker sees the deadline');
  assert.equal(events.filter(event => event === 'safety-fired').length, 1, 'the real timeout branch fires once');
  assert.equal(replies.at(-2).visible, true); assert.equal(replies.at(-1).callState, 'input-active');
  assert.equal(replies.at(-1).visible, false);
});
test('coreaudiod restart reinstalls lost input listeners before the next call', native, t => {
  const { replies, events } = dump(t, [{ audio: { active: false, prefetch: true, waitForAdds: 3 } },
    { audio: { active: false, event: 'restart', generation: 1, waitForAdds: 6 } },
    { audio: { active: true, event: 'input', generation: 2 } }]);
  assert.equal(replies.at(-1).callState, 'input-active'); assert.equal(replies.at(-1).visible, false);
  assert.ok(events.filter(e => e === 'add').length >= 6, 'restart rebuilds all three listeners before safety deadline');
});
test('failed read clears observing and a later prefetch subscribes and hides', native, t => {
  const { replies } = dump(t, [{ audio: { active: false, prefetch: true } },
    { audio: { unavailable: true, event: 'input', generation: 1 } }, { retryReady: true },
    { audio: { active: true, prefetch: true } }]);
  assert.equal(replies[3].callState, 'unavailable'); assert.equal(replies[3].visible, true);
  assert.equal(replies.at(-1).callState, 'input-active'); assert.equal(replies.at(-1).visible, false);
});
test('sleep/wake control rebuilds the subscription without waiting for the safety deadline', native, t => {
  const { replies, events } = dump(t, [{ audio: { active: false, prefetch: true } },
    { audio: { active: true, event: 'silent', generation: 1, wake: true } }]);
  assert.equal(replies.at(-1).callState, 'input-active'); assert.equal(replies.at(-1).visible, false);
  assert.ok(events.filter(e => e === 'add').length >= 6);
});
test('failed invalidation write leaves dirty clear so the next callback still hides', native, t => {
  const { replies, events } = dump(t, [{ audio: { active: false, prefetch: true } },
    { audio: { active: true, event: 'input', generation: 1, failWakeWrite: true } },
    { audio: { active: true, event: 'input', generation: 2 } }]);
  assert.equal(replies[3].callState, 'quiet'); assert.equal(replies[3].visible, true);
  assert.equal(replies[4].callState, 'input-active'); assert.equal(replies[4].visible, false);
  assert.equal(events.filter(e => e === 'write-failed').length, 1);
});
test('wedged listener removal expires and retains the last successful active hide', native, t => {
  const { replies } = dump(t, [{ audio: { active: true, prefetch: true } },
    { audio: { active: true, event: 'silent', generation: 1, wake: true, hangRemove: true } }]);
  assert.equal(replies.at(-2).callState, 'input-active');
  assert.equal(replies.at(-1).callState, 'unavailable'); assert.equal(replies.at(-1).visible, false);
});
