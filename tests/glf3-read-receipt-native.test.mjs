import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { nativeReadReceipt } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { recordedFixture, calculatorTree, excelTree } from './fixtures/mac-driver-recorded-tree.mjs';

// GLF3. AX call counts are deterministic on fake AX, so they are pinned here.
// Byte-equal output is pinned by the SHA-256 of each recorded tree's text as
// the 2.0 tip (e9c11b2b) printed it, before any GLF3 change. GLR1E repins
// glc1 for default menu titles only, measured through the same harness. GX1 repins
// glc1 for the two unprinted default secondary actions; its AX counts are unchanged.
const TEXT_SHA = {
  glc1: 'cc725d2f45152ed04128081e9828ea393d8c0fbc966c1de50d0b1711407b01f8',
  calculator: '079855f074cedd570f2db3f94f72e3cf238289e39e685213dc6db931e7be18c3',
  excel: 'a4e55d8b3cf6036394abaa1e898d62e72bc7a7870eed556c87dc761e3dc21e68',
};
// [axCalls, bindCalls, windowCalls, menuCalls, digestCalls, otherCalls] per fixture and mode.
// Before GLF3b (c218a568, receipts only), measured with the same harness:
// glc1 plain 464, seeded 1463; calculator plain 774, seeded 2017, reused 566;
// excel plain 727, seeded 1199; secure 38; structure 109.
const COUNTS = {
  'glc1 plain': [172, 1, 140, 29, 0, 2], 'glc1 seeded': [901, 1, 140, 29, 729, 2], 'glc1 reused': [895, 1, 140, 23, 729, 2],
  // gi1e: the closing root role and frame share a batch on each successful proof.
  'calculator plain': [443, 1, 427, 13, 0, 2], 'calculator seeded': [1325, 1, 427, 13, 882, 2], 'calculator reused': [443, 1, 0, 0, 442, 0],
  // gwalk1b: Excel's tree prints content the reuse digest stops at, so after the seeded read the next one takes no
  // reuse digest (357 calls fewer). It wasn't reused before either (REUSED below), and its bytes are unchanged.
  'excel plain': [397, 1, 350, 23, 0, 23], 'excel seeded': [754, 1, 350, 23, 357, 23], 'excel reused': [397, 1, 350, 23, 0, 23],
  // GFRD1 removes 4 and 9 window calls respectively for leaves whose
  // structure batch already established that AXChildren has no value.
  'secure plain': [17, 1, 14, 0, 0, 2], 'structure plain': [55, 1, 47, 0, 0, 7],
};
// The base helper reuses only the Calculator proof on these fakes; glc1 and
// Excel walk again (unchanged by GLF3).
const REUSED = { glc1: false, calculator: true, excel: false };
const countRow = receipt => ['axCalls', 'bindCalls', 'windowCalls', 'menuCalls', 'digestCalls', 'otherCalls'].map(key => receipt?.[key]);

