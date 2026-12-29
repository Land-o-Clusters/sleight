import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport, comparePhases, dryPlan, markerIdentity, parseArgs, parseRecords, runChild } from '../bench/input-witness-probe.mjs';

const bank = mkdtempSync(join(tmpdir(), 'input-witness-test-'));
after(() => rmSync(bank, { recursive: true, force: true }));
const source = fileURLToPath(new URL('../bench/input-witness-probe.swift', import.meta.url));
const entry = fileURLToPath(new URL('../bench/input-witness-probe.mjs', import.meta.url));
const run = { kind: 'run', phase: 'away', pid: 123, nonce: '456', seconds: 60 };
const permissions = { kind: 'permissions', ax: true, listen: true, post: true };
const end = { kind: 'end', reason: 'complete' };
const meta = { type: 1, timestampNS: '18446744073709551615', pid: 123, stateID: -1, userData: '456', hidReset: null };
const post = { ...meta, kind: 'post', route: 'pid', action: 'click', repetition: 1, cleanup: false };
const event = { ...meta, kind: 'event', tap: 'pointer' };
const lines = rows => rows.map(r => JSON.stringify(r)).join('\n') + '\n';

test('read-only HID listen grant is retained beside the Quartz preflight', () => {
  for (const hidListen of [0, 1, 2]) {
    const grant = { ...permissions, hidListen };
    assert.deepEqual(parseRecords(lines([grant])), [grant]);
    assert.equal(buildReport([run, grant, end]).permissions.hidListen, hidListen);
  }
  for (const hidListen of [-1, 3, true, '1', null])
    assert.throws(() => parseRecords(lines([{ ...permissions, hidListen }])));
  assert.match(readFileSync(source, 'utf8'), /IOHIDCheckAccess\(kIOHIDRequestTypeListenEvent\)/);
});

test('the passive companion plan creates no window and posts no input', () => {
  const plan = dryPlan(parseArgs(['--observe-only', '--owner-away-file', '/tmp/not-created', '--dry-run']));
  assert.equal(plan.fixture, 'none'); assert.deepEqual(plan.actions, []);
  assert.deepEqual(plan.routes, []); assert.equal(plan.repetitions, 0);
  assert.equal(plan.childrenStarted, 0); assert.equal(plan.windowsCreated, 0);
  assert.throws(() => parseArgs(['--observe-only', '--present']), /away phase/);
});

test('CLI requires the away marker and accepts only bounded, distinct options', () => {
  assert.throws(() => parseArgs([]), /owner-away/);
  for (const args of [['--present', '--seconds', '0'], ['--present', '--seconds', '61'],
    ['--present', '--seconds', '1.5'], ['--present', '--seconds', 'NaN'], ['--present', '--seconds', ''],
    ['--present', '--present'], ['--present', '--owner-away-file', '/tmp/x'],
    ['--owner-away-file', '/tmp/x', '--away-records', '/tmp/y'],
    ['--dry-run', '--owner-away-file'], ['--bogus']]) assert.throws(() => parseArgs(args));
  assert.equal(parseArgs(['--present', '--seconds', '1']).seconds, 1);
  const plan = dryPlan(parseArgs(['--owner-away-file', '/tmp/not-created', '--dry-run']));
  assert.equal(plan.repetitions, 5); assert.equal(plan.routes.length * plan.actions.length * 5, 40);
  assert.equal(plan.childrenStarted, 0); assert.equal(plan.screenCapture, false);
  assert.equal(dryPlan(parseArgs(['--present'])).repetitions, 0);
});

test('phase comparison measures every source-field combination without certifying provenance', () => {
  const away = [run, permissions, post, event, end];
  const present = [{ ...run, phase: 'present' }, permissions,
    { ...event, pid: 0, stateID: 1, userData: '0' }, end];
  const separate = comparePhases(away, present);
  assert.equal(separate.fieldCombinations.length, 7);
  assert.ok(separate.fieldCombinations.every(c => c.observedDisjoint === true));
  assert.equal(separate.universalSeparation, 'unproven');
  const spoof = comparePhases(away, [{ ...run, phase: 'present' }, permissions, event, end]);
  assert.ok(spoof.fieldCombinations.every(c => c.observedDisjoint === false));
  const empty = comparePhases([run, permissions, end], present);
  assert.ok(empty.fieldCombinations.every(c => c.observedDisjoint === null));
  assert.throws(() => comparePhases(present, away));
});

test('report retains all 5 repetitions of each action on both routes, including missing receipts', () => {
  const posts = [], events = [];
  let timestamp = 1;
  for (const route of ['pid', 'session']) for (const action of ['click', 'scroll', 'chord', 'drag']) {
    for (let repetition = 1; repetition <= 5; repetition++) {
      const p = { ...post, route, action, repetition, timestampNS: String(timestamp++) };
      posts.push(p);
      if (repetition <= 4) events.push({ ...event, timestampNS: p.timestampNS });
    }
  }
  const report = buildReport([run, permissions, ...posts, ...events, end]);
  assert.equal(report.counts.posts, 40);
  assert.ok(report.rows.every(row => row.repetitions === 5 && row.posts === 5 && row.tapSeen === 4));
  assert.equal(report.sourceFields.posted.length, 1);
  assert.equal(report.sourceFields.posted[0].events, 40);
});

