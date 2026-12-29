// GCK-D (study GCK1 section 2.3): C3, the one stop state, the PersonPrompt proof, and the boundary counts X1 asks of it.
// Pure Node: no relay, helper, app or window. The message shapes are the mod's own frames (hooks/register.tsx:369 for
// sleight_stop, :680 for sleight_person_prompt) and the host stamp from tests/fixtures/claude-mod-attribution.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStopState, createGlideStopSession } from '../plugins/sleight/lib/mac-driver/stop.mjs';
import { verifyPersonPrompt, takePersonPrompt, modToolUseId } from '../plugins/sleight/lib/mod-attribution.mjs';
import { MOD_ID, MODEL_ID, MOD_META } from './fixtures/mod-attribution.mjs';
import { personPrompt } from './fixtures/person-prompt.mjs';

const frame = (args, meta = MOD_META, extra = {}) => ({ jsonrpc: '2.0', id: 7, method: 'tools/call',
  params: { name: 'turn_ended', arguments: args, ...meta ? { _meta: meta } : {} }, ...extra });
const envelope = { version: 1, session: 'fixture-session', nonce: 'a'.repeat(64) };
const begin = (fields = {}) => ({ sleight_turbo: { ...envelope, event: 'begin', turn: 'person-1', text: 'continue', origin: 'composer', turbo: false, ...fields } });

test('C3: stop latches, interrupt is transient, and only a PersonPrompt lifts a stop', () => {
  const state = createStopState(), seen = [];
  state.onChange((after, before) => seen.push(`${before.mode}>${after.mode}:${after.by ?? ''}`));
  assert.deepEqual(state.state(), { mode: 'running', by: undefined, generation: 0 });
  assert.equal(state.interrupt(), true);
  assert.equal(state.interrupt(), false, 'an interrupt is idempotent');
  assert.equal(state.settle(), true, 'an interrupt settles once input is released');
  assert.equal(state.stop({ by: 'mod-esc' }), true);
  assert.equal(state.stop(), false, 'a stop is idempotent');
  assert.equal(state.interrupt(), false, 'an interrupt never downgrades a stop');
  assert.equal(state.settle(), false, 'settling never lifts a stop');
  for (const forged of [undefined, null, {}, { kind: 'person-prompt', origin: 'composer' }, Object.freeze({ kind: 'person-prompt' }), true, 'composer'])
    assert.equal(state.lift(forged), false, `forged proof ${JSON.stringify(forged)}`);
  assert.equal(state.stopped(), true);
  const proof = personPrompt();
  assert.equal(state.lift(proof), true);
  assert.equal(state.stopped(), false);
  state.stop();
  assert.equal(state.lift(proof), false, 'a proof lifts at most once');
  assert.equal(takePersonPrompt(proof), false);
  assert.equal(state.stopped(), true);
  assert.equal(state.state().generation, 3, 'each stop or interrupt starts a new generation');
  assert.deepEqual(seen, ['running>interrupted:interrupt', 'interrupted>running:', 'running>stopped:mod-esc', 'stopped>running:', 'running>stopped:person-control']);
});

test('C3: lift refuses while the session is still releasing, and the proof is spent', () => {
  let quiet = false;
  const state = createStopState({ canLift: () => quiet });
  state.stop();
  const proof = personPrompt();
  assert.equal(state.lift(proof), false);
  quiet = true;
  assert.equal(state.lift(proof), false, 'the refused proof is spent; the next person message brings a new one');
  assert.equal(state.lift(personPrompt('bridge')), true);
});

test('C3: the Glide session reads the one state, so a stop from any caller cancels its operations', async () => {
  let cancels = 0, releases = 0, resets = 0;
  const session = createGlideStopSession({ control: { async beginGlideStop() { return () => {}; } },
    stopHelper: () => { releases++; }, resetHelper: () => { resets++; return true; } });
  const end = await session.begin({}, () => { cancels++; });
  assert.equal(session.stopState.stop({ by: 'peer-runtime' }), true);
  assert.equal(cancels, 1, 'the state change cancels the running operation');
  assert.throws(session.check, { code: 'USER_STOPPED', delivery: 'not-sent', retry: 'safe' });
  await end(); await session.settled();
  assert.equal(releases, 1, 'held input is released');
  assert.throws(session.check, { code: 'USER_STOPPED' }, 'release alone leaves the stop');
  assert.equal(session.stopState.lift(personPrompt()), true);
  assert.equal(resets, 1, 'the helper latch resets with the lift');
  assert.doesNotThrow(session.check);
  assert.equal('userPrompt' in session, false, 'no lift without a proof');
});

