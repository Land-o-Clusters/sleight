import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('desktop confirmation retries only absent evidence before touching the window', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverTools.swift', import.meta.url), 'utf8');
  const lookup = source.slice(source.indexOf('targetNumber = number(target)'), source.indexOf('let across = cgTarget'));
  assert.match(lookup, /cgRows\.first \{ \$0\.id == targetNumber \}/);
  assert.match(lookup, /cgTarget == nil[\s\S]+try io.sleep[\s\S]+cgRows = io.cg\(driverInteger\(app\["pid"\]\)\)[\s\S]+cgTarget = cgRows\.first \{ \$0\.id == targetNumber \}/);
  assert.match(lookup, /selectionCritical: true/);
});
