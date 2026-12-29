import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keyedFixture as fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { MAC_BELIEF_RECOVERY_RELEASED_NOTICE, MAC_MENU_BELIEF_SUPERSEDED_NOTICE } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { SELECT_WINDOW_TOOL } from '../plugins/sleight/lib/select-window.mjs';

// gint29s-glide-default-b, cc-haiku-cc-new-tab-safari-G-r1. Tree rows in the fixture
// come from transcript lines 8, 32, 40, 58 and 63. Fill the omitted Start Page
// suggestions with inert rows to retain the original accessibility indices.
const source = name => new URL(`./fixtures/gspd3a/${name}`, import.meta.url);
const trees = JSON.parse(readFileSync(source('trees.json'), 'utf8'));
trees.start = trees.start.replace(/^\t96 /m, Array.from({ length: 91 }, (_, i) =>
  '\t'.repeat(4) + (i + 5) + ' container').join('\n') + '\n\t96 ');
const trace = readFileSync(source('trace.jsonl'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
const focusFailure = trace.find(row => row.msg.event === 'keyboard-belief').msg.fault;
const transcript = readFileSync(source('transcript.jsonl'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
const recordedKeyCell = transcript.find(row => row.type === 'assistant' && row.message.content.some(item =>
  item.type === 'tool_use' && item.input.code?.startsWith('await app.pressKey("super+t")')))
  .message.content.find(item => item.type === 'tool_use').input.code;
const recoveryId = '375518';
const windowIdentifier = 'SafariWindow?IsSecure=false&UUID=6C97E9FC-0035-4561-8650-FBBC01B7DD3E';
const url = 'http://127.0.0.1:59059/held-out/new-tab/9b8ae8ec/arrival';
const text = result => result.content.map(item => item.text).filter(Boolean).join('\n');
const checked = { skip: replWorkerSkip };
const read = 'await app.getAXState({ disableDiffing: true });';

async function replay(t, { keyError = focusFailure, keySucceeded = false,
  afterKey = trees.start, nextArrival = trees.arrival, start = 'departure',
  failRecovery, tabTruncated = false, recoveryNotice, attachedArrival = false } = {}) {
  let current = trees[start], postAction = start === 'departure' ? 'before' : 'tab', arrivalReads = 0, readId = 0;
  const calls = [];
  const title = () => /^Window: "(.*)", App:/m.exec(current)[1];
  const h = await fixture(t, { initial: current, realPolicy: true,
    windowPatch: { app: 'Safari', bundleId: 'com.apple.Safari', windowId: recoveryId, title: title(),
      windowSubrole: 'AXStandardWindow', windowIdentifier },
    localTools: { tools: [SELECT_WINDOW_TOOL], call: async (method, args) => {
      assert.equal(method, 'select_window');
      assert.equal(args.app, 'Safari');
      assert.ok(title().endsWith(args.title));
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true,
        target: { app: 'Safari', appId: 'com.apple.Safari', title: title(), windowNumber: Number(recoveryId) },
        identity: { windowNumber: Number(recoveryId), pid: 120, processStart: '100.25' },
      }) }] };
    } },
    onRequest(method, params, seen) {
      const window = { ...seen.window, title: title() };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart, running: true }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      // Quiet before Cmd+T. The person-takeover case fires during the chord.
      if (method === 'personState') return { token: 'fixture', personTookOver: false,
        touchEpoch: 1, targetActive: false, strictMode: false };
      if (method === 'getAXState') {
        assert.equal(params.windowId, recoveryId);
        if (postAction === 'tab' && failRecovery) throw Object.assign(Error(failRecovery), { code: failRecovery });
        if (postAction === 'arrival' && ++arrivalReads >= 2) current = nextArrival;
        return { window: { ...window, title: title() }, text: current, readId: ++readId,
          truncated: current === trees.cutArrival || postAction === 'tab' && tabTruncated,
          ...(postAction === 'tab' && recoveryNotice ? { notices: [recoveryNotice] } : {}) };
      }
      if (!['pressKey', 'typeText', 'click'].includes(method)) return;
      assert.equal(params.windowId, recoveryId);
      assert.equal(params.readId, readId);
      calls.push([method, params.args[0]]);
      if (method === 'pressKey' && params.args[0] === 'super+t') {
        current = afterKey; postAction = 'tab';
        if (keySucceeded) return { window: { ...window, title: title() }, delivery: 'sent-unverified', requiresRead: true,
          text: current, readId: ++readId, truncated: false };
        throw Object.assign(Error(keyError), { code: keyError.split(' ')[0], delivery: 'sent-unverified', retry: 'read-first',
          unhealthy: true, menuBeliefUnconfirmed: true, personTookOver: keyError === 'PERSON_TOOK_OVER' });
      }
      if (method === 'typeText') return { window, delivery: 'sent-verified' };
      if (method === 'pressKey' && params.args[0] === 'Return') {
        postAction = 'arrival'; current = trees.cutArrival;
        return { window: { ...window, title: title() }, delivery: 'sent-unverified', requiresRead: true,
          ...(attachedArrival ? { text: current, readId: ++readId, truncated: true } : {}) };
      }
      if (method === 'click' && params.args[0] === 13) {
        postAction = 'saved'; current = trees.saved;
        return { window, delivery: 'sent-verified' };
      }
      assert.fail('Unexpected action: ' + JSON.stringify(calls.at(-1)));
    },
  });
  const acquire = async (byTitle = false) => {
    const args = byTitle ? '"Safari", {window: "Held-out new-tab 9b8ae8ec"}' : `{windowId: "${recoveryId}"}`;
    const result = await h.js(`let app = await cua.getApp(${args}); ${read}`);
    assert.equal(result.isError, false, text(result));
  };
  return { ...h, acquire, sent: calls };
}

