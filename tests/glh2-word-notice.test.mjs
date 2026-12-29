import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { warmSwiftHost } from './helpers/warm-swift-host.mjs';

before(warmSwiftHost);

const host = fileURLToPath(new URL('../bench/live-jobs/host.swift', import.meta.url));
// The E5 word-brief force quit and the operator's notice census are recorded in glh2.prompt.
const notice = {
  bundle: 'com.microsoft.errorreporting',
  forcedAtMs: Date.parse('2026-11-19T08:07:51Z'),
  launchedAtMs: Date.parse('2026-11-19T08:07:52Z'),
  title: 'Microsoft Error Reporting',
  width: 450,
  height: 247,
  text: ['A Force Quit was performed, indicating you were not able to quit Microsoft Word normally.\nIf so, we apologize for the inconvenience.'],
  buttons: ['OK', 'More Information', '', '', ''],
  hasCloseButton: true,
};
const cases = [notice, ...[
  { bundle: 'com.microsoft.Word' },
  { title: 'Send Error Report' },
  { width: 449 },
  { text: [notice.text[0].replace('Word', 'Excel')] },
  { text: [...notice.text, 'Please enter your password'] },
  { buttons: [...notice.buttons, 'Send'] },
  { hasCloseButton: false },
  { launchedAtMs: notice.forcedAtMs },
  { launchedAtMs: notice.forcedAtMs + 10001 },
].map(override => ({ ...notice, ...override }))];

function probe(source) {
  return JSON.parse(execFileSync('/usr/bin/swift', [source, '--word-notice-selftest'], {
    input: JSON.stringify(cases), encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
  }));
}

test('the Swift host admits only the recorded Word force-quit notice in its launch window', { skip: process.platform !== 'darwin' }, t => {
  const oracle = result => assert.deepEqual(result, [true, ...cases.slice(1).map(() => false)]);
  oracle(probe(host));
  const mutant = join(registerTemp(t, mkdtempSync(join(tmpdir(), 'glh2-word-'))), 'host.swift');
  const source = readFileSync(host, 'utf8');
  const guard = 'launchedAtMs - forcedAtMs <= 10_000';
  assert.equal(source.split(guard).length, 2);
  writeFileSync(mutant, source.replace(guard, 'true'));
  const result = probe(mutant);
  assert.equal(result.at(-1), true);
  assert.throws(() => oracle(result), assert.AssertionError);
  t.diagnostic('mutant=ignore-reporter-launch-deadline originalOracle=FAIL');
});

test('the Word census relies on recorded text and controls even with inert AX decoration', { skip: process.platform !== 'darwin' }, t => {
  // glh2.prompt recorded the text, five button labels and the close control.
  // AXImage and the container are test inputs, not a claimed recording of the AX tree.
  const controls = [
    { role: 'AXStaticText', label: notice.text[0] },
    ...notice.buttons.map(label => ({ role: 'AXButton', label })),
    { role: 'AXButton', close: true },
  ];
  const layout = children => [{ role: 'AXGroup', children }];
  const inputs = [
    { notice, nodes: layout([...controls, { role: 'AXImage' }]) },
    { notice, nodes: layout([...controls, { role: 'AXLink', actionable: true }]) },
    { notice, nodes: layout([...controls, { role: 'AXImage', children: [{ role: 'AXButton', label: 'Send' }] }]) },
    { notice, nodes: layout([...controls, { role: 'AXSheet' }]) },
  ];
  function probeContents(source) {
    return JSON.parse(execFileSync('/usr/bin/swift', [source, '--word-content-selftest'], {
      input: JSON.stringify(inputs), encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
    }));
  }
  const oracle = values => assert.deepEqual(values, [true, false, false, false]);
  oracle(probeContents(host));
  const mutant = join(registerTemp(t, mkdtempSync(join(tmpdir(), 'glh3-content-'))), 'host.swift');
  const source = readFileSync(host, 'utf8');
  const guard = 'guard !node.actionable,';
  assert.equal(source.split(guard).length, 2);
  writeFileSync(mutant, source.replace(guard, 'guard node.role == kAXGroupRole, !node.actionable,'));
  const values = probeContents(mutant);
  assert.equal(values[0], false);
  assert.throws(() => oracle(values), assert.AssertionError);
  t.diagnostic('mutant=closed-role-whitelist originalOracle=FAIL');
});

