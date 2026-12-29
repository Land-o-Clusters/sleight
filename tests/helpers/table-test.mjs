import test from 'node:test';
import assert from 'node:assert/strict';

// Collect at module load, just like individual test declarations. Keep short
// tables separate; larger tables retain each original name in failure output.
// When a shared fixture grows, bump expectedRows in every importing tableTest call.
export function tableTest(name, define, expectedRows, register = test) {
  assert.ok(Number.isSafeInteger(expectedRows) && expectedRows >= 0, `${name}: expectedRows must be a nonnegative integer`);
  const rows = [];
  define((name, run) => rows.push({ name, run }));
  assert.equal(rows.length, expectedRows, `${name}: expected ${expectedRows} rows, collected ${rows.length}`);
  if (rows.length < 20) {
    for (const row of rows) register(row.name, row.run);
    return;
  }
  register(name, async t => {
    await checkRows(rows);
    t.diagnostic(`${rows.length} table rows checked`);
  });
}

export async function checkRows(rows) {
  const failures = [];
  for (const [index, { name, run }] of rows.entries()) {
    try {
      await run();
    } catch (error) {
      failures.push(`row ${index + 1}: ${name}\n${error?.stack ?? String(error)}`);
    }
  }
  if (failures.length) assert.fail(`${failures.length}/${rows.length} table rows failed\n${failures.join('\n\n')}`);
}
