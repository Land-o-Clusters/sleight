import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { hoverReceipt } from '../bench/offspace-hover.mjs';
import { offspacePlan, gradeOffspaceRow, runOffspaceSitting } from '../bench/offspace-sitting.mjs';
import { createTrialBackend } from '../bench/offspace-sitting-live.mjs';

const row = active => offspacePlan().rows.find(r => r.id === `M-H-${active ? 'on' : 'off'}`);
const callback = (name, patch = {}) => ({ record: 'callback', timestamp: 1.3, name, target: 'W1',
  details: { trialId: 'M-H-off-01', windowNumber: 9, x: 30, y: 40 }, ...patch });
const binding = { id: 'M-H-off-01', windowNumber: 9, siblingWindow: 10, postTime: 1.2, endTime: 3.5 };
test('M-H is six move-only trials after M3, with a 90-second combined budget', () => {
  const p = offspacePlan(), hover = p.rows.filter(r => r.phase === 'M-H');
  assert.equal(hover.length, 2); assert.equal(hover.reduce((sum, r) => sum + r.trials, 0), 6);
  assert.ok(p.rows.indexOf(hover[0]) > p.rows.findIndex(r => r.id === 'M3-negative'));
  assert.ok(p.rows.indexOf(hover[1]) < p.rows.findIndex(r => r.phase === 'M4'));
  for (const r of hover) { assert.deepEqual(r.events, ['mouseMoved']); assert.equal(r.dwellMs, 1500); }
  const active = offspacePlan({ hoverOnSpace: true });
  assert.equal(p.maximumSeconds + active.maximumSeconds, 1245); assert.equal(p.expectedSeconds, 690);
  assert.equal(p.hoverPlacementMaximumSeconds + active.hoverPlacementMaximumSeconds, 90);
  assert.notEqual(p.schema, active.schema); assert.deepEqual(active.rows, hover);
});
for (const phase of ['--setup', '--run']) test(`${phase} on-Space CLI dry run starts no host activity`, { skip: process.platform !== 'darwin' && 'dry run checks the macOS toolchain' }, () => {
  const result = spawnSync(process.execPath, ['--import', './tests/fixtures/runtime-probe-cli-guard.mjs',
    'bench/offspace-sitting-live.mjs', phase, '--hover-on-space', '--session', '/tmp/gcs3c-session',
    '--tools', '/tmp/gcs3c-tools', '--out', '/tmp/gcs3c.json', '--dry-run'],
  { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr); const plan = JSON.parse(result.stdout);
  assert.equal(plan.rows.length, 2); assert.equal(plan.maximumSeconds, 45);
  for (const key of ['apps', 'capture', 'locks', 'input']) assert.equal(plan[key], 0);
});
test('real arrival and tooltip request remain separate from unknown shown state', () => {
  const receipt = hoverReceipt([callback('mouseMoved'), callback('tooltip-request')], binding);
  assert.equal(receipt.arrival, true); assert.equal(receipt.tooltipRequested, true);
  assert.equal(receipt.tooltipShown, null); assert.equal(receipt.exact, null);
  const stale = hoverReceipt([callback('mouseMoved', { timestamp: 1 }), callback('mouseMoved', { timestamp: 4 }),
    callback('mouseMoved', { details: { trialId: 'old', windowNumber: 9 } })], binding);
  assert.equal(stale.arrival, false);
  const alternate = hoverReceipt([callback('tooltip-shown'), callback('fixturePainted')], binding);
  assert.equal(alternate.tooltipShown, null);
});
test('W2 callbacks and events reject delivery, including a transient wrong-window event', () => {
  for (const wrong of [callback('mouseMoved', { target: 'W2' }),
    { record: 'event', timestamp: 1.4, windowNumber: 10 }]) {
    const receipt = hoverReceipt([callback('mouseMoved'), wrong], binding);
    assert.equal(receipt.siblingArrivals, 1); assert.equal(receipt.exact, false);
  }
});
test('M-H requires all three arrivals, shown receipts and zero W2 arrivals to pass', () => {
  const desktop = Array.from({ length: 4 }, (_, i) => ({ timestamp: i * .02, activeSpaces: ['d=1'], spaceNotifications: 0,
    frontPID: 50, menuPID: 50, frontWindow: 60, focusedElement: 'owned', pointer: [0, 0],
    hidCounters: Array(14).fill(0), windowOrder: [60], clipboard: 1 }));
  const t = { exact: true, membershipKnown: true, desktop,
    hover: { arrival: true, tooltipShown: true, siblingArrivals: 0 } };
  assert.equal(gradeOffspaceRow(row(false), [t, t, t]).status, 'pass');
  for (const patch of [{ arrival: false }, { tooltipShown: false }, { siblingArrivals: 1 }])
    assert.equal(gradeOffspaceRow(row(false), [t, t, { ...t, hover: { ...t.hover, ...patch } }]).status, 'fail');
  assert.equal(gradeOffspaceRow(row(false), [t, t, { ...t, hover: { ...t.hover, tooltipShown: null } }]).status, 'inconclusive');
  assert.equal(gradeOffspaceRow(row(false), [t, t]).status, 'inconclusive');
});
function fixture({ active = false, unknown = false, reset = true, wrong = false, stop = false, owned = true } = {}) {
  const records = [], samples = [], calls = [], waits = [], stops = []; let id, tick = 1, elapsed = 0;
  const controller = new AbortController();
  const monitor = { records: samples, send() {
    for (let n = 0; n < 4; n++) samples.push({ record: 'desktopSnapshot', reason: 'sample', timestamp: tick += .02,
      activeSpaces: ['display=1'], spaceNotifications: 0, frontPID: 50, menuPID: 50, frontWindow: 60,
      focusedElement: 'owned', pointer: [0, 0], hidCounters: Array(14).fill(0), windowOrder: [60], clipboard: 1 });
  }, async wait(predicate, timeout, from) { return samples.slice(from).find(predicate); } };
  const witness = { records, send(r) {
    calls.push(r);
    if (r.op === 'hover-reset') id = r.id;
    records.push({ record: 'callback', name: r.op, target: 'W1', timestamp: tick,
      details: { trialId: id, windowNumber: 9, priorStateAbsent: reset, tooltipShown: null } });
  }, async wait(predicate, timeout, from) { return records.slice(from).find(predicate); } };
  const probe = { async call(r) {
    calls.push(r);
    if (r.op === 'membership') return { known: !unknown, offSpace: !active };
    assert.equal(r.op, 'hover');
    const postTime = tick;
    records.push({ record: 'callback', name: 'mouseMoved', target: wrong ? 'W2' : 'W1', timestamp: tick += .02,
      details: { trialId: id, windowNumber: wrong ? 10 : 9 } });
    if (stop) controller.abort(Error('OWNER_STOPPED'));
    return { effects: 1, postTime, constructorValidated: true,
      outgoing: { type: 5, flags: 0, targetPID: 7, field91: 9, field92: 9 } };
  } };
  const context = { witness, receiver: { state: async () => ({ pid: 7, windowNumber: 9, onActiveSpace: active, frontPID: 50 }) },
    extension: { probe, monitor, signal: controller.signal, stop: reason => stops.push(reason),
      hoverReadiness: async () => ({ idleMs: { quartzHID: 2001, quartzSession: 2001, ioHIDSystem: 2001 } }) },
    report: { siblingWindow: 10, fixtureSetup: { Calculator: { pid: owned ? 50 : 51 } } }, check: async () => controller.signal.throwIfAborted() };
  const backend = createTrialBackend(context, { now: () => elapsed, wait: async ms => { waits.push(ms); elapsed += ms; } });
  return { backend, calls, waits, stops, controller, advance: ms => { elapsed += ms; } };
}
for (const active of [false, true]) test(`M-H ${active ? 'on' : 'off'} posts once, records the full baseline/dwell/tail and stays inconclusive`, async () => {
  const f = fixture({ active });
  try {
    const t = await f.backend.trial(row(active), 1);
    assert.equal(t.id, `M-H-${active ? 'on' : 'off'}-01`); assert.equal(t.attempted, true);
    assert.deepEqual(f.calls.filter(r => r.op === 'hover'), [{ op: 'hover', target: 'gcs-hover', membership: active ? 'on' : 'off' }]);
    assert.deepEqual(f.waits, [200, 1500, 500]); assert.equal(t.hover.arrival, true); assert.equal(t.hover.tooltipShown, null);
    assert.ok(t.witnessRecords.length >= 3); assert.ok(t.desktop.length >= 3);
    assert.equal(gradeOffspaceRow(row(active), [t, t, t]).status, 'inconclusive');
  } finally { f.backend.endHover(); }
});
for (const options of [{ active: true }, { unknown: true }, { owned: false }, { reset: false }]) test(`unsafe or unplaced hover sends no input: ${JSON.stringify(options)}`, async () => {
  const f = fixture(options);
  try { const t = await f.backend.trial(row(false), 1);
    assert.equal(f.calls.some(r => r.op === 'hover'), false); assert.ok(t.skipped || t.error);
  } finally { f.backend.endHover(); }
});
test('Stop after posting preserves the timeline and never retries', async () => {
  const f = fixture({ stop: true });
  try { const t = await f.backend.trial(row(false), 1);
    assert.equal(t.error, 'OWNER_STOPPED'); assert.equal(f.calls.filter(r => r.op === 'hover').length, 1);
    assert.ok(t.witnessRecords.length); assert.ok(t.desktop.length); assert.deepEqual(f.stops, ['OWNER_STOPPED']);
  } finally { f.backend.endHover(); }
});
test('one placement cannot spend more than 45 seconds or post after its deadline', async () => {
  const f = fixture(); f.backend.beginHover(); f.advance(45000);
  try { const t = await f.backend.trial(row(false), 1);
    assert.equal(t.error, 'HOVER_GROUP_DEADLINE'); assert.equal(f.calls.length, 0);
  } finally { f.backend.endHover(); }
});
test('any desktop change excludes hover for the sitting; later rows cannot rescue it', async () => {
  const f = fixture(), original = f.backend.trial; let posts = 0;
  f.backend.trial = async (r, n) => { const t = await original(r, n); if (t.attempted) { posts++; t.desktop[1].clipboard++; } return t; };
  const result = await runOffspaceSitting(f.backend, {}, offspacePlan({ hoverOnSpace: true }));
  assert.equal(posts, 1); assert.equal(result.rows[1].status, 'excluded'); assert.ok(result.decisions.excludedRoutes.includes('hover'));
});