test('GSPD3A Command-T cleanup refusal includes a freshly verified bound tab read', checked, async t => {
  const h = await replay(t);
  await h.acquire();
  const refused = await h.js(recordedKeyCell);
  assert.equal(refused.isError, true, text(refused));
  assert.match(text(refused), /KEY_FOCUS_UNAVAILABLE/);
  assert.match(text(refused), /Browser tab count 1 to 2\./);
  assert.match(text(refused), /Window: "sleight benchmark — Start Page"/);
  assert.match(text(refused), /cua.getApp\(\{windowId: "375518"\}\)/);
  assert.deepEqual(h.sent, [['pressKey', 'super+t']]);
});

// Arrival replaces Start Page. Confirm arrival at native 13 and Go back at 20
// get fresh numbers. Use the printed button in both the recovered and direct runs.
const confirmArrival = result => Number(text(result).match(/(\d+) button \(collapsed\) Confirm arrival/)[1]);
test('GSPD3A the recorded Safari workflow replays in four cells with single delivery', checked, async t => {
  const h = await replay(t);
  await h.acquire(true);
  const refused = await h.js(recordedKeyCell);
  assert.equal(refused.isError, true);
  assert.match(text(refused), /KEY_FOCUS_UNAVAILABLE/);
  assert.match(text(refused), /Browser tab count 1 to 2\./);
  const arrived = await h.js(`app = await cua.getApp({windowId: "${recoveryId}"});
    await app.typeText("${url}"); await app.pressKey("Return"); ${read}`);
  assert.equal(arrived.isError, false, text(arrived));
  assert.doesNotMatch(text(arrived), /this read is truncated/);
  const confirmed = await h.js(`await app.click(${confirmArrival(arrived)}); await app.getAXState({ disableDiffing: true });`);
  assert.equal(confirmed.isError, false, text(confirmed));
  assert.match(text(confirmed), /Tab bar, 2 tabs/);
  assert.match(text(confirmed), /text \(collapsed\) Saved/);
  assert.deepEqual(h.sent, [['pressKey', 'super+t'], ['typeText', url], ['pressKey', 'Return'], ['click', 13]]);
});

test('GSPD3A a successful Command-T reports the fresh Safari tab tree and confirms the added tab', checked, async t => {
  const h = await replay(t, { keySucceeded: true });
  await h.acquire();
  const result = await h.js('await app.pressKey("super+t");');
  assert.equal(result.isError, false, text(result));
  assert.match(text(result), /Browser tab count 1 to 2\./);
  assert.match(text(result), /Window: "sleight benchmark — Start Page"/);
  assert.deepEqual(h.sent, [['pressKey', 'super+t']]);
});

