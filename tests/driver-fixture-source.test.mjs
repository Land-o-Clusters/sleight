import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { macDriverSource, validateMacDriverCompilerSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

// Exercise the fixture-only scan even on hosts without Swift. The production
// build checks the gate pin but omits the check on the code above the sink fence.
const check = source => validateMacDriverCompilerSource(source, { fixture: true });
const gate = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverGate.swift', import.meta.url), 'utf8');
const fragment = '#sourceLocation(file: "DriverGate.swift", line: 1)\n' + gate + '\n';

test('fixture input requires exactly one reviewed gate and still rejects implicit post', () => {
  const source = macDriverSource();
  check(source);
  assert.throws(() => check(source.replace(fragment, fragment.replace('whileQuiet', 'changedQuiet'))), /gate source missing or repeated/);
  assert.throws(() => check(source + fragment), /gate source missing or repeated/);
  assert.throws(() => check(source + '\npost()'), /DRIVER_INPUT_CAPABILITY.*implicit post/);
});

// Check the Swift harness text as unprivileged input alongside the real gate.
// Native tests also assemble supporting declarations and run the compiled fixtures.
for (const name of [
  'ggate-holds', 'ggate-person-history', 'ggate-placement', 'ggate-publish',
  'ggate-review4', 'ggate-scoped-ingress', 'ggconvc-menu-press', 'bg-firefox-protocol',
  'web-choice', 'gxw1', 'engine-conformance/driver',
]) test('fixture source check: ' + name, () => {
  const harness = readFileSync(new URL('./fixtures/' + name + '.swift', import.meta.url), 'utf8');
  check(fragment + '#sourceLocation()\n' + harness);
});