test('real launcher dry run starts zero children and does not require an existing marker', () => {
  const result = spawnSync(process.execPath, [entry, '--dry-run', '--owner-away-file', join(bank, 'absent')],
    { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), dryPlan(parseArgs(['--owner-away-file', join(bank, 'absent')])));
});

test('metadata parser preserves full-width timestamps, signed fields and unknown resets', () => {
  assert.deepEqual(parseRecords(lines([run, permissions, post, event, end])), [run, permissions, post, event, end]);
  const signed = { ...event, pid: 0, stateID: -1, userData: '-9223372036854775808', hidReset: true };
  assert.deepEqual(parseRecords(lines([signed])), [signed]);
});

test('privacy boundary rejects extra fields, payloads, invalid classes and unsafe numeric conversion', () => {
  for (const r of [{ ...event, keyCode: 0 }, { ...event, characters: 'secret' }, { ...event, location: [1, 2] },
    { ...event, flags: 1 }, { ...event, timestampNS: Number(meta.timestampNS) },
    { ...event, timestampNS: '18446744073709551616' }, { ...event, userData: '9223372036854775808' },
    { ...event, tap: 'keyboard' }, { ...event, type: 99 }, { ...event, hidReset: 0 },
    { ...permissions, requestListen: true }, { ...end, reason: 'arbitrary text' },
    { ...post, repetition: 6 }, { ...run, nonce: '0' }, { kind: 'unknown' }, null]) {
    assert.throws(() => parseRecords(lines([r])), /invalid input-witness metadata/);
  }
  assert.throws(() => parseRecords('{'));
  assert.throws(() => parseRecords(' '.repeat(16 * 1024 * 1024 + 1)));
});

test('report correlates exact type/timestamp only, with independent source and fixture counts', () => {
  const fixture = { ...event, tap: 'fixture' };
  const report = buildReport([run, permissions, post, event, fixture, end]);
  assert.equal(report.rows.length, 8);
  assert.deepEqual(report.rows[0], { route: 'pid', action: 'click', repetitions: 1, posts: 1,
    tapSeen: 1, pidMatches: 1, stateMatches: 1, nonceMatches: 1, allSourceFieldsMatch: 1,
    fixtureSeen: 1, hidResets: 0, hidResetUnknown: 1, tapHidResets: 0 });
  assert.equal(report.separation.universal, 'unproven');
  assert.equal(report.separation.physicalOriginCertified, false);
  const near = { ...event, timestampNS: '18446744073709551614' };
  const changed = buildReport([run, permissions, post, near, end]);
  assert.equal(changed.rows[0].tapSeen, 0, 'a nearby event never gets a time-window match');
  assert.equal(changed.separation.observedSourceSignatureOverlap, 1, 'copied fields remain ambiguous');
});

test('source normalization, disabled taps and missing delivery remain visible', () => {
  const normalized = { ...event, pid: 0, stateID: 0, userData: '0', hidReset: true };
  const taps = [{ kind: 'tap', tap: 'pointer', status: 'installed' },
    { kind: 'tap', tap: 'keyboard', status: 'permission-missing' },
    { kind: 'tap', tap: 'pointer', status: 'disabled' }];
  const report = buildReport([run, permissions, ...taps, { ...post, hidReset: true }, normalized, end]);
  assert.equal(report.rows[0].tapSeen, 1); assert.equal(report.rows[0].allSourceFieldsMatch, 0);
  assert.equal(report.rows[0].pidMatches, 0); assert.equal(report.rows[0].stateMatches, 0);
  assert.equal(report.rows[0].nonceMatches, 0); assert.equal(report.rows[0].hidResets, 1);
  assert.equal(report.rows[0].tapHidResets, 1); assert.deepEqual(report.taps, taps);
  const missing = buildReport([run, { ...permissions, listen: false }, ...taps.slice(1, 2), post, end]);
  assert.equal(missing.rows[0].tapSeen, 0); assert.equal(missing.separation.universal, 'unproven');
});

test('present report records metadata only and forbids any own post', () => {
  const present = { ...run, phase: 'present' };
  const r = buildReport([present, permissions, { ...event, pid: 0, userData: '0' }, end]);
  assert.equal(r.counts.posts, 0); assert.equal(r.counts.unmatchedTapEvents, 1);
  assert.equal(r.separation.physicalOriginCertified, false);
  assert.throws(() => buildReport([present, permissions, post, end]));
  for (const rows of [[], [run, permissions], [run, permissions, run, end], [permissions, run, end],
    [run, permissions, post, { ...post }, end], [run, permissions, end, event]]) {
    assert.throws(() => buildReport(rows));
  }
});

