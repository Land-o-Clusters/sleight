import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopKeys, desktopEvidence, offspacePlan, gradeOffspaceRow, sittingDecisions, runOffspaceSitting } from '../bench/offspace-sitting.mjs';
const desktop = () => Array.from({ length: 4 }, (_, n) => ({ timestamp: n * .02, activeSpaces: ['display=1'], spaceNotifications: 0,
  frontPID: 50, menuPID: 50, frontWindow: 60, focusedElement: 'a', pointer: [0, 0], hidCounters: Array(14).fill(0), windowOrder: [60], clipboard: 1 }));
const exact = () => ({ exact: true, membershipKnown: true, retainedAlive: true, desktop: desktop() });
test('pres1: device input stops the sitting even with frozen counters and a stationary pointer', () => {
  const rows = desktop().map(r => ({ ...r, deviceIdle: 5 + r.timestamp }));
  assert.equal(desktopEvidence(rows).stop, null);
  for (const value of [0.001, null, undefined]) {
    rows[1].deviceIdle = value;
    assert.equal(desktopEvidence(rows).stop, 'PERSON_OR_HID_CHANGED');
  }
});
const backend = patch => ({ check: async () => {}, openSibling: async () => {}, trial: async (r, n) => patch?.(r, n) ?? exact() });
test('the complete matrix preserves M0 to M5 order and allowlist', () => {
  const p = offspacePlan(); assert.deepEqual([...new Set(p.rows.map(r => r.phase))], ['M0', 'M1', 'M2', 'M3', 'M-H', 'M4', 'M5']);
  assert.equal(p.rows.filter(r => r.phase === 'M1').length, 4);
  assert.equal(p.rows.filter(r => r.phase === 'M4').length, 6);
  assert.equal(p.rows.filter(r => r.phase === 'M5' && r.fullScreen).length, 3);
  assert.deepEqual(p.allowlist, ['com.apple.calculator', 'com.apple.TextEdit', 'com.microsoft.VSCode']);
});
test('only 3/3 exact with known membership and zero desktop changes passes', () => {
  const r = offspacePlan().rows[1];
  assert.equal(gradeOffspaceRow(r, [exact(), exact(), exact()]).status, 'pass');
  for (const patch of [{ exact: false }, { skipped: true }, { membershipKnown: false }, { error: 'lost reply' }]) {
    const trials = [exact(), exact(), { ...exact(), ...patch }];
    assert.notEqual(gradeOffspaceRow(r, trials).status, 'pass');
  }
  assert.equal(gradeOffspaceRow(r, [exact(), exact()]).status, 'inconclusive');
});
for (const key of desktopKeys) test(`transient ${key} change is never rescued by a stable final sample`, () => {
  const t = exact(); t.desktop[1][key] = key === 'pointer' ? [1, 0] : 'changed';
  const r = gradeOffspaceRow(offspacePlan().rows[1], [t]);
  assert.equal(r.status, r.stop ? 'inconclusive' : 'excluded'); assert.ok(r.changes.includes(key));
});
test('unknown, missing and gapped desktop records stay inconclusive', () => {
  for (const rows of [[], desktop().slice(0, 2), desktop().map(r => ({ ...r, activeSpaces: null })),
    desktop().map((r, n) => ({ ...r, timestamp: n }))]) assert.equal(desktopEvidence(rows).known, false);
});
test('M1 at 0/3 ends after M1 and reports no parity gap', async () => {
  const result = await runOffspaceSitting(backend(r => r.phase === 'M1' ? { ...exact(), exact: false } : exact()));
  assert.equal(result.stopped, 'NO_PARITY_GAP'); assert.equal(result.decisions.parity, 'no parity gap');
  assert.equal(result.rows.some(r => r.phase === 'M2'), false);
});
for (const variant of ['W2-zero', 'click-zero']) test(`${variant} does not close the W1 parity question`, async () => {
  const result = await runOffspaceSitting(backend(r => ({ ...exact(), exact:
    variant === 'W2-zero' ? !r.sibling : r.id !== 'M1-alone-click' })));
  assert.notEqual(result.decisions.parity, 'no parity gap');
  assert.equal(result.stopped, null);
  assert.ok(result.rows.some(r => r.phase === 'M2'));
  if (variant === 'W2-zero') {
    assert.equal(result.decisions.parity, 'engine delivered cleanly');
    assert.equal(result.decisions.siblingTargeting, 'W2 targeting failed');
  }
});
for (const fault of ['focus-timeout', 'sample-gap']) test(`${fault} makes only its row inconclusive`, async () => {
  const result = await runOffspaceSitting(backend(r => {
    const t = exact();
    if (r.id === 'M1-alone-click') {
      if (fault === 'focus-timeout') t.desktop[1].focusedElement = null;
      else t.desktop.forEach((s, i) => { s.timestamp = i * .15; });
    }
    return t;
  }));
  assert.equal(result.stopped, null);
  assert.equal(result.rows.find(r => r.id === 'M1-alone-click').status, 'inconclusive');
  assert.ok(result.rows.some(r => r.phase === 'M4'));
});
for (const key of ['activeSpaces', 'spaceNotifications', 'frontPID']) test(`${key} change ends the sitting at the effect`, async () => {
  let calls = 0;
  const result = await runOffspaceSitting(backend(r => { calls++; const t = exact(); if (r.phase === 'M1') t.desktop[1][key] = 'changed'; return t; }));
  assert.equal(calls, 2); assert.equal(result.stopped, 'SPACE_OR_FRONT_CHANGED'); assert.equal(result.decisions.parity, 'inconclusive');
});
test('a route excluded by a panel is never rerun or used in M5', async () => {
  const calls = [];
  const result = await runOffspaceSitting(backend(r => { calls.push(r.id); const t = exact(); if (r.id === 'M4-press-panel') t.desktop[1].windowOrder = [60, 61]; return t; }));
  assert.ok(result.decisions.excludedRoutes.includes('R1'));
  assert.equal(calls.includes('M4-press-popup'), false);
  assert.equal(calls.includes('M5-Calculator-R1'), false);
  assert.equal(calls.includes('M5-Calculator-R3'), true);
});
test('dead retained root refuses and names the R5 owner decision', async () => {
  const result = await runOffspaceSitting(backend(r => r.phase === 'M0' ? { ...exact(), retainedAlive: false } : exact()));
  assert.equal(result.stopped, 'RETAINED_ROOT_UNAVAILABLE'); assert.match(result.decisions.binding, /R5 requires owner/);
});
test('clean engine and semantic rows propose R1, clean posted rows add R2 and R3', async () => {
  const result = await runOffspaceSitting(backend());
  assert.equal(result.stopped, null);
  for (const route of ['R1', 'R2', 'R3']) assert.match(result.decisions[route], /^candidate:/);
  assert.equal(result.rows.length, offspacePlan().rows.length);
});
test('lost replies stop their row without a rescue dispatch', async () => {
  let count = 0;
  const result = await runOffspaceSitting(backend(r => { if (r.phase === 'M1') { count++; return { ...exact(), error: 'UNKNOWN_DELIVERY' }; } return exact(); }));
  assert.equal(count, 1); assert.equal(result.stopped, 'DISPATCH_UNCONFIRMED'); assert.equal(result.decisions.parity, 'inconclusive');
  assert.equal(sittingDecisions([]).parity, 'inconclusive');
});

