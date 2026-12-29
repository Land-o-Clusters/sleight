// gopen3: the driver probe's Safari open-phases mode (bench/release-ab/v200/driver-probe.mjs). The wire below is the
// recorded Safari checkout open of 2026-12-09 20:10:00Z (night/gsaf3-dumps/run-20261209T200903Z.jsonl), reduced to
// method, start, duration, the params and answer fields the splitter reads.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { main, openPhases, phaseMedians, phaseScreen, refusalCounts, runPhaseOpens, safariPhasePlan } from '../bench/release-ab/v200/driver-probe.mjs';

const send = (sendMs, extra = {}) => ({ timing: { sendMs, settleMs: 0, postReadMs: 0, ...extra } });
const recorded = [
  ['appModals', 35154, 26], ['verifyWindowIdentity', 35181, 13], ['getAXState', 35194, 83],
  ['appModals', 35280, 22], ['verifyWindowIdentity', 35306, 13], ['getAXState', 35320, 76], ['personState', 35397, 26],
  ['click', 35431, 362, {}, send(326.7665)],
  ['verifyWindowIdentity', 35795, 32], ['getAXState', 35828, 158],
  ['appModals', 35989, 19], ['verifyWindowIdentity', 36010, 16], ['getAXState', 36028, 140], ['personState', 36169, 26],
  ['setValue', 36201, 335, {}, send(324.6502)],
  ['verifyWindowIdentity', 36537, 11], ['getAXState', 36549, 107],
  ['appModals', 36659, 13], ['verifyWindowIdentity', 36675, 12], ['getAXState', 36687, 87], ['personState', 36776, 18],
  ['pressKey', 36801, 187, { args: ['Return'] }, send(107.6362, { postReadMs: 65.6667, settleMs: 0.002 })],
  ['verifyWindowIdentity', 36991, 15], ['getAXState', 37007, 116],
  ['verifyWindowIdentity', 37276, 21], ['getAXState', 37299, 115],
  ['verifyWindowIdentity', 37416, 20], ['getAXState', 37437, 276, { read: 'full' }],
].map(([method, at, ms, params = {}, answer = {}]) => ({ method, at, ms, params, answer }));

test('openPhases splits the recorded Safari checkout open by phase', () => {
  const phases = openPhases(recorded);
  assert.equal(phases.wireSpanMs, 2559);
  assert.deepEqual(phases.reads, { start: 1, admission: 3, afterInput: 2, landing: 2, display: 1 });
  assert.deepEqual(phases.readMs, { start: 83, admission: 76 + 140 + 87, afterInput: 158 + 107, landing: 116 + 115, display: 276 });
  assert.deepEqual(phases.queryMs, { appModals: 26 + 22 + 19 + 13, verifyWindowIdentity: 13 + 13 + 32 + 16 + 11 + 12 + 15 + 21 + 20,
    personState: 26 + 26 + 18, total: 80 + 153 + 70 });
  assert.equal(phases.clickMs, 362);
  assert.equal(phases.clickSendMs, 326.7665);
  assert.ok(Math.abs(phases.clickAfterSendMs - (362 - 326.7665)) < 1e-9);
  assert.equal(phases.setValueSendMs, 324.6502);
  assert.equal(phases.returnMs, 187);
  // From Return's reply (36988) to the end of the second landing read (37414); the display read is not landing.
  assert.equal(phases.landingMs, 37414 - 36988);
  assert.equal(phases.landingReads, 2);
  assert.equal(phases.sleepMs, 37276 - (37007 + 116));
  assert.deepEqual(phases.rungs, ['click', 'setValue', 'return']);
});

test('an open without a click or Return reports those phases as missing, not zero', () => {
  const phases = openPhases(recorded.filter(row => row.method !== 'click' && row.method !== 'pressKey'));
  assert.equal(phases.clickMs, null);
  assert.equal(phases.returnMs, null);
  assert.equal(phases.landingMs, null);
  assert.equal(phases.reads.landing, 0);
  assert.equal(openPhases([]), null);
});

test('an action without native timing reports no send split', () => {
  const rows = recorded.map(row => row.method === 'setValue' ? { ...row, answer: {} } : row);
  const phases = openPhases(rows);
  assert.equal(phases.setValueMs, 335);
  assert.equal(phases.setValueSendMs, null);
  assert.equal(phases.setValueAfterSendMs, null);
});

test('phase medians count done opens only', () => {
  const phases = openPhases(recorded);
  const medians = phaseMedians([
    { done: true, ms: 2600, phases },
    { done: true, ms: 2400, phases: { ...phases, clickMs: null, clickSendMs: null, clickAfterSendMs: null } },
    { done: false, ms: 40, phases: { ...phases, wireSpanMs: 1 } },
  ]);
  assert.equal(medians.n, 2);
  assert.deepEqual(medians.ms, { median: 2500, count: 2 });
  assert.deepEqual(medians.wireSpanMs, { median: 2559, count: 2 });
  assert.deepEqual(medians.clickMs, { median: 362, count: 1 });
  assert.match(phaseScreen(medians), /safari-open-phases medians over 2 done opens/);
  assert.match(phaseScreen(medians), /clickSendMs +326\.8 +n=1/);
});

