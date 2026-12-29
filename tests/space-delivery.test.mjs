import test from 'node:test';
import assert from 'node:assert/strict';
import { spaceDeliveryPlan, classifySpaceTrial, measureSpaceDelivery } from '../bench/space-delivery.mjs';

const snapshot = (timestamp, patch = {}) => ({ record: 'deliverySnapshot', timestamp, trialId: 'click-1',
  pid: 12, windowNumber: 10, onActiveSpace: false, visible: true, miniaturized: false,
  witnessSpaces: [2], activeSpaces: [1], activeSpaceMap: ['display1=1'], frontPID: 99, frontWindow: 20,
  focusedElement: 'focus-1', keyWindow: null, pointer: [10, 20], secureInput: false, ...patch });
const timeline = (patch = {}) => [0, 0.05, 0.1].map(t => snapshot(t, patch));
const trial = () => ({ ...spaceDeliveryPlan().trials[0], start: 0, end: 0.1, attempted: true,
  timeline: timeline(), receipt: { trialId: 'click-1', exact: true, callbackId: 'gcs3-click-1', callbacks: 1 } });
test('plan has three exact click and three unique Unicode typing trials for either runtime', () => {
  const plan = spaceDeliveryPlan();
  assert.equal(plan.trials.length, 6);
  assert.deepEqual(plan.trials.map(t => t.kind), ['click', 'type', 'click', 'type', 'click', 'type']);
  assert.equal(new Set(plan.trials.filter(t => t.kind === 'type').map(t => t.token)).size, 3);
  assert.deepEqual(spaceDeliveryPlan('glide').trials, plan.trials);
  assert.throws(() => spaceDeliveryPlan('other'), /RUNTIME_INVALID/);
});
test('delivery uses exact receiver receipt and a complete off-Space timeline', () => {
  assert.equal(classifySpaceTrial(trial()).outcome, 'delivered');
  assert.equal(classifySpaceTrial({ ...trial(), receipt: { ...trial().receipt, exact: false } }).outcome, 'not delivered');
});
for (const [name, patch] of [
  ['skip', { skipped: true }], ['no dispatch', { attempted: false }], ['missing receiver', { receipt: undefined }],
  ['wrong callback', { receipt: { trialId: 'click-1', exact: true, callbackId: 'other', callbacks: 1 } }],
  ['no timeline', { timeline: [] }], ['endpoints only', { timeline: [snapshot(0), snapshot(0.1)] }],
  ['missing membership', { timeline: timeline({ onActiveSpace: null }) }],
  ['wrong window', { timeline: [snapshot(0), snapshot(0.05, { windowNumber: 11 }), snapshot(0.1)] }],
  ['on Space', { timeline: timeline({ onActiveSpace: true }) }],
  ['missing front window', { timeline: timeline({ frontWindow: null }) }],
  ['sampling stall', { end: 1, timeline: [snapshot(0), snapshot(0.5), snapshot(1)] }],
]) test(`${name} is inconclusive`, () => assert.equal(classifySpaceTrial({ ...trial(), ...patch }).outcome, 'inconclusive'));
for (const [field, value] of [['frontPID', 100], ['frontWindow', 21], ['focusedElement', 'focus-2'],
  ['keyWindow', 10], ['pointer', [11, 20]], ['activeSpaces', [3]], ['witnessSpaces', [4]]]) {
  test(`transient ${field} change is recorded even if restored`, () => {
    const valueRow = { ...trial(), timeline: [snapshot(0), snapshot(0.05, { [field]: value }), snapshot(0.1)] };
    const result = classifySpaceTrial(valueRow);
    assert.ok(result.desktopChanges.includes(field));
    assert.equal(result.desktopStable, false);
  });
}
test('Glide refusal is recorded separately from failure and cannot pass delivery', () => {
  const result = classifySpaceTrial({ ...trial(), refused: 'OFF_SPACE' });
  assert.equal(result.outcome, 'inconclusive'); assert.equal(result.status, 'refused');
});
test('runner arms each receiver trial before exactly one dispatch and never retries', async () => {
  const actions = [], armed = [];
  const evidence = await measureSpaceDelivery({ runtime: 'engine', check: async () => {},
    state: async () => snapshot(0), arm: async t => { armed.push(t.id); return snapshot(0, { trialId: t.id }); },
    action: async (method, value) => { actions.push([method, value]); },
    finish: async t => ({ trialId: t.id, exact: true, callbackId: t.callbackId ?? null, callbacks: t.kind === 'click' ? 1 : 0 }),
    timeline: t => timeline({ trialId: t.id }), now: (() => { let n = 0; return () => n++ % 2 ? 0.1 : 0; })(),
  });
  assert.equal(actions.length, 6); assert.equal(armed.length, 6);
  assert.equal(evidence.trials.filter(t => t.outcome === 'delivered').length, 6);
  assert.equal(evidence.deliveryMeasured, true);
});
test('missing setup state produces six inconclusive trials and zero dispatches', async () => {
  let calls = 0;
  const value = await measureSpaceDelivery({ state: async () => ({}), check: async () => {},
    action: async () => { calls++; } });
  assert.equal(calls, 0); assert.equal(value.trials.length, 6);
  assert.ok(value.trials.every(t => t.outcome === 'inconclusive'));
  assert.equal(value.deliveryMeasured, false);
});

