import assert from 'node:assert/strict';
import test from 'node:test';
import { macDriverSource, validateMacDriverCompilerSource, validateMacDriverInputSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

// strip1a deleted Safari's Cmd+T tab chord from the native gate: beginSafariAction, checksSafariAction,
// enterLaunchScope, recordSafariOwner, discardSafariContinuation and finishSafariTab, with the prior-tab reads, the
// tab clock, the release vetoes and the inert replay that drove them (tests/fixtures/safari-native-bg.swift is no
// longer compiled here). A Safari Cmd+T is now an ordinary key. The refusal tier keeps this file's three rows
// (tests/tiers/refusals.mjs); they now pin that no prior-tab read is left to reach a secure field's title or value,
// and that the read path's secure guard stays.
const SAFARI_GATE = ['beginSafariAction', 'checksSafariAction', 'enterLaunchScope', 'recordSafariOwner', 'discardSafariContinuation'];

test('assembled driver keeps no Safari gate methods, and gate references outside reviewed source still refuse', () => {
  const source = macDriverSource();
  validateMacDriverCompilerSource(source, { fixture: true });
  for (const method of SAFARI_GATE) {
    assert.equal(source.includes('DriverGate.' + method + '('), false, method);
    for (const invalid of ['let alias = DriverGate.' + method, 'other.DriverGate.' + method + '()', 'DriverGate.' + method + 'Extra()']) {
      assert.throws(() => validateMacDriverInputSource(invalid, 'DriverProtocol.swift'), /gate reference outside reviewed source/);
    }
  }
});

test('Safari Cmd+T has no prior-tab read left (strip1a)', async t => {
  const source = macDriverSource();
  await t.test('Safari refuses a newly secure prior tab without requesting its title or value', () => {
    // No route reads the prior tab's title or value any more, so nothing can request them from a secure field.
    assert.equal(source.includes('finishSafariTab'), false);
    assert.equal(source.includes('tab-secure-proxy'), false);
    // Protection 5: the read path still classifies secure roles before it asks for labels or values.
    assert.ok(source.includes('driverRoleIsSecure('));
  });
  await t.test('Safari refuses a prior tab that turns secure in the title and value batch', () => {
    assert.equal(source.includes('tab-secure-at-value'), false);
    assert.ok(source.includes('AXSecureTextField'));
  });
  await t.test('tab-quiet', () => {
    for (const method of SAFARI_GATE) assert.equal(source.includes(method + '('), false, method);
  });
});
