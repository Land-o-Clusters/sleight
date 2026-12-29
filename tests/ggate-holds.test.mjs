import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { validateMacDriverCompilerArguments } from '../plugins/sleight/lib/mac-driver/build.mjs';

const mutants = {
  'stop-order': ['guard !stopped else { return .stopped }', '_ = stopped'],
  'stale-hold': ['guard let item = held.removeValue(forKey: token) else { return .absent }',
    'guard let key = held.keys.first, let item = held.removeValue(forKey: key) else { return .absent }'],
  'stale-flags': ['return flags | mask', 'return flags'],
  'unconfirmed-release': ['return !releaseFailed && gateReleased', 'return !releaseFailed'],
  'refused-move': ['            guard claimEffect() else { return .person }',
    '            guard claimEffect() else {\n                if case let .move(hold, _, point) = step { gateHolds.didMove(hold, to: point) }\n                return .person\n            }'],
  'activate-release-all': ['let input = held.filter { $0.value.down.control != .activation }.keys.sorted', 'let input = held.keys.sorted'],
  'activate-publish-released': ['releaseFailed || held.values.contains(where: { $0.down.owner == owner && $0.down.control == .activation })',
    'releaseFailed'],
  'activate-forget-unowned': ['guard held[token]?.down.control == .activation else { return false }', 'guard held[token] != nil else { return false }'],
  'preflight-counts-as-post': ['            _ = try legacyDispatchAllowed(lane, finishing: false)\n',
    '            _ = try legacyDispatchAllowed(lane, finishing: false)\n            if unit { unitPosted = true }\n'],
  'preflight-records-ticket': ['        try check?.validate(Self.kind(lane))', '        try check?.send(Self.kind(lane))'],
  'legacy-skip-ticket': ['        try admissionCheck(lane, holdsNewInput: holdsNewInput, finishing: finishing)?.send(Self.kind(lane))\n', ''],
  'gated-pointer-legacy-ticket': ['            // Dispatch has already installed the CG Hold.',
    '            try checkAdmission("pointer", holdsNewInput: true, finishing: false, beforeSend: nil)\n            // Dispatch has already installed the CG Hold.'],
  'gated-pointer-foreign-hold': ['gateHolds.hasButton(owner: owner) else {', 'true else {'],
  'gated-keyboard-legacy-ticket': ['    func prepareGatedKeyboardDown(release: @escaping () throws -> Void) throws {\n        try preflightGatedEffect("keyboard")',
    '    func prepareGatedKeyboardDown(release: @escaping () throws -> Void) throws {\n        try lock.withLock { try checkAdmission("keyboard", holdsNewInput: true, finishing: false, beforeSend: nil) }'],
};

test('Stop orders gated CG attempts and resolves only their exact Holds', {
  skip: process.platform !== 'darwin', timeout: 180000,
}, async t => {
  const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggate-holds-'));
  t.after(() => removeTemp(directory));
  const [gate, stop, values, sites, inputTicket, fixture] = await Promise.all([
    ...['DriverGate.swift', 'DriverStop.swift', 'DriverValues.swift', 'DriverRefusalSites.swift', 'DriverInputTicket.swift']
      .map(name => readFile(new URL(name, native), 'utf8')),
    readFile(new URL('./fixtures/ggate-holds.swift', import.meta.url), 'utf8'),
  ]);
  const mutant = process.env.GGATE_HOLD_MUTANT;
  let registry = stop;
  if (mutant) {
    assert.ok(Object.hasOwn(mutants, mutant));
    const [anchor, replacement] = mutants[mutant];
    assert.equal(registry.split(anchor).length, 2, 'one Hold mutation anchor');
    registry = registry.replace(anchor, replacement);
  }
  const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',');
  let replay = fixture;
  if (process.env.GGATE_HOLD_PREFLIGHT_BASE === '1') {
    const anchor = 'try preflight.preflightGatedEffect("pointer", beforeSend: { trace.record("beforeSend") })';
    assert.equal(fixture.split(anchor).length, 2, 'one legacy registry comparison anchor');
    replay = replay.replace(anchor, 'try preflight.runLegacyDispatch("pointer", release: nil, finishing: true, beforeSend: { trace.record("beforeSend") }) {}');
  }
  if (process.env.GGATE_HOLD_TICKET_BASE === '1') {
    const anchor = 'try receiptRegistry.preflightGatedEffect("pointer")';
    assert.equal(replay.split(anchor).length, 2, 'one prior registry receipt comparison anchor');
    replay = replay.replace(anchor, 'try receiptRegistry.runLegacyDispatch("pointer", release: nil) {}');
  }
  const ticket = inputTicket.slice(0, inputTicket.indexOf('extension DriverSemanticAccess {'));
  assert.ok(ticket.includes('final class DriverInputTicket') && !ticket.includes('postToPid'));
  const source = `#sourceLocation(file: "DriverGate.swift", line: 1)\n${gate}\n#sourceLocation()\n` +
    `${replay}\n${values}\n${sites}\n${ticket}\n${registry}\nlet driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]`;
  const input = join(directory, 'holds.swift'), binary = join(directory, 'holds');
  await writeFile(input, source, { flag: 'wx', mode: 0o600 });
  const args = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-D', 'SLEIGHT_DRIVER_GATE_MINIMAL', '-parse-as-library', '-module-cache-path', join(directory, 'modules'), input, '-o', binary];
  validateMacDriverCompilerArguments(args, { fixture: true });
  const compiled = spawnSync('/usr/bin/xcrun', ['swiftc', ...args], { encoding: 'utf8', timeout: 150000, killSignal: 'SIGKILL' });
  assert.ifError(compiled.error);
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 8000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const outcomes = JSON.parse(run.stdout);
  assert.deepEqual(outcomes.slice(0, 6), [true, true, true, true, true, true], 'Stop or expiry before dispatch sends nothing; a racing Stop resolves the down');
  assert.deepEqual(outcomes.slice(6, 13), [true, true, true, true, true, true, true], 'a stale ID releases nothing and modifier flags use current Holds');
  assert.deepEqual(outcomes.slice(13, 18), [true, true, true, true, true], 'a refused move preserves the location and failed release stays uncertain');
  assert.deepEqual(outcomes.slice(18, 27), [true, true, true, true, true, true, true, true, true],
    'only the belief owner settles its activation, and a pending Hold cannot acknowledge cleanup');
  assert.deepEqual(outcomes.slice(27, 30), [true, true, true], 'preflight checks admission without spending the gate’s last witness sample');
  assert.deepEqual(outcomes.slice(30, 31), [true], 'a sheet after preflight does not block a process-scoped post');
  assert.deepEqual(outcomes.slice(31, 34), [true, true, true], 'legacy dispatch checks the ticket for a lock or secure input after its first effect');
  assert.deepEqual(outcomes.slice(34, 36), [true, true],
    'a scoped open balances its owned pointer Hold, and a Hold-less release registers through the ticket so Stop lifts it');
  assert.deepEqual(outcomes.slice(36), [true, true, true], 'a scoped keyboard Hold releases once, with process-scoped sends and secure downs refused');
});
