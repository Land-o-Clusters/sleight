import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('keyboard transport stays private-source and PID-only', async () => {
  const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  const [keyboard, focus, gate] = await Promise.all(['DriverKeyboard.swift', 'DriverFocusBelief.swift', 'DriverGate.swift']
    .map(file => readFile(new URL(file, native), 'utf8')));
  assert.match(keyboard, /self\.makeEvent = \{ spec in[\s\S]{0,800}?return \{ _ in\s*guard !DriverKeyboardGateEdge\.isDown\(spec\)/);
  assert.deepEqual(keyboard.match(/\bDriverGate\.post\([^\n]+/g),
    ['DriverGate.post(intent, ticket, belief: belief, stroke: stroke)',
      // The two posts here that are no keys: a Finder rename selects the named row (30c63f4bf) and the whole name in the editor
      // (da168c028). Each takes the gate ticket right after its admission. They stand here because the plan of the row fill does.
      'DriverGate.post(.ax(row, .setSelected(on)), request.requireGateTicket())',
      'DriverGate.post(.ax(field, .setSelectedRange(range)), request.requireGateTicket())']);
  assert.match(keyboard, /try DriverGate\.unhold\(stroke\)/);
  assert.deepEqual(focus.match(/\bDriverGate\.post\([^\n]+/g), [
    'DriverGate.post(.restoreFront(record), gateTicket())',
    'DriverGate.post(.activation(witnessStarted: nil), gateTicket())',
  ]);
  assert.match(focus, /try DriverGate\.unhold\(cleanup\.hold\)/);
  for (const source of [keyboard, focus]) {
    const transport = source.replace(/\bDriverGate\.post\(/g, 'gatedPost(')
      .replace(/registry\.runLegacyDispatch\("(?:keyboard|named-focus|belief)",/g, 'fixtureDispatch(');
    assert.doesNotMatch(transport, /\bCGEventPost(?:ToPid)?\s*\(|\.(?:post(?:ToPid|HID)?|runLegacyDispatch|activate)\s*\(|\b(?:CGS\w*|SkyLight|DriverInputSink|AXUIElementSetAttributeValue|AXUIElementPostKeyboardEvent|AXUIElementPerformAction)\b/);
  }
  assert.match(gate, /CGEventSource\(stateID: \.privateState\) else \{ throw keyPlanChanged\(ticket\) \}\s*pair = try buildKeyboardPair\(spec, source: source\)/);
  assert.match(gate, /CGEventSource\(stateID: \.privateState\) else \{ throw DriverInputTicket\.missing\("keyboard-plan-source"\) \}[\s\S]*?let pair = try buildKeyboardPair\(spec, source: source\)/);
  assert.match(gate, /static func invokeEvent\(_ event: CGEvent, pid: pid_t\) \{[^}]+DriverOwnPosts\.shared\.stamp\(event, target: pid\)\s*event\.postToPid\(pid\)/);
  assert.match(gate, /func prepareFrontActivation\([\s\S]*?driverStart\(previous\.pid\) == previous\.start[^\n]*\n\s*return \{ app\.activate\(options: \[\]\) \}/);
});

// This is RT5B's prerequisite gate, not a delivery or focus-isolation test.
// A failure here blocks the posting implementation under the lane's brief.
test('public activation and deactivation survive the CGEvent round trip without posting', {
  skip: process.platform !== 'darwin', timeout: 300000,
}, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-focus-belief-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = join(root, 'readback');
  const source = fileURLToPath(new URL('./fixtures/mac-driver-focus-belief.swift', import.meta.url));
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-module-cache-path',
    join(root, 'modules'), source, '-o', binary], {
    killSignal: 'SIGKILL', encoding: 'utf8', timeout: 240000, maxBuffer: 65536,
  });
  assert.equal(compile.status, 0, compile.stderr);
  t.diagnostic(`binaryBytes=${(await stat(binary)).size}`);
  const run = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 10000, maxBuffer: 65536 });
  assert.equal(run.status, 0, run.stderr);
  if (run.stderr) t.diagnostic(run.stderr);
  const result = JSON.parse(run.stdout);
  t.diagnostic(JSON.stringify(result));
  assert.equal(result.events.length, 4);
  for (const [index, event] of result.events.entries()) {
    const [windowNumber, subtype] = [[0, 1], [0, 2], [7, 1], [7, 2]][index];
    assert.equal(event.constructed, true, JSON.stringify(event));
    assert.equal(event.windowNumber, windowNumber);
    assert.equal(event.type, 13);
    assert.equal(event.subtype, subtype);
    assert.equal(event.cgEvent, true, `RT5B blocked: no public CGEvent carrier: ${JSON.stringify(event)}`);
    assert.equal(event.roundTrip, true, JSON.stringify(event));
    assert.equal(event.roundTripType, 13, JSON.stringify(event));
    assert.equal(event.roundTripSubtype, subtype, JSON.stringify(event));
  }
});