test('marker must be a regular owned file and replacement revokes the original identity', () => {
  const path = join(bank, 'away'); writeFileSync(path, ''); chmodSync(path, 0o600);
  const id = markerIdentity(path);
  const link = join(bank, 'link'); symlinkSync(path, link);
  assert.throws(() => markerIdentity(link)); assert.throws(() => markerIdentity(bank));
  assert.throws(() => markerIdentity(join(bank, 'absent')));
  // Keep the original inode alive so this test cannot depend on inode reuse.
  const second = join(bank, 'replacement'); writeFileSync(second, '');
  assert.notEqual(markerIdentity(second), id);
});

test('real child runner collects success, marker loss and forced timeout through close', async () => {
  const good = await runChild(process.execPath, ['-e', 'process.stdout.write("ok\\n")'], { timeout: 3000 });
  assert.equal(good.code, 0); assert.equal(good.stdout, 'ok\n'); assert.equal(good.collected, true);
  const lost = await runChild(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.on("data", () => process.exit(0))'],
    { timeout: 3000, guard: () => false });
  assert.equal(lost.fault, 'owner-away-lost'); assert.equal(lost.collected, true);
  const stuck = await runChild(process.execPath, ['-e', 'process.stdin.resume(); setInterval(() => {}, 1000)'], { timeout: 100 });
  assert.equal(stuck.fault, 'child-deadline'); assert.equal(stuck.signal, 'SIGKILL'); assert.equal(stuck.collected, true);
  const stoppedRecords = [];
  const invalid = await runChild(process.execPath, ['-e',
    'process.stdout.write("invalid\\n"); process.stdin.on("data", () => { process.stdout.write(\'{"kind":"end","reason":"stop"}\\n\'); process.exit(0); })'],
    { timeout: 3000, onRecord: line => stoppedRecords.push(...parseRecords(line)) });
  assert.equal(invalid.fault, 'invalid-child-record'); assert.equal(invalid.collected, true);
  assert.deepEqual(stoppedRecords, [{ kind: 'end', reason: 'stop' }], 'collect final valid metadata after requesting stop');
  await assert.rejects(runChild('/nonexistent-input-witness-child', [], { timeout: 1000 }), /ENOENT/);
  await assert.rejects(runChild(process.execPath, [], {}), /bounded/);
});

test('native study has no prompt requests and the callback cannot record contents', () => {
  const swift = readFileSync(source, 'utf8');
  assert.doesNotMatch(swift, /CGRequest|AXIsProcessTrustedWithOptions|keyboardGetUnicodeString/);
  assert.match(swift, /options: \.listenOnly/);
  const extractor = swift.slice(swift.indexOf('func metadata('), swift.indexOf('let pointerTypes:'));
  assert.doesNotMatch(extractor, /\.location|\.flags|keyCode|characters|deltaX|deltaY/);
  assert.match(swift, /for route in \["pid", "session"\]/);
  assert.match(swift, /for repetition in 1\.\.\.5/);
});

const binary = join(bank, 'probe');
test('real Swift host compiles and headless modes never start AppKit or taps', { skip: process.platform !== 'darwin', timeout: 130000 }, t => {
  const selected = spawnSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.equal(selected.status, 0, selected.stderr);
  const compiler = spawnSync('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(bank, 'modules'),
    source, '-o', binary], { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' });
  assert.equal(compiler.status, 0, compiler.stderr);
  assert.ok(existsSync(binary)); t.diagnostic(`binary bytes: ${statSync(binary).size}`);
  const call = (args, input) => spawnSync(binary, args, { input, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  const dump = call(['--dump']); assert.equal(dump.status, 0, dump.stderr);
  assert.deepEqual(JSON.parse(dump.stdout), { schema: 'sleight.input-witness-native/1', windowsCreated: 0,
    tapsCreated: 0, postedEvents: 0, phaseCapSeconds: 60, repetitions: 5 });
  const idle = call(['--selftest-idle']); assert.equal(idle.status, 0, idle.stderr);
  assert.deepEqual(JSON.parse(idle.stdout), { reset: true, skewUnknown: true, overlapUnknown: true,
    windowsCreated: 0, tapsCreated: 0, postedEvents: 0 });
  for (const config of [{ phase: 'away', seconds: 60, nonce: '456', ownerAwayFile: '/tmp/absent' },
    { phase: 'away', seconds: 60, nonce: '456', ownerAwayFile: '/tmp/absent', observeOnly: true },
    { phase: 'present', seconds: 60, nonce: '456', ownerAwayFile: null }]) {
    const valid = call(['--validate'], JSON.stringify(config)); assert.equal(valid.status, 0, valid.stderr);
    assert.equal(JSON.parse(valid.stdout).valid, true);
    for (const bad of [{ ...config, seconds: 61 }, { ...config, seconds: true }, { ...config, seconds: 0.5 },
      { ...config, nonce: '0' }, { ...config, nonce: '0456' }, { ...config, phase: 'unknown' },
      { ...config, keyCode: 0 }, { ...config, ownerAwayFile: config.phase === 'away' ? null : '/tmp/x' }]) {
      const invalid = call(['--validate'], JSON.stringify(bad)); assert.equal(invalid.status, 65, invalid.stderr);
      assert.equal(JSON.parse(invalid.stdout).windowsCreated, 0);
    }
  }
  assert.equal(call([]).status, 64);
});
