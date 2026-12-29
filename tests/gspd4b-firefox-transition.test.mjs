import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gateWindowCheck } from '../bench/fowl/origin-hook.mjs';
import { bindMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createSessionPause } from '../plugins/sleight/lib/session-pause.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// strip1b deleted mac-safety's bound Firefox click mark, so an unknown-delivery click no longer carries its window's
// recovery read. The replays of that read, its fences (cut, reused, stale, replaced helper, Pause before or during
// it, site policy on its content) and the GSPD4B_MUTANT variants are gone. The recorded refusals still pass through.
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');

const opts = { skip: replWorkerSkip, timeout: 15000 };
const load = (bank, kind) => readFileSync(new URL(`./fixtures/gspd4b-${bank}-${kind}.jsonl`, import.meta.url), 'utf8')
  .trimEnd().split('\n').map(line => JSON.parse(line));
const content = event => event.message.content.find(item => ['tool_use', 'tool_result'].includes(item.type));
const tree = event => content(event).content.find(item => item.text?.startsWith('Window: ')).text;

function recording(bank, transitions) {
  const transcript = load(bank, 'transcript'), trace = load(bank, 'trace');
  return transitions.map(([before, click, refusal, followup, after, id, readId]) => {
    const raw = content(transcript[refusal]).content;
    const code = content(transcript[click]).input.code;
    const window = trace.find(row => row.direction === 'to-client' && row.msg.id === id).msg.result._meta['codex/toolSurface'].window;
    const readStart = trace.find(row => row.direction === 'call-received' && row.msg.id === readId).t;
    const readReply = trace.find(row => row.direction === 'to-client' && row.msg.id === readId);
    const readWindow = readReply.msg.result._meta['codex/toolSurface'].window;
    for (const key of ['windowId', 'pid', 'bundleId', 'processStart', 'identityVerified'])
      assert.equal(readWindow[key], window[key], key);
    const status = /\b(IDENTITY_UNVERIFIED):.*?delivery=(unknown); retry=(read-first); personTookOver=(false)/.exec(raw);
    assert.ok(status, raw);
    return { before: tree(transcript[before]), after: tree(transcript[after]), code, window,
      args: [Number(/app\d*\.click\((\d+)\)/.exec(code)[1])],
      fault: { code: status[1], delivery: status[2], retry: status[3], personTookOver: status[4] === 'true', unhealthy: false,
        message: status[1], next: 'read-again' },
      refusedAt: transcript[refusal].timestamp, followedAt: transcript[followup].timestamp,
      readWallMs: Date.parse(readReply.t) - Date.parse(readStart) };
  });
}

const latest = recording('gint29w', [
  [0, 1, 2, 9, 10, 4, 7], [11, 12, 13, 14, 15, 9, 10], [20, 21, 22, 23, 24, 14, 15],
  [24, 25, 26, 27, 28, 16, 17], [28, 29, 30, 31, 32, 18, 19],
]);
const study = recording('gint29s', [
  [0, 1, 2, 7, 8, 4, 6], [12, 13, 14, 15, 16, 9, 10], [16, 17, 18, 19, 20, 11, 12],
  [20, 21, 22, 23, 24, 13, 14],
]);

