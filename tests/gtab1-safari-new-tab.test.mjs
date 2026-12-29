import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const recorded = JSON.parse(readFileSync(new URL('./fixtures/gtab1-safari.json', import.meta.url), 'utf8'));
const body = result => result.content.map(item => item.text ?? '').join('\n');
const fault = code => Object.assign(Error(code), { code, delivery: 'not-sent', retry: 'safe' });
const actions = f => f.calls.filter(row => ['pressKey', 'typeText'].includes(row.method));
const typed = f => actions(f).filter(row => row.method === 'typeText');

const { fixture } = await import('./fixtures/gls2-runtime.mjs');

async function replay(t, round, overrides = {}) {
  const { before, after, preTree, tabTree, code } = round;
  let state = { window: before, text: preTree }, readId = 0, posted = false, textPosts = 0, personPolls = 0;
  const reads = new Map();
  const publishedRead = () => {
    reads.set(++readId, state);
    return { ...state, readId, truncated: false };
  };
  const openTab = () => {
    state = { window: { ...after, ...overrides.afterWindow }, text: tabTree };
  };
  const traces = [];
  let submitted = false;
  const f = await fixture(t, { initial: preTree, windowPatch: before, realPolicy: true,
    privateTrace(kind, record) {
      if (['parent-person-proof', 'wait-person-poll'].includes(kind)) traces.push(record);
    },
    onRequest(method, params) {
      if (method === 'resolveApp') return { app: { id: before.bundleId, name: before.app, pid: before.pid,
        processStart: before.processStart }, windows: [state.window] };
      if (method === 'verifyWindowIdentity') return { window: state.window };
      if (method === 'getAXState') return publishedRead();
      if (method === 'appModals' && params.openEnvelope?.phase === 'publish') {
        assert.equal(params.readId, readId);
        assert.equal(params.openEnvelope.locationToken, actions(f)[0].params.openLocation);
        return { modal: null, windows: 1 };
      }
      if (method === 'personState') {
        if (submitted && (overrides.landing === 'persistent' || !params.navigationProbeMs))
          throw fault('IDENTITY_UNVERIFIED');
        let person = overrides.personOpened === true || posted && overrides.takeover || submitted && overrides.landing === 'person';
        // The person goes quiet after this many polls of their activity.
        if (person && overrides.quietAfter !== undefined && ++personPolls > overrides.quietAfter) person = false;
        return { token: posted ? 'after-key' : 'before-key', touchEpoch: person ? 8 : 7,
          personTookOver: Boolean(person), strictMode: false, targetActive: Boolean(person) };
      }
      if (method === 'pressKey' && params.args[0] === 'super+t') {
        posted = true;
        openTab();
        const opened = publishedRead();
        if (overrides.takeover) state = { ...state, text: tabTree.replaceAll('focused, settable', 'settable') };
        return { ...opened, delivery: 'sent-unverified', requiresRead: true, retry: 'read-first',
          reason: 'surface changed after key 1', keysDelivered: 1, personTookOver: false };
      }
      if (method === 'typeText' || method === 'pressKey') {
        if (overrides.personOpened) throw fault('PERSON_TOOK_OVER');
        // The native gate uses the action's map when there is no click-to-focus claim.
        if (reads.get(params.keyboardReadId ?? params.readId)?.window.title !== state.window.title) throw fault('KEY_FOCUS_UNAVAILABLE');
        if (method === 'pressKey' && overrides.landing) {
          submitted = true;
          state = { window: { ...after, title: 'Archive arrival' },
            text: 'Window: "Archive arrival", App: Safari.\n0 standard window Archive arrival, ID: ' +
              after.windowIdentifier + '\n\t1 web area Description: Archive arrival, URL: ' + overrides.address };
          return { window: after, readId, delivery: 'sent-unverified', keysDelivered: 1, requiresRead: true,
            surfaceChangedAfterKey: 1, retry: 'read-first', reason: 'surface changed after key 1', personTookOver: false };
        }
        if (method === 'pressKey') return { window: state.window, readId, delivery: 'sent-verified', keysDelivered: 1 };
        assert.equal(params.args[0], overrides.address ?? JSON.parse(code.match(/typeText\((.*)\)/)[1]));
        if (overrides.address) state = { ...state, text: state.text.replaceAll(
          ', Placeholder: Search or enter website name, ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD',
          `, Value: ${params.args[0]}, ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD`) };
        textPosts++;
        return { window: state.window, readId, delivery: 'sent-verified', charactersDelivered: params.args[0].length,
          personTookOver: false };
      }
    },
  });
  const acquired = await f.js(`let app = await cua.getApp(${JSON.stringify(before.bundleId)}); await app.getAXState();`);
  assert.equal(acquired.isError, false, body(acquired));
  if (overrides.personOpened) { openTab(); posted = true; }
  let cell = code.split('\n').slice(0, 3).join('\n');
  if (overrides.address) cell = cell.replace(/typeText\(.*\)/, `typeText(${JSON.stringify(overrides.address)})`);
  if (overrides.personOpened) cell = cell.split('\n').slice(1).join('\n');
  if (overrides.beforeReturn) cell = cell.replace('await app.pressKey("Return");', overrides.beforeReturn);
  if (overrides.landing) cell = cell.replace('"Return"', JSON.stringify(overrides.key)) +
    '\nawait app.waitFor({url: ' + JSON.stringify(overrides.address) + '}, 0);\nawait app.getAXState();';
  const result = await f.js(cell);
  return { f, result, textPosts, traces };
}