test('the Word notice host refuses and reports an absent owner-away file', { skip: process.platform !== 'darwin' }, t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'glh3-away-')));
  const marker = join(dir, 'owner-away');
  writeFileSync(marker, '');
  const cases = [
    { hold: false }, { away: '', hold: false }, { away: join(dir, 'absent'), hold: false },
    { away: dir, hold: false }, { away: marker, hold: true }, { away: marker, hold: false },
  ];
  const oracle = values => assert.deepEqual(values, [
    'owner-away file missing', 'owner-away file missing', 'owner-away file missing',
    'owner-away file missing', 'live hold present', null,
  ]);
  const probeBoundary = source => JSON.parse(execFileSync('/usr/bin/swift', [source, '--word-boundary-selftest'], {
    input: JSON.stringify(cases), encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
  }));
  oracle(probeBoundary(host));
  const mutant = join(dir, 'host.swift');
  const source = readFileSync(host, 'utf8');
  const guard = 'else { return "owner-away file missing" }';
  assert.equal(source.split(guard).length, 2);
  writeFileSync(mutant, source.replace(guard, 'else { return nil }'));
  const values = probeBoundary(mutant);
  assert.equal(values[0], null);
  assert.throws(() => oracle(values), assert.AssertionError);
  t.diagnostic('mutant=allow-missing-away-file originalOracle=FAIL');

  const receipt = JSON.parse(execFileSync('/usr/bin/swift', [host, '--request'], {
    input: JSON.stringify({ operation: 'word-notice', bundle: 'com.microsoft.Word', pid: 1,
      forcedAtMs: Date.now(), processStartedAtMs: 1 }),
    encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
  }));
  assert.deepEqual(receipt, { wordForceQuitNoticeClosed: false, wordForceQuitNoticeSkip: 'owner-away file missing' });
});

test('the Word notice press rechecks the single reporter window and both AX owners', { skip: process.platform !== 'darwin' }, t => {
  // AX refs and PIDs here are symbolic. The recorded notice shape is tested separately.
  const owner = 42;
  const candidate = { window: { id: 'window', pid: owner }, close: { id: 'close', pid: owner } };
  const extra = { window: { ...candidate.window, id: 'other' }, close: { ...candidate.close, id: 'other-close' } };
  const wrongWindow = { ...candidate, window: { ...candidate.window, pid: 43 } };
  const wrongClose = { ...candidate, close: { ...candidate.close, pid: 43 } };
  const newClose = { ...candidate, close: { ...candidate.close, id: 'replaced-close' } };
  const one = [candidate];
  const cases = [
    { before: one, after: one, pressAllowed: true },
    { before: [candidate, extra], after: one, pressAllowed: true },
    { before: one, after: [candidate, extra], pressAllowed: true },
    { before: [wrongWindow], after: one, pressAllowed: true },
    { before: [wrongClose], after: one, pressAllowed: true },
    { before: one, after: [wrongClose], pressAllowed: true },
    { before: one, after: [extra], pressAllowed: true },
    { before: one, after: [newClose], pressAllowed: true },
    { before: one, after: one, pressAllowed: false },
  ].map(value => ({ reporterPid: owner, ...value }));
  const oracle = presses => assert.deepEqual(presses, [true, ...cases.slice(1).map(() => false)]);
  const probeSafety = source => JSON.parse(execFileSync('/usr/bin/swift', [source, '--word-safety-selftest'], {
    input: JSON.stringify(cases), encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
  }));
  oracle(probeSafety(host));
  const mutant = join(registerTemp(t, mkdtempSync(join(tmpdir(), 'glh3-word-safety-'))), 'host.swift');
  const source = readFileSync(host, 'utf8');
  for (const [name, guard, replacement, row] of [
    ['allow-multiple-windows', 'guard windows.count == 1,', 'guard !windows.isEmpty,', 1],
    ['allow-foreign-window-pid', 'owner(window) == reporterPid,', 'true,', 3],
    ['allow-foreign-close-pid', 'owner(close) == reporterPid else', 'true else', 4],
    ['reuse-stale-ax-target', 'let current = readAgain(),', 'let current = Optional(target),', 7],
    ['ignore-boundary-at-press', 'equal(current.close, target.close), allowed() else', 'equal(current.close, target.close) else', 8],
  ]) {
    assert.equal(source.split(guard).length, 2);
    writeFileSync(mutant, source.replace(guard, replacement));
    const presses = probeSafety(mutant);
    assert.equal(presses[row], true, name);
    assert.throws(() => oracle(presses), assert.AssertionError);
    t.diagnostic(`mutant=${name} originalOracle=FAIL`);
  }
});

test('the host names which of the given apps run, and refuses an empty list', { skip: process.platform !== 'darwin' }, () => {
  const ask = bundles => execFileSync('/usr/bin/swift', [host, '--request'], { input: JSON.stringify({ operation: 'running', bundles }),
    encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'ignore'] });
  assert.deepEqual(JSON.parse(ask(['com.apple.finder', 'no.such.app'])), { running: ['com.apple.finder'] });
  assert.throws(() => ask([]), { status: 64 });
});