test('the dry run plans 20 alternating Safari opens and the live path receives the mode', async () => {
  assert.deepEqual(safariPhasePlan, [{ id: 'safari-open-phases', n: 20 }]);
  const output = [];
  await main(['--dry-run', '--safari-open-phases'], line => output.push(line), () => assert.fail('live import'));
  assert.match(output.join('\n'), /safari-open-phases × 20/);
  assert.match(output.join('\n'), /shipping-link\/shop\/ and http:\/\/127\.0\.0\.1:5420\/t\/smoke-red\/shop\/, alternating/);
  let options;
  await main(['--live', '--owner-away-file', '/x/owner-away', '--safari-open-phases'], () => {},
    async () => ({ runLive: async (marker, print, given) => { options = given; } }));
  assert.deepEqual(options, { handoffDiagnostics: false, safariPhases: true });
});

test('--setup-check reaches runLive with the mode and setupOnly, and only after --live', async () => {
  let options;
  await main(['--live', '--owner-away-file', '/x/owner-away', '--safari-open-phases', '--setup-check'], () => {},
    async () => ({ runLive: async (marker, print, given) => { options = given; } }));
  assert.deepEqual(options, { handoffDiagnostics: false, safariPhases: true, setupOnly: true });
  await assert.rejects(main(['--dry-run', '--setup-check'], () => {}, () => assert.fail('live import')), /--setup-check after --live/);
});

// The 2026-12-10 02:44Z run stopped at once with "home is not defined": gint43's merge dropped runLive's `home`.
test('the live entry imports and names its fixture root without a dropped binding', async () => {
  const { fixtureRoot, runLive } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const { userInfo } = await import('node:os');
  assert.equal(typeof runLive, 'function');
  assert.equal(fixtureRoot(), userInfo().homedir + '/Library/Caches/sleight-bench/fowlbrowser');
  const source = readFileSync(new URL('../bench/release-ab/v200/driver-probe-live.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /join\(home,/);
  assert.equal(source.match(/const mcpRoot = fixtureRoot\(\);/g)?.length, 1);
});

test('the live runner keeps the sampled opens out of the timed medians', () => {
  const source = readFileSync(new URL('../bench/release-ab/v200/driver-probe-live.mjs', import.meta.url), 'utf8');
  assert.equal(source.match(/phaseMedians\(samples\['safari-open-phases'\]/g)?.length, 1);
  assert.equal(source.match(/add\('safari-open-sampled'/g)?.length, 1);
  // The stack sampler starts only after the 20 timed opens, only when its path is given and the timed run didn't stop.
  const timed = source.indexOf('const timed = await runPhaseOpens(');
  const sampler = source.indexOf("spawn('/usr/bin/sample'");
  assert.ok(timed > 0 && sampler > timed);
  assert.ok(source.slice(timed, sampler).includes('if (stacks && !timed.stopped)'));
});

// 2026-12-10 04:16Z: an untimed Glide open from Safari's Start Page refused ACTION_UNCONFIRMED, the fallback didn't
// land, and the run stopped with 0 of 20. The phases mode now lands its first page by LaunchServices before any Glide
// input, and a refused open is a sample.
test('the phases mode lands the first page by LaunchServices, not by a Glide open', () => {
  const source = readFileSync(new URL('../bench/release-ab/v200/driver-probe-live.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('if (safariPhases) {');
  const timed = source.indexOf('const timed = await runPhaseOpens(');
  const block = source.slice(start, timed);
  assert.ok(start > 0 && timed > start);
  assert.match(block, /await landSafari\(safariTarget, phasePages\[1\]\);/);
  assert.doesNotMatch(block, /await land\(|await open\(/);
});

test('runPhaseOpens records refused opens, reads after each, and stops after three in a row', async () => {
  const events = [], samples = [];
  const outcomes = [true, false, true, false, false, true, true];
  let next = 0;
  const run = await runPhaseOpens({ n: 7, pages: ['a', 'b'], add: sample => samples.push(sample),
    open: async url => { events.push('open ' + url); const done = outcomes[next++]; return { done, ...!done && { refusal: 'ACTION_UNCONFIRMED' } }; },
    readAfterRefusal: async () => { events.push('read'); } });
  assert.deepEqual(run, { stopped: null, tried: 7 });
  assert.equal(samples.length, 7);
  assert.deepEqual(events, ['open a', 'open b', 'read', 'open a', 'open b', 'read', 'open a', 'read', 'open b', 'open a']);
  assert.deepEqual(refusalCounts(samples), { ACTION_UNCONFIRMED: 3 });

  const kept = [];
  const stopped = await runPhaseOpens({ n: 20, pages: ['a'], add: sample => kept.push(sample),
    open: async () => ({ done: false, refusal: 'VERB_NOT_DONE' }), readAfterRefusal: async () => {} });
  assert.deepEqual(stopped, { stopped: 'OPEN_REFUSED_IN_A_ROW', tried: 3 });
  assert.equal(kept.length, 3);
  assert.deepEqual(refusalCounts([...kept, { done: false }]), { VERB_NOT_DONE: 3, NOT_DONE: 1 });
});