// Each mutant is compiled into this private binary and enabled by GLF3_MUTANT.
const MUTANTS = {
  'wait-states': ['if driverBoolean(roleAttrs["AXHidden"]) == true { states.append("hidden") }',
    'if glf3Mutant != "wait-states" && driverBoolean(roleAttrs["AXHidden"]) == true { states.append("hidden") }'],
  'wait-busy': ['if webRoot && driverBoolean(attrs["AXElementBusy"]) == true { states.append("busy") }',
    'if glf3Mutant != "wait-states" && webRoot && driverBoolean(attrs["AXElementBusy"]) == true { states.append("busy") }'],
  'repeat-children': ['cached: childSample)\n                if root === bound.root {',
    'cached: glf3Mutant == "repeat-children" ? structure[kAXChildrenAttribute] : childSample)\n                if root === bound.root {'],
  'secure-value': ['attrs = secure ? [:] : try menuInput?.attrs', 'attrs = secure && glf3Mutant != "secure-value" ? [:] : try menuInput?.attrs'],
  'lock-per-call': ['if axReceipt.sampleDue() { try sampleSession() } else { try lock() }',
    'if axReceipt.sampleDue() { try sampleSession() } else if glf3Mutant != "lock-per-call" { try lock() }'],
  opaque: ['role == "AXScrollBar" { opaqueDepth = depth; return }', 'role == "AXScrollBar", glf3Mutant != "opaque" { opaqueDepth = depth; return }'],
  hidden: ['|| driverBoolean(structure["AXHidden"]) == true', '|| glf3Mutant != "hidden" && driverBoolean(structure["AXHidden"]) == true'],
  prune: ['if (hideApple || hideSubmenu) && root === bound.root { settleBuilder.invalidate() }',
    'if (hideApple || hideSubmenu) && root === bound.root && glf3Mutant != "prune" { settleBuilder.invalidate() }'],
  'final-cache': ['        request.axCache = nil\n        try request.enterPart("digest")', '        if glf3Mutant != "final-cache" { request.axCache = nil }\n        try request.enterPart("digest")'],
  // The cache as first built: before the initial digest, a render old by the end of the walk.
  'stale-cache': ['let initialDigest = observer == nil ? nil : try? DriverSettleTree.read(bound.root, request: request,',
    'if glf3Mutant == "stale-cache" { request.axCache = DriverAXCache() }\n        let initialDigest = observer == nil ? nil : try? DriverSettleTree.read(bound.root, request: request,'],
  'stale-cache-keep': ['if fingerprinting { request.axCache = DriverAXCache() }',
    'if fingerprinting && glf3Mutant != "stale-cache" { request.axCache = DriverAXCache() }'],
  resample: ['guard checksSinceSample >= Self.resampleChecks', 'guard glf3Mutant != "resample", checksSinceSample >= Self.resampleChecks'],
  'arrival-digest': ['(arrivalProbe || !rowNotes.isEmpty ? nil :',
    '((arrivalProbe && glf3Mutant != "arrival-digest") || !rowNotes.isEmpty ? nil :'],
  latch: ['do { try sessionCheck?() } catch { axReceipt.latch(error); throw error }', 'do { try sessionCheck?() } catch { if glf3Mutant != "latch" { axReceipt.latch(error) }; throw error }'],
};
// Test-only fault: rows marked glf3LateAction gain an action during the render walk.
const LATE_ACTION = ['names = fake["actions"] as? [String] ?? []',
  'names = (fake["actions"] as? [String] ?? []) + (fake["glf3LateAction"] != nil && request.axReceipt.part == "window" ? ["AXShowMenu"] : [])'];
const EXPECTED_FAILURES = {
  'wait-states': ['hidden ancestry reaches the wait', 'web busy reaches the wait'],
  'repeat-children': ['count secure plain', 'count structure plain'],
  'secure-value': ['secure rows are never asked for a label or value'],
  'lock-per-call': ['notified lock stops the next AX call'],
  opaque: ['settle digest equals the separate walk: structure'],
  hidden: ['settle digest equals the separate walk: structure'],
  prune: ['pruned window submenu keeps the separate digest'],
  'final-cache': ['count calculator seeded'],
  'stale-cache': ['printed actions are never older than the render walk'],
  resample: ['dictionary-only lock ends the read within 64 AX calls', 'off-console session ends the read within 64 AX calls'],
  'arrival-digest': ['an arrival probe walks once'],
  latch: ['off-console session ends the read within 64 AX calls'],
};

function pinFailures(rows) {
  const failed = rows.filter(row => !row.pass).map(row => row.name);
  for (const row of rows.filter(row => row.name === 'counts')) {
    const key = `${row.fixture} ${row.mode}`;
    if (COUNTS[key] && JSON.stringify(countRow(row.receipt)) !== JSON.stringify(COUNTS[key])) failed.push(`count ${key}`);
    if (row.mode === 'plain' && TEXT_SHA[row.fixture] && TEXT_SHA[row.fixture] !== 'PENDING' && row.textSha !== TEXT_SHA[row.fixture])
      failed.push(`bytes ${row.fixture}`);
  }
  return failed;
}

