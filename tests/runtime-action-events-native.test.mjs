import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { createRuntimeActionEvents } from '../plugins/sleight/lib/mac-driver/action-events.mjs';
import { createRuntimeHand } from '../plugins/sleight/lib/hand/runtime-hand.mjs';
import { createCursorEvents } from '../plugins/sleight/lib/hand/events.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// Only fake inventory, keyboard closures and pointer sinks run. The production
// entry point is replaced by an stdin-only fixture; no CGEvent is posted.
const additions = String.raw`
    final class RecordingPointer: DriverPointerSink, DriverPointerPrepared {
        func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { self }
        func send(_ index: Int) throws {}
        func release(_ index: Int) throws {}
    }
    let sink = RecordingPointer()
    for method in DriverPointer.methods {
        runtime.registerAction(method: method, handler: { request, core in
            do {
                let c = try DriverPointer.context(request: request, core: core, geometry: nil, checkPerson: {})
                var aimedAt: TimeInterval?
                let fast = DriverPointerContext(window: c.window, geometry: c.geometry, validateRead: c.validateRead,
                    resolveElement: c.resolveElement, checkBeforePost: c.checkBeforePost,
                    checkReleaseIdentity: c.checkReleaseIdentity, remaining: c.remaining, wait: { _ in },
                    admitInput: {
                        let at = ProcessInfo.processInfo.systemUptime
                        try c.admitInput()
                        if let start = aimedAt, ProcessInfo.processInfo.environment["SLEIGHT_FIXTURE_LEAD"] == "1" {
                            aimedAt = nil // Only the first admission, never the release.
                            FileHandle.standardError.write(Data("lead=\((at - start) * 1000)\n".utf8))
                        }
                    }, actionPlan: { steps in
                        c.actionPlan?(steps)
                        aimedAt = ProcessInfo.processInfo.systemUptime
                    })
                return try DriverPointer.perform(method: request.method, args: request.params["args"] as! [Any], context: fast, sink: sink)
            } catch let error as DriverPointerFault {
                var fault = DriverFault(error.code, error.message, unhealthy: error.unhealthy)
                fault.disposition = error.json.filter { !["code", "message", "unhealthy"].contains($0.key) }; throw fault
            }
        })
    }
    let keyboard = DriverKeyboard(layout: { [:] }, makeEvent: { _ in { _ in } }, pause: {}, beforeInput: { _, _ in })
    keyboard.register(in: runtime, fault: { error in
        var fault = DriverFault(error.code, error.json["message"] as? String, unhealthy: error.unhealthy)
        fault.disposition = error.json.filter { !["code", "message", "unhealthy"].contains($0.key) }; return fault
    })
    runtime.register(method: "settle") { _, _ in ["settled": true, "quietBasis": "digest", "reason": "quiet"] }
`;
const nonce = 'a'.repeat(64);
const binding = { windowId: '7', processStart: 'start' };
const frame = { x: -220, y: 100, width: 400, height: 300 };
const inventory = {
  apps: [{ id: 'test.fake', name: 'PRIVATE-APP', pid: 321, processStart: 'start' }],
  windows: [{ ...binding, app: 'PRIVATE-APP', title: 'PRIVATE-TITLE', pid: 321, bounds: frame,
    onScreen: true, layer: 0, hidden: false }],
  trees: { 7: { AXRole: 'AXWindow', AXTitle: 'PRIVATE-TITLE', AXMinimized: false, AXFullScreen: false, frame, children: [
    { AXRole: 'AXButton', AXTitle: 'PRIVATE-LABEL', AXIdentifier: 'button', frame: { x: -200, y: 120, width: 40, height: 20 } },
    { AXRole: 'AXStaticText', AXTitle: 'PRIVATE-DESTINATION', frame: { x: -100, y: 200, width: 40, height: 20 } },
    { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField', AXValue: 'PRIVATE-VALUE',
      forbidReads: ['AXValue', 'AXTitle', 'AXDescription', 'AXIdentifier', 'AXHelp', 'AXURL'],
      frame: { x: -100, y: 200, width: 40, height: 20 } },
  ] } },
};