async function fixture(t, transitions, { uncertain = 'none', fault, permissions, pauseAt } = {}) {
  let index = 0, serial = 0, posted = false;
  let current = transitions[0].before, admitted;
  const initial = transitions[0].window;
  const posts = [], recoveryReads = [];
  const pause = createSessionPause();
  const replacementGeneration = Symbol('replacement helper');
  const f = await parityRuntime(t, {
    permissions,
    relayOptions: { pause },
    ...uncertain === 'helper-generation' ? {
      async runtimeFactory(options) {
        const { runOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
        const { driver } = options;
        // Change only the token observed by the parent as the real client receives the recovery reply.
        const runtimeDriver = Object.create(driver, { helperGeneration: { get: () =>
          recoveryReads.length ? replacementGeneration : driver.helperGeneration } });
        const inputRegistrar = bindMacInputRegistrar(options.inputRegistrar, driver, runtimeDriver);
        return runOwnRuntime({ ...options, driver: runtimeDriver, inputRegistrar });
      },
    } : {},
    nativeError(method, params) {
      if (method !== 'click') return;
      const transition = transitions[index++];
      assert.ok(transition, 'only recorded clicks may reach the native wire');
      assert.deepEqual(params.args, transition.args);
      posts.push(params.args[0]);
      const error = fault ?? transition.fault;
      posted = error.delivery !== 'not-sent';
      if (posted) {
        const title = /^Window: "(.*)", App: Firefox\./.exec(transition.after)[1];
        if (uncertain === 'identity') f.patch({ title, pid: initial.pid + 1 });
        else if (uncertain !== 'reused') f.patch({ title, ...uncertain === 'site' ? { url: 'https://blocked.invalid/' } : {} });
        current = transition.after;
        if (uncertain === 'site') current = current.replaceAll(/http:\/\/127\.0\.0\.1:5420[^\s,]*/g, 'https://blocked.invalid/')
          .replace(/^0 .+$/m, '$&, URL: https://blocked.invalid/');
      }
      if (pauseAt === 'before') pause.set(true);
      return error;
    },
    nativeRequest(method, params, window) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart, path: '/Applications/Firefox.app' }, windows: [window] };
      if (method === 'getAXState') {
        const cut = posted && uncertain === 'cut';
        const reused = posted && uncertain === 'reused';
        if (reused) return { ...admitted, reused: true };
        const replay = posted && (uncertain === 'stale' ||
          uncertain === 'replayed-admission' && params.read === 'full' && recoveryReads.length === 0);
        const result = replay ? { ...admitted } : { window, readId: ++serial, truncated: cut,
          text: cut ? current.split('\n').slice(0, 5).join('\n') : current };
        if (params.read === 'full') {
          recoveryReads.push({ admission: admitted, result });
          if (pauseAt === 'during') pause.set(true);
        }
        admitted = result;
        return result;
      }
    },
  });
  f.patch(initial);
  const js = async code => (await f.call('js', { code })).result;
  const selected = await js(`var app = await cua.getApp({windowId: ${JSON.stringify(initial.windowId)}});`);
  assert.equal(selected.isError, false, plain(selected));
  f.calls.length = 0;
  return { js, posts, calls: f.calls, recoveryReads, pause };
}

const boundDelivered = /AX read delivered for window ID (\d+)\. Click delivery is unknown/;
const boundRequired = /AX read required for window ID (\d+)\./;
const runClick = async (f, transition) => f.js(transition.code.replaceAll(/\bapp\d+\b/g, 'app'));

test('recorded calls contain the removed windows of model and recovery time', () => {
  const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
  const delays = rows => sum(rows, row => Date.parse(row.followedAt) - Date.parse(row.refusedAt));
  const readWall = rows => sum(rows, row => row.readWallMs);
  assert.deepEqual([delays(latest), readWall(latest)], [14074, 3184]);
  assert.deepEqual([delays(study), readWall(study)], [9843, 1673]);
});

test('the latest bank’s rejected title still fails the benchmark hook', () => {
  const events = load('gint29w', 'transcript');
  const titleSelection = content(events[3]), markerSelection = content(events[7]);
  const marker = /window: ("[^"]+")/.exec(markerSelection.input.code)[1];
  const environment = { FOWL_GATE_WINDOW: JSON.stringify({ apps: ['Firefox'], title: JSON.parse(marker) }), SLEIGHT_RUNTIME: 'own' };
  assert.match(gateWindowCheck({ tool_name: titleSelection.name, tool_input: titleSelection.input }, environment),
    /allowed only for the gate's own window/);
  assert.equal(gateWindowCheck({ tool_name: titleSelection.name, tool_input: { app: 'Firefox', title: JSON.parse(marker) } }, environment), null);
});

for (const [code, disposition] of [
  ['PERSON_TOOK_OVER', { personTookOver: true }],
  ['IDENTITY_UNVERIFIED', { delivery: 'not-sent', retry: 'safe' }],
]) {
  test(`${code} without a qualifying unknown click preserves the refusal`, opts, async t => {
    const transition = study[0];
    const f = await fixture(t, [transition], { fault: { ...transition.fault, code, ...disposition } });
    const result = await runClick(f, transition);
    const out = plain(result);
    assert.equal(result.isError, true);
    assert.ok(out.includes(code), out);
    assert.doesNotMatch(out, boundDelivered);
    assert.doesNotMatch(out, boundRequired);
    if (code === 'PERSON_TOOK_OVER') assert.equal(f.calls.at(-1).method, 'click');
  });
}
