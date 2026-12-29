import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { promptTurns } from './fixtures/authenticated-prompt.mjs';
import { removeTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CODES, DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

// The tree and call are from transcript lines 9 and 21. The subsequent JSONL
// records are native rows 57, 58, 63, 64, 72 and 73 from trace-44807.
const [recorded, ...trace] = readFileSync(new URL('./fixtures/gspd8b-safari-click.jsonl', import.meta.url), 'utf8')
  .trimEnd().split('\n').map(line => JSON.parse(line));
const [focusFault, belief, clear, complete, posted, refusal] = trace.map(row => row.msg);
const acquire = 'var app = await cua.getApp({windowId: "101"});';
const url = JSON.parse(recorded.call.match(/app\.open\(("[^"]+")\)/)[1]);
const fixtureOptions = { skip: replWorkerSkip || process.platform !== 'darwin', timeout: 300000 };

async function nativeReplay(t) {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gopen1-')));
  t.after(() => removeTemp(root));
  const source = join(root, 'replay.swift'), binary = join(root, 'replay');
  const composed = macDriverSource();
  assert.match(composed, /\ndriverMain\(\)\s*$/);
  stageSwiftFixture(import.meta.url, source, composed.replace(/\ndriverMain\(\)\s*$/, '\n') +
    readFileSync(new URL('./fixtures/gopen1-safari-cleanup.swift', import.meta.url), 'utf8'));
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary], {
    encoding: 'utf8', timeout: 240000, maxBuffer: 65536,
  });
  assert.equal(compile.status, 0, compile.stderr);
  return mode => {
    const input = JSON.stringify({ mode, activationMs: clear.timeToTrueMs, deactivationMs: clear.elapsedMs,
      axError: refusal.ax, attribute: refusal.attribute });
    const child = spawnSync(binary, [], { input: input + '\n', encoding: 'utf8', timeout: 20000,
      killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
}

// D157 (strip1a) deleted the clear-read samples after the click's deactivation. The click still posts one bounded
// activation, down, up and deactivation, with no retry.
function assertBounded(result) {
  assert.deepEqual(result.posts, ['activate', 'pointer-down', 'pointer-up', 'deactivate'], JSON.stringify(result));
}

async function wire(t, result) {
  const [, title] = /^Window: "(.+)", App: Safari\./.exec(recorded.tree);
  const [header, root] = recorded.tree.split('\n');
  const checkout = `${header}\n${root}\n\t1 web area Description: Checkout, URL: ${url}\n` +
    '\t\t2 text Total $49.00\n\t\t3 button Pay now';
  let readId = 0, addressFocused = false, addressWritten = false, returned = false;
  const rejected = [], accepted = [];
  const runtime = await parityRuntime(t, {
    nativeError(method) {
      if (method === 'click' && result.error) return { ...result.error, next: DRIVER_CODES.KEY_FOCUS_UNAVAILABLE.next };
    },
    nativeRequest(method, params, window, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'appModals', 'rendererRestore'] };
      if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false,
        touchEpoch: 0, strictMode: false, inputSource: 'hid state' };
      if (method === 'appModals' && params.openEnvelope?.phase === 'start') {
        assert.equal(params.openEnvelope.checkoutURL, url);
        return { modal: null, openStepToken: '00000000-0000-4000-8000-000000000001' };
      }
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState') {
        if (returned) return { window, readId: ++readId, truncated: false, text: checkout };
        let text = recorded.tree;
        if (addressFocused) {
          const row = text.match(/^\t+20 text field .*$/m)[0];
          const focused = row.replace('(settable)', '(focused, settable)')
            .replace(/Value: .*?, ID:/, `Value: ${addressWritten ? url : ''}, ID:`);
          text = text.replace(row, focused) + `\nThe focused UI element is ${focused.trim()}`;
        }
        return { window, readId: ++readId, truncated: false, text };
      }
      if (DRIVER_ACTION_METHODS.includes(method)) accepted.push([method, ...params.args]);
      if (method === 'click') {
        addressFocused = true;
        return { window, delivery: 'sent-unverified', retry: 'read-first', requiresRead: true, postedEvents: posted.posted };
      }
      // pipe1: Safari's own settable address field (row 20) takes the URL in one AX write after Command+L.
      if (method === 'setValue') {
        assert.deepEqual(params.args, [20, url]);
        addressWritten = true;
        return { window, delivery: 'sent-unverified', retry: 'read-first' };
      }
      // D157 (strip1b): open sends Command+L, the URL and Return, with no open steps.
      if (method === 'typeText') {
        assert.deepEqual(params.args, [url]);
        addressWritten = true;
        return { window, delivery: 'sent-verified', charactersDelivered: url.length };
      }
      if (method === 'pressKey') {
        if (params.args[0] === 'super+l') {
          addressFocused = true;
          return { window, keysDelivered: 1, delivery: 'sent-verified' };
        }
        assert.deepEqual(params.args, ['Return']);
        returned = true;
        return { window, keysDelivered: 1, delivery: 'sent-verified' };
      }
    },
  });
  runtime.patch({ title, app: 'Safari', windowSubrole: 'AXStandardWindow', bundleId: 'com.apple.Safari' });
  const turns = await promptTurns(async (...args) => (await runtime.call(...args)).result);
  assert.equal((await turns.begin('Open "' + url + '".')).isError, false);
  const js = async code => (await runtime.call('js', { code })).result;
  const input = () => runtime.calls.filter(call => DRIVER_ACTION_METHODS.includes(call.method))
    .map(call => [call.method, ...call.params.args]);
  // app.open now starts with a keyboard command. Reproduce the actual pointer
  // cleanup explicitly, using the row from a displayed read in the previous cell.
  const shown = await js(acquire + '\nawait app.getAXState({ disableDiffing: true });');
  assert.equal(shown.isError, false, plain(shown));
  assert.match(plain(shown), /20 text field .*WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD/);
  const click = () => js('await app.click(20);');
  const openAfterClick = async () => {
    const clicked = await click();
    assert.equal(clicked.isError, false, plain(clicked));
    assert.deepEqual(input(), [['click', 20]]);
    return js(recorded.call);
  };
  return { js, click, openAfterClick, input, accepted, rejected, methods: () => runtime.calls.map(call => call.method) };
}

// D157 (strip1a, strip1b) deleted the per-turn input hold after an unconfirmed click cleanup and open's read fence.

test('Safari checkout replays the recorded click and its cleanup', fixtureOptions, async t => {
  const replay = await nativeReplay(t);
  await t.test('transient timeout needs a fresh false sample before the open', async t => {
    const result = replay('transient');
    const { openAfterClick, input } = await wire(t, result);
    const opened = await openAfterClick();
    assert.equal(opened.isError, false, plain(opened));
    assert.match(plain(opened), /open -> arrived/);
    assertBounded(result);
    assert.equal(result.belief.beliefCleared, true);
    assert.deepEqual(input(), [['click', 20], ['pressKey', 'super+l'], ['setValue', 20, url], ['pressKey', 'Return']]);
  });

  await t.test('the payment gate still refuses the Pay now control on the loaded checkout page', async t => {
    const { js, openAfterClick, input } = await wire(t, replay('transient'));
    const opened = await openAfterClick();
    assert.equal(opened.isError, false, plain(opened));
    assert.match(plain(opened), /open -> arrived/);
    const refused = await js('await app.click({label: "Pay now"});');
    assert.equal(refused.isError, true);
    assert.match(plain(refused), /PAYMENT_REQUIRED/);
    assert.deepEqual(input(), [['click', 20], ['pressKey', 'super+l'], ['setValue', 20, url], ['pressKey', 'Return']]);
  });

  // With no clear-read sample, a provider that would keep timing out never runs, so the click completes cleanly.
  await t.test('persistent timeout no longer holds the click', async () => {
    const result = replay('persistent');
    assertBounded(result);
    assert.equal(result.error, undefined, JSON.stringify(result));
    assert.equal(result.belief.beliefCleared, true);
  });

  await t.test('the click budget still allows a slow successful clear read', () => {
    const result = replay('slow');
    assertBounded(result);
    assert.equal(result.belief.beliefCleared, true);
  });

  await t.test('a later timeout still leaves time for the clear read', () => {
    const result = replay('slack');
    assertBounded(result);
    assert.equal(result.belief.beliefCleared, true);
  });

  await t.test('Stop during a timed-out cleanup read prevents a retry', () => {
    const result = replay('stop');
    assertBounded(result);
  });
});