test('W2 desktop changes never decide W1 parity, but still exclude and stop as required', async () => {
  for (const key of ['windowOrder', 'frontPID']) {
    const result = await runOffspaceSitting(backend(r => {
      const t = exact();
      if (r.sibling) t.desktop[1][key] = key === 'frontPID' ? 51 : [60, 61];
      return t;
    }));
    assert.equal(result.decisions.parity, key === 'frontPID' ? 'inconclusive' : 'engine delivered cleanly');
    assert.equal(result.decisions.siblingTargeting, 'inconclusive');
    assert.equal(result.stopped, key === 'frontPID' ? 'SPACE_OR_FRONT_CHANGED' : null);
  }
});

for (const key of ['pointer', 'hidCounters']) test(`person input in an alone row leaves parity inconclusive (${key})`, async () => {
  const result = await runOffspaceSitting(backend(r => {
    const t = exact();
    if (r.id === 'M1-alone-click') t.desktop[1][key] = key === 'pointer' ? [1, 0] : Array(14).fill(1);
    return t;
  }));
  assert.equal(result.stopped, 'PERSON_OR_HID_CHANGED');
  assert.equal(result.rows.at(-1).status, 'inconclusive');
  assert.equal(result.decisions.parity, 'inconclusive');
  assert.deepEqual(result.decisions.excludedRoutes, []);
  for (const route of ['R1', 'R2', 'R3']) assert.equal(result.decisions[route], 'not qualified');
});
for (const reason of ['OWNER_STOPPED', 'MONITOR_STALE', 'DISPATCH_UNCONFIRMED']) test(`${reason} at a final trial cannot qualify a row or route`, async () => {
  const result = await runOffspaceSitting(backend((r, n) => ({ ...exact(),
    ...(r.id === 'M3-text' && n === 3 ? { stopped: reason } : {}) })));
  assert.equal(result.stopped, reason);
  assert.equal(result.rows.at(-1).status, 'inconclusive');
  assert.equal(result.decisions.parity, 'inconclusive');
  for (const route of ['R1', 'R2', 'R3']) assert.equal(result.decisions[route], 'not qualified');
});
test('a stopped row cannot close parity even when all three exact outcomes are false', () => {
  const rows = offspacePlan().rows.filter(r => r.id.startsWith('M1-alone-')).map(r =>
    ({ ...gradeOffspaceRow(r, Array.from({ length: 3 }, () => ({ ...exact(), exact: false }))), stop: 'OWNER_STOPPED' }));
  assert.equal(sittingDecisions(rows).parity, 'inconclusive');
});
test('a guard stop after clean route rows suppresses route candidates', async () => {
  const b = backend(); let calls = 0;
  b.check = async () => { if (++calls === 30) throw Object.assign(Error('MONITOR_STALE'), { code: 'MONITOR_STALE' }); };
  const result = await runOffspaceSitting(b);
  assert.equal(result.stopped, 'MONITOR_STALE');
  for (const route of ['R1', 'R2', 'R3']) assert.equal(result.decisions[route], 'not qualified');
});
