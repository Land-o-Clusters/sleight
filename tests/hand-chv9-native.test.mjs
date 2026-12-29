import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { macCommandSkip } from './requirements.mjs';
import { run } from './fixtures/chv9-host.mjs';

test('CHV9 small cost sequence keeps the target window frame through crop and observations', {
  skip: macCommandSkip('xcrun'), timeout: 900000,
}, t => {
  const row = run(t, 'sequence');
  t.diagnostic(JSON.stringify(row));
  assert.equal(row.hides.length, 0);
  assert.equal(row.shown, true);
  assert.ok(row.installs > 100);
  assert.ok(row.seatFrame[2] > 665 && row.panel[2] < 666, 'target frame stays separate from the cropped panel');
});
test('CHV9 exact cost geometry is a positive control without roundoff', {
  skip: macCommandSkip('xcrun'), timeout: 900000,
}, t => {
  const row = run(t, 'sequence-exact');
  assert.equal(row.hides.length, 0); assert.equal(row.shown, true); assert.equal(row.installs, 128);
});
test('CHV9 three-point target movement hides and returns after half a second under CHV12', {
  skip: macCommandSkip('xcrun'), timeout: 900000,
}, t => {
  const row = run(t, 'move');
  assert.equal(row.hides.length, 1); assert.equal(row.hides[0].reason, 'moved');
  assert.equal(row.shown, true); assert.equal(row.installs, 2);
});
test('CHV9 return accepts equivalent target bounds after a real move', {
  skip: macCommandSkip('xcrun'), timeout: 900000,
}, t => {
  const row = run(t, 'move-roundoff');
  assert.equal(row.hides.length, 1); assert.equal(row.hides[0].reason, 'moved');
  assert.equal(row.shown, true); assert.equal(row.installs, 2);
});