test('PersonPrompt: only the mod-attributed prompt frame or a current-envelope person begin makes one', () => {
  for (const origin of ['composer', 'bridge']) {
    assert.deepEqual(verifyPersonPrompt(frame({ sleight_person_prompt: origin }), { modHost: true }), { kind: 'person-prompt', origin });
    assert.deepEqual(verifyPersonPrompt(frame(begin({ origin })), { modHost: true, envelope }), { kind: 'person-prompt', origin });
  }
  const refused = {
    'host without the mod': [frame({ sleight_person_prompt: 'composer' }), { modHost: false }],
    'host decision not a boolean': [frame({ sleight_person_prompt: 'composer' }), { modHost: 'claude-code' }],
    'model tool-use id': [frame({ sleight_person_prompt: 'composer' }, { 'claudecode/toolUseId': MODEL_ID }), { modHost: true }],
    'upper-case mod id': [frame({ sleight_person_prompt: 'composer' }, { 'claudecode/toolUseId': MOD_ID.toUpperCase() }), { modHost: true }],
    'long mod id': [frame({ sleight_person_prompt: 'composer' }, { 'claudecode/toolUseId': MOD_ID + '0' }), { modHost: true }],
    'id in arguments': [frame({ sleight_person_prompt: 'composer', _meta: MOD_META }, null), { modHost: true }],
    'no id': [frame({ sleight_person_prompt: 'composer' }, MOD_META, { id: undefined }), { modHost: true }],
    'another tool': [{ ...frame({ sleight_person_prompt: 'composer' }), params: { name: 'js', arguments: { sleight_person_prompt: 'composer' }, _meta: MOD_META } }, { modHost: true }],
    'a notification': [{ jsonrpc: '2.0', method: 'notifications/message', params: { name: 'turn_ended', arguments: { sleight_person_prompt: 'composer' }, _meta: MOD_META } }, { modHost: true }],
    'extra argument': [frame({ sleight_person_prompt: 'composer', hook_event_name: 'Stop' }), { modHost: true }],
    'ordinary hook end': [frame({ hook_event_name: 'Stop' }), { modHost: true }],
    'Esc hook end': [frame({ hook_event_name: 'Interrupt', sleight_stop: true }), { modHost: true }],
    'resume frame': [frame({ sleight_resume: true }), { modHost: true }],
    'begin, stale nonce': [frame(begin({ nonce: 'f'.repeat(64) })), { modHost: true, envelope }],
    'begin, other session': [frame(begin({ session: 'other' })), { modHost: true, envelope }],
    'begin, no envelope held': [frame(begin()), { modHost: true }],
    'begin, legacy (no origin)': [frame({ sleight_turbo: { ...envelope, event: 'begin', turn: 't', text: 'x' } }), { modHost: true, envelope }],
    'end frame': [frame(begin({ event: 'end' })), { modHost: true, envelope }],
  };
  for (const origin of ['desktop', 'sdk', 'task-notification', 'scheduled-trigger', 'auto-continuation', 'plugin', 'Composer', '', undefined]) {
    refused[`prompt origin ${origin}`] = [frame({ sleight_person_prompt: origin }), { modHost: true }];
    refused[`begin origin ${origin}`] = [frame(begin({ origin })), { modHost: true, envelope }];
  }
  for (const [name, [message, context]] of Object.entries(refused))
    assert.equal(verifyPersonPrompt(message, context), undefined, name);
  assert.equal(modToolUseId(MOD_ID), true);
  assert.equal(modToolUseId(MODEL_ID), false);
});

// X1 for C3 (GCK1 2.4 item 2): counted over the product tree. A second lift caller, a second attribution test or a second
// stop state constructor fails here before review.
const LIB = fileURLToPath(new URL('../plugins/sleight/', import.meta.url));
function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === 'vendor' || name === 'node_modules') continue;
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(mjs|js|tsx|ts)$/.test(name)) out.push(path);
  }
  return out;
}
const sites = pattern => sources(LIB).flatMap(path => {
  const text = readFileSync(path, 'utf8'), rel = relative(LIB, path);
  return [...text.matchAll(pattern)].map(() => rel);
});

test('X1 (C3): one lift call site, one attribution test, one PersonPrompt maker, one stop state per runtime', () => {
  assert.deepEqual(sites(/\.lift\(/g), ['lib/relay.mjs'], 'lift( is called from the relay person-prompt path only');
  assert.deepEqual(sites(/toolu_plugin_\[0-9a-f\]\{32\}/g), ['lib/mod-attribution.mjs'], 'one copy of the attribution test');
  assert.deepEqual(sites(/\bverifyPersonPrompt\(/g).sort(), ['lib/mod-attribution.mjs', 'lib/relay.mjs', 'lib/relay.mjs'],
    'proofs are made from the person prompt frame and the person begin frame only');
  assert.deepEqual(sites(/\bcreateStopState\(/g).sort(), ['lib/mac-driver/stop.mjs', 'lib/mac-driver/stop.mjs', 'lib/relay.mjs']);
  assert.deepEqual(sites(/\btakePersonPrompt\b/g).sort(), ['lib/mac-driver/stop.mjs', 'lib/mac-driver/stop.mjs', 'lib/mod-attribution.mjs']);
  const relay = readFileSync(join(LIB, 'lib/relay.mjs'), 'utf8');
  const router = readFileSync(join(LIB, 'lib/runtime-router.mjs'), 'utf8');
  assert.equal([...relay.matchAll(/\bclosing\s*=\s*false\b/g)].length, 2, 'relay closing gate');
  assert.equal([...relay.matchAll(/\bresumeRequested\s*=\s*true\b/g)].length, 5, 'relay resume requests');
  assert.equal([...router.matchAll(/\bstopped\s*=\s*[^=]/g)].length, 2, 'router mirror latch and clear');
  assert.deepEqual(sites(/glideStopLatched|\buserPrompt: reset\b|hookEnd\(/g), [], 'the retired copies of the mode and lift rule');
});
