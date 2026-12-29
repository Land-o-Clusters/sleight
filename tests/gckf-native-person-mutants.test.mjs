// GCK-F P4 mutants; see gckf-native-person.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runNativePerson } from '../scripts/invariants/native.mjs';
import { candidateRoot } from './invariants/candidate.mjs';
import { darwin, table } from './fixtures/gckf-native-person.mjs';

// Deleting the "down in the target" memory lets a call resume while the key or button is still down. The HID
// watch records it on both held and onset evidence, so remove all assignments on either implementation.
for (const name of ['key', 'button']) {
  test(`GCK-F P4 fails when the held ${name} memory is deleted (mutant)`, darwin, async t => {
    const from = `{ ${name}DownInTarget = true }`;
    let sites = 0;
    const result = await runNativePerson({ candidateRoot, only: ['P4'], mutate: source => {
      sites = source.split(from).length - 1;
      return source.replaceAll(from, '{ }');
    } });
    assert.ok(result.api === 'hid-counters' ? sites > 1 : sites === 1, `${result.api}: ${sites} ${name} assignments`);
    assert.ok(result.failing.some(row => row.property === 'P4'), table(result.rows));
    t.diagnostic(JSON.stringify({ api: result.api, sites, failing: result.failing.map(row => row.name) }));
  });
}