test('compiled runtime emits click, text, key, drag and refusal events with fakes only',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-runtime-events-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'driver.swift'), binary = join(root, 'driver'), fixture = join(root, 'fixture.json');
    await writeFile(fixture, JSON.stringify(inventory));
    // No real-app argument is reachable in this fixture, even if invoked incorrectly.
    let composed = macDriverSource()
      .replace('let core = DriverCore(fixture: fixture), runtime', 'guard fixture != nil else { _exit(64) }\n    let core = DriverCore(fixture: fixture), runtime')
      .replace('runtime.install(driverRegistrars)', additions);
    const at = composed.lastIndexOf('\ndriverMain()');
    assert.notEqual(at, -1);
    // Same compiled code and same drained, nonblocking pipe on both arms.
    // Only the early record is omitted in the control. The input mark sits
    // immediately after admit(), before the synthetic delivery and drain.
    composed = composed.slice(0, at).replace('func plan(_ points: [CGPoint]) {',
      'func plan(_ points: [CGPoint], timingControl: Bool = false) {')
      .replace('// First resolved point,', 'if timingControl { return }\n        // First resolved point,') + String.raw`
if CommandLine.arguments.dropFirst().first == "--event-aim-timing" {
    let pair = Pipe(), reader = pair.fileHandleForReading
    let pipe = DriverActionPipe(descriptor: pair.fileHandleForWriting.fileDescriptor, nonce: String(repeating: "a", count: 64))
    let window: DriverObject = ["pid": 42, "windowId": "7", "bounds": ["x": 0, "y": 0, "width": 600, "height": 400]]
    let points = [CGPoint(x: 100, y: 50)]
    var samples = [[Double]]()
    for round in 0..<11 {
        var means = [0.0, 0.0]
        for n in 0..<1000 {
            let arm = (n + round) % 2
            let state = DriverActionState(id: n, method: "click", args: [], pipe: pipe)
            state.prepare(window: window, rect: CGRect(x: 75, y: 25, width: 50, height: 50))
            let begin = ProcessInfo.processInfo.systemUptime
            state.plan(points, timingControl: arm == 0)
            state.admit()
            means[arm] += (ProcessInfo.processInfo.systemUptime - begin) * 1000 / 500
            guard pipe.enabled, reader.availableData.filter({ $0 == 10 }).count == arm + 1 else { _exit(65) }
        }
        if round > 0 { samples.append(means) }
    }
    print(String(decoding: try! JSONSerialization.data(withJSONObject: samples), as: UTF8.self))
} else if CommandLine.arguments.dropFirst().first == "--event-backpressure-selftest" {
    let pipe = DriverActionPipe(descriptor: 3, nonce: String(repeating: "a", count: 64))
    let began = ProcessInfo.processInfo.systemUptime
    for id in 1...20000 {
        let state = DriverActionState(id: id, method: "typeText", args: ["PRIVATE-TYPED-VALUE"], pipe: pipe)
        state.admit(); state.finish(result: ["delivery": "sent-unverified"], error: nil, admitted: true)
    }
    let data = try! JSONSerialization.data(withJSONObject: ["actions": 20000, "elapsedMs": (ProcessInfo.processInfo.systemUptime - began) * 1000])
    print(String(decoding: data, as: UTF8.self))
} else if CommandLine.arguments.dropFirst().first == "--event-disabled-selftest" {
    let request = try! DriverRequest(["protocol": driverProtocol, "platform": "darwin",
        "nonce": String(repeating: "a", count: 64), "id": 1, "method": "click", "params": ["args": [1]],
        "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: String(repeating: "a", count: 64), previous: 0)
    print(request.actionEvent == nil ? "disabled" : "enabled")
} else { driverMain() }
`;
    await writeFile(source, composed);
    const compile = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(root, 'modules'), source, '-o', binary], { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr || String(compile.error));
    t.diagnostic(`fixtureBinaryBytes=${(await stat(binary)).size}`);
    const requests = [
      ['getAXState', binding],
      ['click', { ...binding, readId: 1, args: [1], read: 'full' }],
      ['typeText', { ...binding, readId: 2, args: ['PRIVATE-TYPED-VALUE'] }],
      ['pressKey', { ...binding, readId: 2, args: ['Return'] }],
      ['drag', { ...binding, readId: 2, args: [1, 2] }],
      ['drag', { ...binding, readId: 2, args: [1, 3] }],
      ['click', { ...binding, readId: 999, args: [1] }],
      ['hover', { ...binding, readId: 2, args: [1] }],
      ['getAXState', binding],
    ];
    const child = spawn(binary, ['--fixture', fixture], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, SLEIGHT_DRIVER_EVENTS: '1' },
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const raw = [], out = [], receipts = [];
    const feed = createRuntimeActionEvents();
    const cursor = createCursorEvents({ env: {}, platform: 'darwin', setting: () => ({ stream: true, labels: 'title' }),
      sink: { write: row => out.push(row), close() {} }, repeat: () => ({ unref() {} }), cancelRepeat() {} });
    t.after(() => { feed.close(); cursor.close(); });
    feed.connect(createRuntimeHand({ events: cursor, onReceipt: row => receipts.push(row) }));
    const wire = feed.wire({ nonce, stream: child.stdio[3] });
    let stdout = '', stderr = '';
    child.stdio[3].on('data', bytes => raw.push(bytes.toString()));
    child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
    for (const [index, [method, params]] of requests.entries()) {
      wire.begin(index + 1, method, params);
      child.stdin.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin', nonce, id: index + 1,
        method, params, deadline: Date.now() + 30000 }) + '\n');
    }
    child.stdin.end();
    const [code] = await once(child, 'close'); assert.equal(code, 0, stderr);
    const pointerRecords = [];
    for (const line of stderr.split('\n').filter(Boolean)) {
      const record = refusalDiagnostic(line);
      assert.deepEqual(record, JSON.parse(line));
      if (record.event === 'pointer-scroll-drag') pointerRecords.push([record.kind, record.call]);
      else assert.equal(record.event, 'browser-input-window', line);
    }
    assert.deepEqual(pointerRecords, [[2, 5], [2, 6]]);
    for (let n = 0; n < 32; n++) await new Promise(resolve => setImmediate(resolve));
    const replies = stdout.trim().split('\n').map(JSON.parse);
    assert.equal(replies.length, 9);
    assert.equal(replies[5].error.code, 'SECURE_FIELD');
    assert.equal(replies[5].error.delivery, 'not-sent');
    assert.equal(replies[6].ok, true);
    // D112/D114 retire native hover. The request cannot emit an action event.
    assert.equal(replies[7].error.code, 'METHOD_NOT_FOUND');
    const native = raw.join('').trim().split('\n').map(JSON.parse);
    assert.deepEqual(native.map(row => [row.id, row.phase, row.kind]), [
      [2, 'aim', 'click'], [2, 'act', 'click'], [2, 'done', 'click'], [3, 'act', 'key'], [3, 'done', 'key'],
      [4, 'act', 'key'], [4, 'done', 'key'], [5, 'aim', 'drag'], [5, 'act', 'drag'], [5, 'done', 'drag'],
      [6, 'failed', 'drag'], [7, 'aim', 'click'], [7, 'act', 'click'], [7, 'done', 'click'],
    ]);
    assert.deepEqual(native[0].rect, [-200, 120, 40, 20]); assert.deepEqual(native[0].point, [-180, 130]);
    assert.deepEqual(native[2].outcome, { delivery: 'sent-unverified', settled: true, basis: 'digest' });
    const drag = native.find(row => row.id === 5 && row.phase === 'act');
    assert.equal(drag.path.length, 29); assert.deepEqual(drag.path[0], [-180, 130]); assert.deepEqual(drag.path.at(-1), [-80, 210]);
    assert.deepEqual(native.find(row => row.id === 6).outcome,
      { delivery: 'not-sent', settled: false, basis: 'none' });
    assert.doesNotMatch(JSON.stringify([native, out, receipts]), /PRIVATE-/);
    assert.equal(out.filter(row => row.phase === 'act').length, 5); assert.equal(receipts.length, 6);
    assert.equal(out.filter(row => row.kind === 'move').length, 0);

    await t.test('measure resolved aim to admission in the compiled click fixture without a real input sink', () => {
      const calls = Array.from({ length: 25 }, (_, i) => [
        ['getAXState', binding], ['click', { ...binding, readId: 2 * i + 1, args: [1], read: 'full' }],
      ]).flat();
      const result = spawnSync(binary, ['--fixture', fixture], {
        input: calls.map(([method, params], i) => JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin',
          nonce, id: i + 1, method, params, deadline: Date.now() + 30000 })).join('\n') + '\n',
        env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, SLEIGHT_DRIVER_EVENTS: '1', SLEIGHT_FIXTURE_LEAD: '1' },
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'], encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 });
      assert.equal(result.status, 0, result.stderr);
      const marks = String(result.output[3]).trim().split('\n').map(JSON.parse);
      assert.deepEqual(marks.map(r => r.phase), Array.from({ length: 25 }, () => ['aim', 'act', 'done']).flat());
      const leads = [...result.stderr.matchAll(/^lead=(.+)$/gm)].map(m => Number(m[1])).sort((a, b) => a - b);
      assert.equal(leads.length, 25);
      assert.ok(leads.every(ms => Number.isFinite(ms) && ms >= 0));
      t.diagnostic(JSON.stringify({ aimLeadMs: { count: leads.length, medianMs: leads[12], min: leads[0], max: leads[24] } }));
    });
    await t.test('no event channel means no native action-event state', () => {
      const env = { ...process.env }; delete env.SLEIGHT_DRIVER_EVENTS;
      const disabled = spawnSync(binary, ['--event-disabled-selftest'], { env, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
      assert.equal(disabled.status, 0, disabled.stderr);
      assert.equal(disabled.stdout.trim(), 'disabled');
    });

    await t.test('a disconnected side-channel cannot fail fake actions', async () => {
      const disconnected = spawn(binary, ['--fixture', fixture], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, SLEIGHT_DRIVER_EVENTS: '1' },
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
      disconnected.stdio[3].destroy();
      let output = ''; disconnected.stdout.on('data', bytes => { output += bytes; }); disconnected.stderr.resume();
      const rows = [['getAXState', binding], ['click', { ...binding, readId: 1, args: [1] }]];
      disconnected.stdin.end(rows.map(([method, params], index) => JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin', nonce,
        id: index + 1, method, params, deadline: Date.now() + 5000 })).join('\n') + '\n');
      const [status] = await once(disconnected, 'close'); assert.equal(status, 0);
      assert.equal(JSON.parse(output.trim().split('\n')[1]).result.delivery, 'sent-unverified');
    });
    await t.test('source has no desktop reads in its event projection', async () => {
      const eventSource = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverActionEvents.swift', import.meta.url), 'utf8');
      assert.doesNotMatch(eventSource, /AXUIElement|attributes\(|Thread\.sleep|\.wait\(|NSWindow|CGEvent\(/);
    });
    await t.test('interleaved aim timing at the native input mark, 5000 actions per arm', () => {
      const result = spawnSync(binary, ['--event-aim-timing'], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
      assert.equal(result.status, 0, result.stderr);
      const samples = JSON.parse(result.stdout);
      assert.equal(samples.length, 10);
      const delta = samples.map(([a, b]) => b - a).sort((a, b) => a - b);
      const medianMs = (delta[4] + delta[5]) / 2;
      t.diagnostic(JSON.stringify({ samples, medianMs }));
      assert.ok(Math.abs(medianMs) < 0.5, 'no added millisecond at the input mark');
    });
    await t.test('an unread native event pipe cannot hold up 20000 fake actions', async () => {
      const stalled = spawn(binary, ['--event-backpressure-selftest'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
      let output = ''; stalled.stdout.on('data', bytes => { output += bytes; }); stalled.stderr.resume();
      // Deliberately never subscribe to or read fd 3.
      const [status] = await once(stalled, 'close'); assert.equal(status, 0);
      const measurement = JSON.parse(output); assert.equal(measurement.actions, 20000);
      t.diagnostic(JSON.stringify({ stalledNativePipe: measurement }));
    });
  });

test('an open event channel stays enabled while a writer holds its lock',
  { skip: process.platform !== 'darwin', timeout: 135000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-event-pipe-lock-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const eventSource = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverActionEvents.swift', import.meta.url), 'utf8');
    const end = eventSource.indexOf('final class DriverActionState');
    assert.ok(end > 0);
    const source = join(root, 'pipe.swift'), binary = join(root, 'pipe');
    // Compile the production pipe in isolation. The lock holder exists only in
    // this drawing-free fixture, in the same Swift file as the private lock.
    await writeFile(source, eventSource.slice(0, end) + String.raw`
typealias DriverObject = [String: Any]
extension DriverActionPipe {
    func holdingLock(_ body: () -> Void) { lock.lock(); defer { lock.unlock() }; body() }
}
let pipe = DriverActionPipe(descriptor: 3, nonce: String(repeating: "a", count: 64))
let held = DispatchSemaphore(value: 0), release = DispatchSemaphore(value: 0)
DispatchQueue.global().async {
    pipe.holdingLock { held.signal(); release.wait() }
}
held.wait()
DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) { release.signal() }
print(pipe.enabled ? "enabled" : "disabled")
`);
    const compile = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
      '-module-cache-path', join(root, 'modules'), source, '-o', binary],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 120000, maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr || String(compile.error));
    t.diagnostic(`pipeFixtureBinaryBytes=${(await stat(binary)).size}`);
    const contended = spawnSync(binary, [], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'], killSignal: 'SIGKILL', encoding: 'utf8', timeout: 5000 });
    assert.equal(contended.status, 0, contended.stderr);
    assert.equal(contended.stdout.trim(), 'enabled');
  });