test('unavailable numeric Space IDs leave desktop stability unknown while boolean membership remains evidence', () => {
  const result = classifySpaceTrial({ ...trial(), timeline: timeline({ witnessSpaces: null, activeSpaces: null }) });
  assert.equal(result.outcome, 'delivered'); assert.equal(result.desktopStable, null);
  assert.equal(classifySpaceTrial({ ...trial(), timeline: timeline({ activeSpaces: [2] }) }).outcome, 'inconclusive');
});
test('a later transient desktop change stops the plan without replaying an input', async () => {
  let count = 0;
  const evidence = await measureSpaceDelivery({ state: async () => snapshot(0), check: async () => {},
    arm: async () => snapshot(0), action: async () => { count++; },
    finish: async t => ({ trialId: t.id, callbackId: t.callbackId, callbacks: 1, exact: true, timestamp: 0.1 }),
    timeline: () => [snapshot(0), snapshot(0.05, { pointer: [99, 20] }), snapshot(0.1)] });
  assert.equal(count, 1); assert.equal(evidence.trials[0].desktopStable, false);
  assert.ok(evidence.trials.slice(1).every(t => t.outcome === 'inconclusive'));
});
test('changing another display Space is observable even when the active Space ID set is unchanged', () => {
  const result = classifySpaceTrial({ ...trial(), timeline: [snapshot(0, { activeSpaces: [1, 3], activeSpaceMap: ['a=1', 'b=3'] }),
    snapshot(0.05, { activeSpaces: [1, 3], activeSpaceMap: ['a=3', 'b=1'] }),
    snapshot(0.1, { activeSpaces: [1, 3], activeSpaceMap: ['a=1', 'b=3'] })] });
  assert.equal(result.desktopStable, false); assert.ok(result.desktopChanges.includes('activeSpaceMap'));
});
test('a missing or stalled timeline never claims desktop stability', () => {
  assert.equal(classifySpaceTrial({ ...trial(), timeline: [] }).desktopStable, null);
  assert.equal(classifySpaceTrial({ ...trial(), end: 1, timeline: [snapshot(0), snapshot(0.5), snapshot(1)] }).desktopStable, null);
});
test('unknown receiver membership at arm refuses input and remains inconclusive', async () => {
  let calls = 0, ended = 0;
  const result = await measureSpaceDelivery({ state: async () => snapshot(0), check: async () => {},
    arm: async () => snapshot(0, { onActiveSpace: null }), action: async () => { calls++; },
    finish: async () => { ended++; }, timeline: () => [] });
  assert.equal(calls, 0); assert.equal(ended, 1);
  assert.equal(result.trials[0].reason, 'ARM_STATE_UNAVAILABLE');
  assert.ok(result.trials.every(t => t.outcome === 'inconclusive'));
});