test('GSPD3A Safari Return supplies the complete arrival read before one confirmation', checked, async t => {
  const h = await replay(t, { start: 'start' });
  await h.acquire();
  const arrived = await h.js(`await app.typeText("${url}"); await app.pressKey("Return"); ${read}`);
  assert.equal(arrived.isError, false, text(arrived));
  assert.match(text(arrived), /138 button \(collapsed\) Confirm arrival/);
  assert.doesNotMatch(text(arrived), /this read is truncated/);
  const confirmed = await h.js(`await app.click(${confirmArrival(arrived)}); await app.getAXState({ disableDiffing: true });`);
  assert.equal(confirmed.isError, false, text(confirmed));
  assert.match(text(confirmed), /text \(collapsed\) Saved/);
  assert.deepEqual(h.sent, [['typeText', url], ['pressKey', 'Return'], ['click', 13]]);
});

test('GSPD3A Safari Return can attach a cut tree before the explicit arrival read', checked, async t => {
  const h = await replay(t, { start: 'start', attachedArrival: true });
  await h.acquire();
  const arrived = await h.js(`await app.typeText("${url}"); await app.pressKey("Return"); ${read}`);
  assert.equal(arrived.isError, false, text(arrived));
  assert.match(text(arrived), /145 button Description: Go back/);
  const confirmed = await h.js(`await app.click(${confirmArrival(arrived)}); await app.getAXState({ disableDiffing: true });`);
  assert.equal(confirmed.isError, false, text(confirmed));
  assert.match(text(confirmed), /text \(collapsed\) Saved/);
  assert.deepEqual(h.sent, [['typeText', url], ['pressKey', 'Return'], ['click', 13]]);
});

for (const [name, settings] of [
  ['a failed cleanup read', { failRecovery: 'KEY_FOCUS_UNAVAILABLE' }],
  ['person takeover', { keyError: 'PERSON_TOOK_OVER' }],
  ['real activation supersedes recovery', { recoveryNotice: MAC_MENU_BELIEF_SUPERSEDED_NOTICE }],
  ['cleanup releases its hold unconfirmed', { recoveryNotice: MAC_BELIEF_RECOVERY_RELEASED_NOTICE }],
  ['a partial new-tab read', { tabTruncated: true }],
  ['the departure tab missing', { afterKey: trees.start.replace('110 tab (boolean) Held-out new-tab 9b8ae8ec', '110 tab (boolean) Another page') }],
  ['a different window root', { afterKey: trees.start.replace(windowIdentifier, 'SafariWindow?IsSecure=false&UUID=OTHER') }],
  ['no address focus', { afterKey: trees.start.replace(/^The focused UI element is .*$/m, '') }],
]) test(`GSPD3A does not certify the tab after ${name}`, checked, async t => {
  const h = await replay(t, settings);
  await h.acquire();
  const result = await h.js(`await app.pressKey("super+t"); await app.typeText("${url}");`);
  assert.equal(result.isError, true);
  assert.match(text(result), settings.keyError ? /PERSON_TOOK_OVER/ : /KEY_FOCUS_UNAVAILABLE/);
  assert.doesNotMatch(text(result), /Browser tab count|Read window: await cua.getApp/);
  assert.deepEqual(h.sent, [['pressKey', 'super+t']]);
});

test('GSPD3A a persistently truncated arrival reports truncation', checked, async t => {
  const h = await replay(t, { start: 'start', nextArrival: trees.cutArrival });
  await h.acquire();
  const arrived = await h.js(`await app.typeText("${url}"); await app.pressKey("Return"); ${read}`);
  assert.match(text(arrived), /this read is truncated/);
});

test('GSPD3A a caller-bounded read keeps its cut result', checked, async t => {
  const h = await replay(t, { start: 'start' });
  await h.acquire();
  const arrived = await h.js(`await app.typeText("${url}"); await app.pressKey("Return");
    await app.getAXState({ depth: 12, disableDiffing: true });`);
  assert.equal(arrived.isError, false, text(arrived));
  assert.match(text(arrived), /this read is truncated/);
});