for (const [index, round] of recorded.entries()) {
  test(`The recorded Safari Cmd+T and first type go through ordinary admission in round ${index + 1}`, { skip: replWorkerSkip }, async t => {
    assert.match(round.recordedStop, /typeText\(\) refused TARGET_CHANGED/);
    const { f, result } = await replay(t, round, { beforeReturn: ' ' });
    assert.equal(result.isError, false, body(result).split('\n').slice(0, 9).join('\n'));
    assert.deepEqual(actions(f).map(row => row.method), ['pressKey', 'typeText']);
    assert.equal(f.calls.some(row => row.params.ownTab), false);
  });
}

const round = recorded[2];
// D157 protection 2: a person's touch pauses input, which continues on its own once they are quiet
// (mac-driver/person-input.mjs). After 20 s of activity the action reports it was not sent.
const stillPaused = /Still paused, the person is using the app\. This action was not sent\./;
test('a person active after our Safari Cmd+T pauses the type, which is not sent', { skip: replWorkerSkip, timeout: 60000 }, async t => {
  const { f, result, textPosts } = await replay(t, round, { takeover: true });
  assert.match(body(result), stillPaused);
  assert.equal(textPosts, 0);
  assert.deepEqual(actions(f).map(row => row.params.args[0]).filter(arg => arg !== 'super+t'), [], body(result));
});
test('a person who goes quiet after our Safari Cmd+T lets the type continue', { skip: replWorkerSkip }, async t => {
  const { result, textPosts } = await replay(t, round, { takeover: true, quietAfter: 3, beforeReturn: ' ' });
  assert.doesNotMatch(body(result), stillPaused);
  assert.equal(textPosts, 1, body(result));
});

// D157 deleted waitFor's person and identity poll after a navigation, so only the quiet landing is replayed.
for (const key of ['return', 'Return']) {
  test(`Safari address ${key} then waitFor lands`, { skip: replWorkerSkip }, async t => {
    const address = 'http://127.0.0.1:61699/held-out/new-tab/7d7bde14/arrival';
    const { f, result } = await replay(t, round, { address, landing: 'quiet', key });
    assert.deepEqual(actions(f).map(row => row.params.args[0]), ['super+t', address, key]);
    assert.equal(result.isError, false, body(result));
    assert.match(body(result), /Browser tab count 1 to 2/);
    assert.match(body(result), /Archive arrival/);
  });
}

// strip1b deleted D41's typed checkout address refusal: going to a checkout page is navigation, and the payment gate
// asks at the payment itself (payment-gate, payment-policy).

test('a different native window cannot inherit the recorded tab input', { skip: replWorkerSkip }, async t => {
  const { f, result } = await replay(t, round, { afterWindow: { windowId: '999' } });
  assert.equal(result.isError, true, body(result));
  assert.match(body(result), /IDENTITY_CHANGED|TARGET_CHANGED/);
  assert.equal(typed(f).length, 0);
});

test('A native person refusal pauses typing after the person opens a tab, and nothing is typed', { skip: replWorkerSkip, timeout: 60000 }, async t => {
  const { f, result, textPosts } = await replay(t, round, { personOpened: true });
  assert.match(body(result), stillPaused);
  assert.equal(textPosts, 0);
  assert.ok(actions(f).every(row => row.method === 'typeText'), body(result));
  assert.equal(f.calls.some(row => row.params.ownTab), false);
});
