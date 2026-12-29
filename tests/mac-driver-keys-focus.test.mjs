import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { focusErrorStep } from '../plugins/sleight/lib/repl/focus-steps.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { nativeFocusGateTypes, nativeInputTicketSource, unusedFocusGate, unusedFocusLaunchObserver,
  unusedRowWindowObservation, unusedTicketRequest } from './helpers/native-input-ticket-source.mjs';

// GCELL1_FOCUS_MUTANT=<name> builds a broken variant of DriverFocusBelief, which must fail.
const focusMutations = {
  // gcell1 review round 1 (Astra 2): the unmanaged activation posts without the request's input ticket.
  'activation-ticket': ['                } else { try activationTicket(); try postActivation() }', '                } else { try postActivation() }'],
};
async function focusBelief() {
  let source = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverFocusBelief.swift', import.meta.url), 'utf8');
  const mutant = process.env.GCELL1_FOCUS_MUTANT;
  if (mutant) {
    assert.ok(Object.hasOwn(focusMutations, mutant), 'known broken variant');
    const [from, to] = focusMutations[mutant];
    assert.equal(source.split(from).length, 2, 'mutation anchor');
    source = source.replace(from, to);
  }
  return source;
}

test('belief lifecycle with fake AX, frontmost state, clock and event transport', {
  skip: process.platform !== 'darwin', timeout: 300000,
}, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-focus-machine-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'focus.swift'), binary = join(root, 'focus');
  const keyboard = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverKeyboard.swift', import.meta.url), 'utf8');
  const trace = /^final class DriverKeySendTrace \{[\s\S]*?^\}/m.exec(keyboard)?.[0];
  assert.ok(trace, 'production key-send trace used by the focus interval');
  const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',\n');
  await writeFile(source, `let driverProtocol = "sleight.driver/1"\nlet driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]\n` +
    await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverValues.swift', import.meta.url), 'utf8') + '\n' +
    await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverRefusalSites.swift', import.meta.url), 'utf8') + '\n' +
    await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverStop.swift', import.meta.url), 'utf8') + '\n' +
    await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverOwnPosts.swift', import.meta.url), 'utf8') + '\n' + trace + '\n' + await focusBelief() + '\n' +
    unusedRowWindowObservation + nativeInputTicketSource() + unusedTicketRequest + nativeFocusGateTypes() +
    unusedFocusLaunchObserver + unusedFocusGate + await readFile(new URL('./fixtures/mac-driver-focus-machine.swift', import.meta.url), 'utf8'));
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-module-cache-path', join(root, 'modules'), source, '-o', binary], {
    killSignal: 'SIGKILL', encoding: 'utf8', timeout: 240000, maxBuffer: 65536,
  });
  assert.equal(compile.status, 0, compile.stderr);
  const run = control => {
    const result = spawnSync(binary, [], { input: JSON.stringify(control) + '\n', killSignal: 'SIGKILL', encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    const reply = JSON.parse(result.stdout);
    for (const trace of reply.traces ?? []) {
      for (const key of ['elapsedMs', 'guardMs', 'snapshotMs', 'beliefMs', 'restoreMs']) {
        assert.equal(typeof trace[key], 'number', key); assert.ok(trace[key] >= 0, key);
      }
    }
    return reply;
  };
  await t.test('slow AX acknowledgments do not gate process-scoped input', () => {
    const r = run({ beliefAtMs: 200, bodyDelayMs: 500 });
    assert.equal(r.ok, true); assert.equal(r.keys, 3);
    assert.deepEqual(r.posts, ['activate', 'deactivate']);
  });
  await t.test('lost process identity prevents even cleanup posts to that pid', () => {
    const r = run({ identityLost: true });
    assert.equal(r.error.code, 'IDENTITY_CHANGED'); assert.equal(r.error.unhealthy, true);
    assert.deepEqual(r.posts, ['activate']); assert.equal(r.keys, 0);
    assert.equal(r.traces[0].beliefCleared, false); assert.equal(r.traces[0].fakeActiveMs, r.error.fakeActiveMs); assert.ok(r.error.fakeActiveMs >= 7);
  });
  await t.test('an already frontmost target never receives a fake deactivation', () => {
    const r = run({ alreadyFront: true, bodyDelayMs: 1000 });
    assert.equal(r.ok, true); assert.equal(r.keys, 3); assert.deepEqual(r.posts, []);
    assert.equal(r.result.fakeActiveMs, 0); assert.deepEqual(r.traces, []);
  });
  await t.test('Caps Lock alone does not claim a person holds a physical modifier', () => {
    const r = run({ held: 0x10000 }); assert.equal(r.ok, true); assert.equal(r.keys, 3);
  });
  for (const checkThrowsAt of [1, 2]) await t.test(`guard failure ${checkThrowsAt} restores any attempted activation`, () => {
    const r = run({ checkThrowsAt }); assert.equal(r.error.code, 'DEADLINE_EXCEEDED');
    assert.deepEqual(r.posts, checkThrowsAt === 1 ? [] : ['activate', 'deactivate']);
  });
  // strip2 F6: a modifier the person holds pauses the keys, which continue once they let go.
  await t.test('heldMid pauses before the next key and then continues', () => {
    const r = run({ heldMid: true, heldReleases: true }); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.keys, 3);
  });
  // gcell1 review round 1 (Astra 2): a refused input ticket stops the unmanaged activation before it is posted.
  await t.test('a refused input ticket sends no activation', () => {
    const r = run({ ticketRefuses: true });
    assert.equal(r.error?.code, 'TARGET_CHANGED', JSON.stringify(r)); assert.deepEqual(r.posts, []); assert.equal(r.keys, 0);
  });
  for (const held of [0x20000, 0x40000, 0x80000, 0x100000, 0x800000]) {
    await t.test(`precheck held ${held} waits for release, then types`, () => {
      const r = run({ held, heldReleases: true });
      assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.keys, 3);
    });
  }
});


test('every native focus refusal names a fixed step and never formats user data', async () => {
  for (const file of ['DriverFocusBelief', 'DriverKeyboard', 'DriverTree', 'DriverSemantic', 'DriverCompoundBackground', 'DriverAppLaunch', 'DriverBrowserKeys', 'DriverInputRegistrar']) {
    const source = await readFile(new URL(`../plugins/sleight/lib/mac-driver/native/${file}.swift`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /DriverFault\("KEY_FOCUS_UNAVAILABLE"(?:, unhealthy: true)?\)/, file);
    for (const match of source.matchAll(/"KEY_FOCUS_UNAVAILABLE step=([^"\n]+)"/g)) {
      assert.equal(focusErrorStep({ message: match[0] }), match[1], file);
      assert.match(match[1], /^[a-z]+(?:-[a-z]+)*$/, file);
    }
  }
});

test('the keyboard focus gate refusal retains its diagnostic step', () => {
  assert.equal(focusErrorStep({ focusStep: 'gate-ticket' }), 'gate-ticket');
  assert.equal(focusErrorStep({ message: 'KEY_FOCUS_UNAVAILABLE step=gate-ticket' }), 'gate-ticket');
});
