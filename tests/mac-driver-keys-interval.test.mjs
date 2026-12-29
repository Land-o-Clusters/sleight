import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

test('typing rolls intervals with fake time and retains per-key safety checks', {
  skip: process.platform !== 'darwin', timeout: 300000,
}, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-keyboard-interval-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'interval.swift'), binary = join(root, 'interval');
  let composed = await macDriverSource();
  const backgroundAnchor = 'focus.run(pid: originalPid, background: !needsBelief,';
  assert.equal(composed.split(backgroundAnchor).length, 2, 'one fixture activation seam');
  composed = composed.replace(backgroundAnchor, 'focus.run(pid: originalPid, background: false,');
  // strip1a deleted the interval rollover, empty-interval retry, active-interval cap and the activation's own
  // person-input sample, so their mutations (no-rollover, no-retry, extra-retry, no-cap, no-person) are gone.
  // Compile the real code once. Each mutation changes one production decision
  // and is selected only by this fixture binary's command-line argument.
  for (const [from, to] of [
    ['Double(postCount) * (largestGuardMs + largestPostMs)', 'Double(postCount) * ((gl5Mutation == "double-guards" ? 2 : 1) * largestGuardMs + largestPostMs)'],
    ['largestCleanupMs = 20.0', 'largestCleanupMs = gl5Mutation == "deadline-reserve" ? 150.0 : 20.0'],
    ['if activeStarted != nil { guardCost', 'if gl5Mutation == "admission-cost" || activeStarted != nil { guardCost'],
    ['try control.check()\n        try stopCheck?()\n        try personWatch?.checkLatch()',
      'try control.check()\n        if gl5Mutation != "no-stop" { try stopCheck?() }\n        try personWatch?.checkLatch()'],
    ['let root = root, CFEqual(window, root) else', 'let root = root, (gl5Mutation == "no-root" || CFEqual(window, root)) else'],
    ['func check(quietSeconds: Double = 0.5, beginInput: Bool = false) throws -> String? {', 'func check(quietSeconds: Double = 0.5, beginInput: Bool = false) throws -> String? { if gl5Mutation == "no-watch" { return nil }'],
    ['func checkPostLatch() throws {', 'func checkPostLatch() throws { if gl5Mutation == "no-watch" { return }'],
  ]) {
    assert.equal(composed.split(from).length, 2, `one mutation seam: ${from}`);
    composed = composed.replace(from, to);
  }
  const at = composed.lastIndexOf('\ndriverMain()');
  assert.notEqual(at, -1);
  await writeFile(source, 'let gl5Mutation = CommandLine.arguments.dropFirst().first ?? "none"\n' + composed.slice(0, at) + '\n' + await readFile(new URL('./fixtures/mac-driver-keyboard-interval.swift', import.meta.url), 'utf8'));
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary], {
    killSignal: 'SIGKILL', encoding: 'utf8', timeout: 240000, maxBuffer: 65536,
  });
  assert.equal(compile.status, 0, compile.stderr);
  t.diagnostic(`intervalBinaryBytes=${(await stat(binary)).size}`);
  const run = (control, mutation = 'none') => {
    const child = spawnSync(binary, [mutation], { input: JSON.stringify(control) + '\n',
      killSignal: 'SIGKILL', encoding: 'utf8', timeout: 15000, maxBuffer: 65536 });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  // strip1a deleted the keyboard-side sample age (DriverKeyboard.checkSampleAge), so the partialURL probe is gone.
  const complete = r => {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.result.charactersDelivered, 24);
    assert.equal(r.downs, 24); assert.equal(r.ups, 24);
    for (const trace of r.traces) {
      assert.equal(trace.beliefCleared, true);
      assert.ok(trace.fakeActiveMs < 400, JSON.stringify(trace));
    }
  };
  await t.test('the live 65.7 ms admission admits the first capital stroke', () => {
    const r = run({ text: 'S', guardMs: 40, admissionGuardMs: 1.7, activationMs: 25.7, keyMs: 4 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.result.charactersDelivered, 1);
    assert.equal(r.downs, 1); assert.equal(r.ups, 1);
    assert.equal(r.traces.length, 1);
    assert.ok(r.traces[0].fakeActiveMs < 400);
    t.diagnostic(JSON.stringify({ live: r.traces[0] }));
  });
  // D157 strip (strip1a): the per-post estimate, admission cost and cleanup reserve traces are gone with the interval
  // guard's budget bookkeeping.
  await t.test('24 characters at 40 ms per guard complete below 400 ms', () => {
    const r = run({ text: 'sS'.repeat(12), guardMs: 40, keyMs: 4, clearMs: 25 });
    complete(r);
    assert.ok(r.traces.length > 1);
    t.diagnostic(JSON.stringify({ fortyMsIntervals: r.traces.length, maxFakeActiveMs: r.result.fakeActiveMs }));
  });
  // strip1a: the belief deadline, the slow-first-guard retry, the empty-interval refusals and the active-interval stall
  // are gone, so a slow guard or stall no longer refuses. With no empty interval left, personBetween and stopBetween are
  // raised only after the one key; Stop itself is still asserted below (stopAt, at most 100 ms).
  const paced = { guardMs: 50, keyMs: 50, clearMs: 100 };
  await t.test('24 characters at 150 ms per key finish with every interval below 400 ms', () => {
    const r = run(paced);
    complete(r);
    assert.ok(r.traces.length > 1);
    for (const trace of r.traces) {
      assert.equal(trace.beliefCleared, true);
      assert.ok(trace.fakeActiveMs < 400, JSON.stringify(trace));
    }
    t.diagnostic(JSON.stringify({ intervals: r.traces.length, maxFakeActiveMs: r.result.fakeActiveMs, guards: r.guards }));
  });
  await t.test('150 ms per key spent entirely in guards also completes', () => {
    const r = run({ guardMs: 75 });
    complete(r);
    assert.ok(r.traces.length > 1);
    t.diagnostic(JSON.stringify({ guardOnlyIntervals: r.traces.length, maxFakeActiveMs: r.result.fakeActiveMs }));
  });
  // clean1a: personAt drove the legacy non-scoped person signal, which production no longer reads. strip2 F6: a held
  // modifier waits for release instead of refusing (the pause-and-complete case below). strip2 F1: secure input is
  // checked by the input ticket the gate holds (DriverInputTicket, gcell1-ticket-delivery and strip2-secure-owner), not
  // by this gate-less harness, so its secureAt cases and the no-secure variant are gone.
  for (const [control, code] of [['stopAt', 'USER_STOPPED']]) {
    await t.test(`${control} at character 7 stops before character 8 and releases the key`, () => {
      const r = run({ ...paced, [control]: 7 });
      assert.equal(r.ok, false);
      assert.equal(r.error.code, code);
      if (code === 'IDENTITY_CHANGED') assert.match(r.error.message, /IDENTITY_CHANGED step=(?:pid|process-start|bounds|keyboard-pid)/);
      assert.equal(r.error.charactersDelivered, 7); assert.equal(r.downs, 7);
      assert.equal(r.ups, 7); assert.equal(r.posts.at(-1), 'deactivate');
      if (control === 'stopAt') {
        assert.ok(r.stopDelayMs <= 100, JSON.stringify(r));
        t.diagnostic(JSON.stringify({ stopDelayMs: r.stopDelayMs }));
      }
    });
  }
  // strip2 F6: a modifier the person holds pauses typing, which continues once they let go.
  await t.test('a held modifier at character 7 pauses and then typing completes', () =>
    complete(run({ ...paced, modifierAt: 7, modifierReleases: true })));
  await t.test('the interval guard retains binding while typing 24 keys', () => {
    // Every safety boundary may re-prove the retained process and root.
    const r = run({ fastGuard: true, censusTrap: true });
    complete(r);
    assert.equal(r.traces.length, 1);
  });
  // strip1a: repeated person checks of an established watch belong to the gate ("Repeated checks of an established watch
  // belong to the gate", DriverInputRegistrar keyboardIntervalGuards). This direct harness posts without the gate, so the
  // watchAt cases and the per-key window re-checks (root, pid, start, hidden, off-Space, move) are gone. Protection 2 for
  // typing runs through the gate: mac-driver-person-sequence, ggate-person-history and runtime-parity-rt19b row 32.
  // The budget mutants have no oracle left, Stop is also checked at another call site, the root and watch oracles above
  // are gone, and no-secure went with the secureAt cases.
});
