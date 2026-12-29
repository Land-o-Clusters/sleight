// gshown1 (review round 1, Astra 4): a verb's post-read shares the action's earlier observation only when the reused
// native reply also carries the same app window census and root subrole, which the click's toolbar exceptions (D31,
// D54) read. Otherwise the fresh reply is recorded. GSHOWN1_MUTANT=census|subrole drops one comparison.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const MUTANTS = {
  census: ['runtime-select.mjs', " &&\n    isDeepStrictEqual(verbObservation.receipt.appWindows, reply.appWindows) &&\n", ' &&\n'],
  subrole: ['runtime-select.mjs', "'title', 'bounds', 'windowSubrole']", "'title', 'bounds']"],
  generation: ['runtime-select.mjs', "    isDeepStrictEqual(verbObservation.receipt.rootGeneration, reply.rootGeneration) &&\n", ''],
  unknowngen: ['runtime-select.mjs', '    Number.isSafeInteger(reply.rootGeneration) && reply.rootGeneration >= 0 &&\n', ''],
  evidence: ['runtime-select.mjs', "    ['helperIncarnation', 'walkStrict', 'attributeFaults', 'combinedCapture']\n      .every(key => isDeepStrictEqual(verbObservation.receipt[key], reply[key]))", '    true'],
};
const mutant = process.env.GSHOWN1_MUTANT;
let hook, applied = false;
if (mutant) {
  assert.ok(Object.hasOwn(MUTANTS, mutant), 'known mutant');
  const [file, before, after] = MUTANTS[mutant];
  const target = new URL('../plugins/sleight/lib/' + file, import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== target) return loaded;
    const source = String(loaded.source);
    assert.equal(source.split(before).length, 2, 'mutation anchor matches exactly once'); applied = true;
    return { ...loaded, source: source.replace(before, after) };
  } });
}
const { sharedVerbObservation } = await import('../plugins/sleight/lib/runtime-select.mjs');
hook?.deregister();

const window = { windowId: '403052', pid: 50545, processStart: '1796631223.212756', bundleId: 'com.apple.Safari', app: 'Safari',
  title: 'sleight benchmark — Held-out new-tab a9cb6de0', bounds: { x: 0, y: 33, width: 1280, height: 900 }, windowSubrole: 'AXStandardWindow' };
const census = { count: 1, windows: ['AXWindow/AXStandardWindow'] };
const receipt = { window, readId: 7, text: 'Window: "x", App: Safari.\n0 standard window x', truncated: false, appWindows: census, rootGeneration: 0,
  helperIncarnation: 'h1', walkStrict: true, attributeFaults: 0, combinedCapture: false };
const observation = { receipt, snapshot: {} };
const reply = (fields = {}) => ({ ...receipt, reused: true, ...fields });

test('a reused reply with the same census and subrole shares the earlier observation', () => {
  assert.equal(sharedVerbObservation(observation, reply()), observation);
});
for (const [name, fields, shown] of [
  ['a popover window in the fresh census', { appWindows: { count: 2, windows: ['AXWindow/AXStandardWindow', 'AXWindow/AXUnknown'] } }],
  ['no census in the fresh reply', { appWindows: null }],
  ['a dialog root subrole in the fresh reply', { window: { ...window, windowSubrole: 'AXDialog' } }],
  ['no subrole in the fresh reply', { window: { ...window, windowSubrole: undefined } }],
  ['another root generation in the fresh reply (review round 2, Sonnet 2)', { rootGeneration: 2 }],
  // Review round 4 (Astra round 3 finding 5).
  ['an unknown root generation in both (-1)', { rootGeneration: -1 }, { rootGeneration: -1 }],
  ['another helper process with the same read ID', { helperIncarnation: 'h2' }],
  ['a non-strict walk in the fresh reply', { walkStrict: false }],
  ['an attribute fault in the fresh reply', { attributeFaults: 1 }],
  ['a combined capture in the fresh reply', { combinedCapture: true }],
  // Sonnet round 4 nit: the census's bound flag is part of the compared census.
  ['a census no longer bound to the root in the fresh reply', { appWindows: { ...census, bound: false } }, { appWindows: { ...census, bound: true } }],
]) test(`${name}: not shared, so the fresh reply is recorded`, () => {
  const earlier = shown ? { ...observation, receipt: { ...receipt, ...shown } } : observation;
  assert.equal(sharedVerbObservation(earlier, reply({ ...shown, ...fields })), undefined);
});

test('mutant applied', { skip: !mutant }, () => { assert.equal(applied, true); });
