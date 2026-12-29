import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { validateMacDriverCompilerArguments } from '../plugins/sleight/lib/mac-driver/build.mjs';

// ggconvC, A1 (sleight-arch): "Right before it records the attempt and calls AXPress, the worker rechecks Stop, the
// person history and the deadline. If any has changed or expired, nothing is sent and the delivery is not-sent. The
// caller polls Stop while it waits and never treats an expired call as in flight. Only an AXPress that has started
// when Stop arrives is maybe-sent." The fixture's `perform` stands for DriverGate.post on the worker (X8's command).
const mutants = {
  'decide-before-dispatch': ['        let work = DriverMenuPress()\n', '        try press(end - start)\n        let work = DriverMenuPress()\n'],
  'captured-timeout': ['let result = Result { try press(end - entry) }', 'let result = Result { try press(end - start) }'],
  'entry-deadline': ['guard work.state == .queued, entry < end else {', 'guard work.state == .queued else {'],
  'queued-cancel': ['            if work.state == .queued { work.state = .cancelled }\n', ''],
  'queued-not-sent': ['if !invoked, var fault = error as? DriverFault {', 'if false, var fault = error as? DriverFault {'],
  'in-flight-maybe': ['let pending = work.state == .invoking', 'let pending = false'],
};
const scenarios = ['positive', 'stop-before-decision', 'focus-before-decision', 'late-entry', 'expired-before-entry',
  'entry-after-deadline', 'in-flight-stop'];

const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);

async function sliceMenuPress() {
  const source = await readFile(new URL('DriverSemantic.swift', native), 'utf8');
  const start = source.indexOf('final class DriverMenuPress {');
  const end = source.indexOf('\nprivate enum DriverValueFocusFault');
  assert.ok(start > 0 && end > start, 'DriverMenuPress slice');
  return source.slice(start, end);
}

export function menuPressAnchors(slice) {
  return Object.fromEntries(Object.entries(mutants).map(([name, [anchor]]) => [name, slice.split(anchor).length - 1]));
}

async function build(directory, variant) {
  let press = await sliceMenuPress();
  if (variant) {
    const [anchor, replacement] = mutants[variant];
    assert.equal(press.split(anchor).length, 2, 'one mutation anchor: ' + variant);
    press = press.replace(anchor, replacement);
  }
  const [gate, values, sites, fixture] = await Promise.all([
    readFile(new URL('DriverGate.swift', native), 'utf8'),
    readFile(new URL('DriverValues.swift', native), 'utf8'),
    readFile(new URL('DriverRefusalSites.swift', native), 'utf8'),
    readFile(new URL('./fixtures/ggconvc-menu-press.swift', import.meta.url), 'utf8'),
  ]);
  const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',');
  const source = `#sourceLocation(file: "DriverGate.swift", line: 1)\n${gate}\n#sourceLocation()\n${fixture}\n${values}\n${sites}\n${press}\nlet driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]`;
  const name = variant || 'head', input = join(directory, name + '.swift'), binary = join(directory, name);
  await writeFile(input, source, { flag: 'wx', mode: 0o600 });
  const args = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-D', 'SLEIGHT_DRIVER_GATE_MINIMAL', '-parse-as-library', '-module-cache-path', join(directory, 'modules'), input, '-o', binary];
  validateMacDriverCompilerArguments(args, { fixture: true });
  const compiled = spawnSync('/usr/bin/xcrun', ['swiftc', ...args], { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.ifError(compiled.error);
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = spawnSync(binary, scenarios, { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 30000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return Object.fromEntries(JSON.parse(run.stdout).map(row => [row.scenario, row]));
}

// Each assertion names the rule it holds. A mutant must fail at least one of them.
function check(rows) {
  const failures = [];
  const expect = (ok, what) => { if (!ok) failures.push(what); };
  const r = rows;
  expect(r.positive.result === 'ok' && r.positive.sends === 1 && r.positive.decided === 1, 'positive: one decision, one press');
  expect(r['stop-before-decision'].sends === 0 && r['stop-before-decision'].decided === 0,
    'Stop before the decision: the queued worker never decides or presses');
  expect(r['stop-before-decision'].result === 'USER_STOPPED' && r['stop-before-decision'].unhealthy === false &&
    r['stop-before-decision'].commandPress === 'not-sent', 'Stop before the decision: not-sent, not in flight');
  expect(r['focus-before-decision'].sends === 0 && r['focus-before-decision'].decided === 1 &&
    r['focus-before-decision'].result === 'TARGET_CHANGED' && r['focus-before-decision'].delivery === 'not-sent',
    'focus change between enqueue and decision: refused on the worker, nothing sent');
  const late = r['late-entry'];
  expect(late.sends === 1 && late.remainingAtDecision > 0 && late.remainingAtDecision <= late.initialBudget - 0.045,
    'the worker reads the absolute deadline at entry');
  for (const name of ['expired-before-entry', 'entry-after-deadline']) {
    // DEADLINE_EXCEEDED restarts the helper by protocol (unhealthy in DRIVER_CODES); the press itself is not-sent.
    expect(r[name].sends === 0 && r[name].decided === 0 && r[name].result === 'DEADLINE_EXCEEDED' &&
      r[name].commandPress === 'not-sent', name + ': an expired worker never decides and its press is not-sent');
  }
  expect(r['in-flight-stop'].sends === 1 && r['in-flight-stop'].unhealthy === true && r['in-flight-stop'].commandPress === null,
    'Stop during a started AXPress is maybe-sent and retires the helper');
  return failures;
}

test('A1: the menu command decides on its worker under the absolute deadline', {
  skip: process.platform !== 'darwin', timeout: 900000,
}, async t => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggconvc-press-'));
  t.after(() => removeTemp(directory));
  const slice = await sliceMenuPress();
  assert.deepEqual(Object.values(menuPressAnchors(slice)), Object.keys(mutants).map(() => 1), 'each mutant anchor matches once');
  const head = await build(directory, '');
  assert.deepEqual(check(head), [], 'head: ' + JSON.stringify(head));
  for (const variant of Object.keys(mutants)) {
    const failures = check(await build(directory, variant));
    assert.ok(failures.length > 0, 'mutant ' + variant + ' must fail an A1 assertion');
    t.diagnostic(`${variant}: ${failures.join('; ')}`);
  }
});