test('GLF3 native read receipts, one walk per read, and per-part session samples', { timeout: 600000 }, async t => {
  // The digests' 40 ms walk budget makes seeded reads load-dependent; widen it
  // here only (as the RT26 test does) so the counts are deterministic.
  const walkBudget = 'let slice = actionDeadline == nil ? 0.04 : 0.12';
  let source = macDriverSource().replace(/\ndriverMain\(\)\s*$/, '\n');
  assert.equal(source.split(walkBudget).length, 2, 'digest budget anchor');
  source = source.replace(walkBudget, 'let slice = actionDeadline == nil ? 5.0 : 0.12');
  assert.equal(source.split(LATE_ACTION[0]).length, 2, 'late action anchor');
  source = source.replace(LATE_ACTION[0], LATE_ACTION[1]);
  for (const [before, after] of Object.values(MUTANTS)) {
    assert.equal(source.split(before).length, 2, `mutation anchor: ${before}`);
    source = source.replace(before, after);
  }
  source += '\nlet glf3Mutant = ProcessInfo.processInfo.environment["GLF3_MUTANT"] ?? ""\n';
  // Check the mutation anchors everywhere before spending a Mac compile.
  if (process.platform !== 'darwin') return t.skip('Swift fixture requires macOS');
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-glf3-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'glf3.swift'), binary = join(root, 'glf3'), records = join(root, 'records.json');
  const glc1 = await readFile(new URL('./fixtures/glc1-calculator-closed.txt', import.meta.url), 'utf8');
  // The pinned GLF3 input predates trailing-comma preservation on these three
  // Excel labels. Keep those fixture titles aligned with the byte baseline.
  const receiptExcel = excelTree.replace(/, , (?=ID: (?:leftButton|rightButton|addBlankSheetButton)$)/gm, ', ');
  await writeFile(records, JSON.stringify([glc1, calculatorTree, receiptExcel].map(text => recordedFixture(text))));
  await writeFile(path, source + await readFile(new URL('./fixtures/glf3-read-receipt.swift', import.meta.url), 'utf8') +
    await readFile(new URL('./fixtures/glf3-session-phase.swift', import.meta.url), 'utf8'));
  const compiled = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { timeout: 420000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 20 });
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = env => spawnSync(binary, [records, 'glc1', 'calculator', 'excel'],
    { env: { ...process.env, ...env }, timeout: 60000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 24 });
  const result = run({});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const rows = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  for (const row of rows) t.diagnostic(JSON.stringify(row.name === 'counts' ? { ...row, receipt: countRow(row.receipt), settle: row.receipt?.settleFromRead } : row));
  for (const row of rows.filter(row => row.name !== 'counts')) assert.equal(row.pass, true, JSON.stringify(row));
  assert.deepEqual(pinFailures(rows), []);
  for (const row of rows.filter(row => row.name === 'counts')) {
    assert.deepEqual(nativeReadReceipt(row.receipt) !== undefined, true, `receipt shape ${row.fixture} ${row.mode}`);
    if (row.mode === 'reused') assert.equal(row.reused, REUSED[row.fixture], row.fixture);
    if (row.mode !== 'reused' || !row.reused) assert.equal(row.receipt.settleFromRead, true, `${row.fixture} ${row.mode} digest from the walk`);
  }
  for (const [variant, expected] of Object.entries(EXPECTED_FAILURES)) {
    const broken = run({ GLF3_MUTANT: variant });
    const brokenRows = broken.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const failed = pinFailures(brokenRows);
    t.diagnostic(`broken variant=${variant} exit=${broken.status} failed=${JSON.stringify(failed)}`);
    for (const name of expected) assert.ok(failed.includes(name), `${variant} must fail ${name}: ${JSON.stringify(failed)}`);
  }
});

test('GLF3 parent receipt sanitizer keeps only known numeric fields', () => {
  const parts = ['bind', 'window', 'menu', 'digest', 'keyboard'];
  const value = { axCalls: 12, axMs: 1.5, otherCalls: 2, settleFromRead: true, text: 'not copied',
    ...Object.fromEntries(parts.flatMap(part => [[part + 'Calls', 2], [part + 'Ms', 0.25]])) };
  const receipt = nativeReadReceipt(value);
  assert.equal(receipt.text, undefined);
  assert.equal(receipt.axCalls, 12); assert.equal(receipt.settleFromRead, true);
  assert.equal(nativeReadReceipt({ ...value, windowCalls: 1.5 }), undefined);
  assert.equal(nativeReadReceipt({ ...value, axMs: -1 }), undefined);
  assert.equal(nativeReadReceipt({ ...value, menuMs: 'x' }), undefined);
  assert.equal(nativeReadReceipt([]), undefined);
  assert.equal(nativeReadReceipt(undefined), undefined);
});


test('truncation receipt carries fixed reasons and positive counts without provider text', () => {
  const base = { axCalls: 0, axMs: 0, otherCalls: 0,
    ...Object.fromEntries(['bind', 'window', 'menu', 'digest', 'keyboard'].flatMap(p => [[p + 'Calls', 0], [p + 'Ms', 0]])) };
  const value = { ...base, truncationReason: 'foreign-pid', truncationCounts: { 'foreign-pid': 2, budget: 1 } };
  assert.deepEqual(nativeReadReceipt(value), value);
  for (const bad of ['PRIVATE', -1, [], {}])
    assert.equal(nativeReadReceipt({ ...base, truncationReason: bad }).truncationReason, undefined);
  for (const bad of [{ PRIVATE: 1 }, { budget: 0 }, { budget: -1 }, { budget: 1.5 }, []])
    assert.equal(nativeReadReceipt({ ...base, truncationCounts: bad }).truncationCounts, undefined);
});
