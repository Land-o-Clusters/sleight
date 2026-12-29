import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import test from 'node:test';
import * as predictor from '../bench/predict-canary.mjs';
const { decomposeRun, predictRun, summarizeRuns, validateProbe } = predictor;

// gint34-glide-r1/firefox-haiku-handoff-G-r1, transcript calls 3–6 and trace-82804.
// Projection preserves the recorded clocks, verbs, refusal, and native timing fields under test.
const time = clock => `2026-12-07T06:${clock.length > 6 ? clock : `25:${clock}`}Z`;
const trace = (clock, direction, msg) => ({ t: time(clock), direction, msg });
const call = (clock, id) => trace(clock, 'call-received', { id, params: { name: 'js' } });
const reply = (clock, id, timing) => trace(clock, 'to-client', { id, result: { timing } });
const turn = (clock, type, content) => ({ timestamp: time(clock), type, message: { content: [content] } });
const use = (clock, id, code) => turn(clock, 'assistant', {
  type: 'tool_use', id, name: 'mcp__plugin_sleight_computer__js', input: { code },
});
const result = (clock, id, content, is_error = false) => turn(clock, 'user', {
  type: 'tool_result', tool_use_id: id, content, is_error,
});
const click = 'await app.click(56);\nlet st = await app.getAXState();\nst';
const product = 'Window: "Fjord mug · Tidewell Demo Shop", App: Firefox.\n\t56 button Add to cart';
const transcript = [
  use('16.544', 'prior', 'let st0 = await app.getAXState(); await app.click(52); let st = await app.getAXState(); st'),
  result('23.580', 'prior', product),
  use('24.754', 'a', click),
  result('25.416', 'a', 'sleight: action 1 click: TARGET_CHANGED: No target click was posted. Read the window after the reveal. step=coordinate-object;', true),
  use('26.299', 'b', 'let st = await app.getAXState();\nst'),
  result('26.554', 'b', product),
  use('27.867', 'c', click),
  result('33.517', 'c', 'click 56 sent, unverified'),
];
const native = [
  call('24.770', 6),
  trace('25.405', 'native-input', { event: 'web-reveal', call: 73, phase: 4, verdict: 1, hitRole: 6 }),
  reply('25.413', 6, { cellMs: 635.528708, actions: [
    { method: 'click', failed: true, step: 'coordinate-object', totalMs: 632.742292, settleMs: 0 },
  ] }),
  call('26.313', 7),
  reply('26.552', 7, { cellMs: 235.233416, actions: [] }),
  call('27.880', 8),
  reply('33.514', 8, { cellMs: 5628.079125, actions: [{
    method: 'click', totalMs: 5624.844875, settleMs: 5021.335375,
    postReads: [{ nativeSettleMs: 5021.013458, fullReadMs: 167.606083, nativeSettle: { reason: 'busy-cap' } }],
  }] }),
];
const receipt = { seconds: 17.31, passed: true };
const slot = 'firefox-haiku/handoff';
const mechanism = 'firefox.reveal-click.handoff';
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.001, `${actual} vs ${expected}`);
const fixtureRun = (events = transcript, traces = native) => decomposeRun(slot, receipt, events, [traces]);

test('recorded native phases partition the cell and transcript gaps replay the wall clock', () => {
  const run = fixtureRun();
  assert.equal(run.calls.length, 4);
  close(run.modelMs, 3370);
  close(run.toolMs, 13603);
  close(run.edgesMs, 337);
  close(run.calls[3].parts.find(part => part.key === 'firefox.settle.busy-cap.handoff').ms, 5021.013458);
  close(run.calls[3].parts.find(part => part.key === 'firefox.read.post-input.handoff').ms, 167.606083);
  close(predictRun(run).ms, 17310);
  assert.deepEqual(run.calls[1].refusals[0].recovery.map(step => [step.call, step.role]),
    [[3, 'diagnostic'], [4, 'retry']]);
});

test('a resolved reveal removes its own recovery gaps and retains the next page settle', () => {
  const run = fixtureRun();
  const prediction = predictRun(run, validateProbe({ mechanisms: {
    [mechanism]: { medianMs: 300, resolvedRefusals: ['TARGET_CHANGED:coordinate-object'] },
    'firefox.settle.busy-cap.handoff': { medianMs: 500 },
  } }));
  assert.deepEqual(prediction.removedModelTurns, [3, 4]);
  close(prediction.removedModelMs, 2196);
  assert.ok(prediction.ms > 9000 && prediction.ms < 10000, String(prediction.ms));
  assert.deepEqual(predictRun(run, validateProbe({ mechanisms: {
    [mechanism]: { medianMs: 300 },
  } })).removedModelTurns, []);
});

test('a different target or a missing same-window read cannot earn reveal recovery credit', () => {
  const probe = validateProbe({ mechanisms: {
    [mechanism]: { medianMs: 300, resolvedRefusals: ['TARGET_CHANGED:coordinate-object'] },
  } });
  const events = [...transcript];
  events[6] = use('27.867', 'c', 'await app.click(57)');
  assert.deepEqual(predictRun(fixtureRun(events), probe).removedModelTurns, []);
  events[6] = transcript[6];
  events[5] = result('26.554', 'b', product.replace('Add to cart', 'Remove from cart'));
  assert.deepEqual(predictRun(fixtureRun(events), probe).removedModelTurns, []);
  assert.deepEqual(predictRun(fixtureRun(transcript, native.filter(event => event.msg.event !== 'web-reveal')), probe).removedModelTurns, []);
});

test('a reveal with a recorded first-action stop can retry its numbered target by exact label', () => {
  // survey-p10 round 1 records this ledger shape: later clicks were unexecuted,
  // and the reply to a label retry names the original numbered target.
  const events = [...transcript];
  const star = 'Window: "Customer survey · Tidewell", App: Firefox.\n\t56 image Description: 2 stars';
  events[1] = result('23.580', 'prior', star);
  events[2] = use('24.754', 'a', 'await app.click(56); await app.click(73);');
  events[3] = result('25.416', 'a',
    '1 request arrived; no later action request reached sleight.\nsleight: action 1 click: TARGET_CHANGED step=coordinate-object: read the window.', true);
  events[5] = result('26.554', 'b', star);
  events[6] = use('27.867', 'c', 'await app.click({label: "2 stars"});');
  events[7] = result('33.517', 'c', 'click({"label":"2 stars"}) → 56 sent, unverified');
  const probe = validateProbe({ mechanisms: {
    [mechanism]: { medianMs: 300, resolvedRefusals: ['TARGET_CHANGED:coordinate-object'] },
  } });
  assert.deepEqual(predictRun(fixtureRun(events), probe).removedModelTurns, [3, 4]);
  events[7] = result('33.517', 'c', 'click({"label":"2 stars"}) → 57 sent, unverified');
  assert.deepEqual(predictRun(fixtureRun(events), probe).removedModelTurns, []);
});

test('only passing runs enter the median and all recorded rounds remain visible', () => {
  const runs = [
    { slot, passed: true, ms: 11000, recordedMs: 12000 },
    { slot, passed: false, ms: 4000, recordedMs: 4000 },
    { slot, passed: true, ms: 15000, recordedMs: 17000 },
  ];
  const [task] = summarizeRuns(runs);
  assert.equal(task.medianMs, 13000);
  assert.equal(task.actualMedianMs, 14500);
  assert.deepEqual(task.bandMs, [11000, 15000]);
  assert.deepEqual(task.allRoundBandMs, [4000, 15000]);
  assert.equal(task.runs.length, 3);
});

test('the CC new-tab slot uses Safari although the bank group has no app name', () => {
  const run = decomposeRun('cc-haiku/cc-new-tab-safari', receipt, transcript, [native]);
  assert.ok(Object.keys(run.mechanisms).every(key => key.startsWith('safari.')));
});

test('probe timings require a recognized mechanism and finite milliseconds', () => {
  assert.throws(() => validateProbe({ mechanisms: { typo: { medianMs: 3 } } }), /mechanism/i);
  assert.throws(() => validateProbe({ mechanisms: { [mechanism]: { medianMs: -1 } } }), /medianMs/);
});

test('gprobe1 uses verified native settle samples and only grants witnessed recovery credit', () => {
  const group = (id, fields) => ({ id, n: 3, medianMs: 900, samples: [1, 2, 3].map(i => ({
    ms: 900 * i / 2, done: true, ...fields(i),
  })) });
  const report = { status: 'complete', cleanupConfirmed: true, mechanisms: [
    group('firefox-handoff-settle', i => ({ settleMs: i * 100, busyCap: false })),
    group('firefox-survey-reveal', () => ({ firstHitExact: false, retryUsed: true })),
    group('safari-open-shipping', () => ({ d38CompletionList: false })),
    group('safari-open-smoke-red', () => ({ done: false, d38CompletionList: true })),
    group('textedit-save-close', () => ({ saved: true, closeReported: true })),
  ] };
  const probe = validateProbe(report);
  assert.equal(probe.get('firefox.settle.busy-cap.handoff').medianMs, 200);
  assert.equal(probe.get('firefox.reveal-click.survey-p10').resolved.has('TARGET_CHANGED:coordinate-object'), true);
  assert.equal(probe.get('safari.open.shipping-link').resolved.size, 0);
  assert.ok(!probe.has('safari.open.smoke-red'));
  assert.equal(probe.get('textedit.save-close.textedit-edit').resolved.has('IDENTITY_UNVERIFIED'), true);
  assert.throws(() => validateProbe({ ...report, status: 'incomplete' }), /incomplete/i);
});

test('recorded TextEdit close check uses the actual diagnostic gaps and requires no remaining window', () => {
  // gint34-glide-r1/native-haiku-textedit-edit-G-r1, calls 3–6 and trace-87210.
  const events = [
    use('31:55.203', 'a', 'await app.pressKey("super+s"); await app.getAXState();'),
    result('31:55.915', 'a', 'pressKey("super+s") sent, unverified'),
    use('31:57.416', 'b', 'await app.pressKey("super+w"); await app.getAXState();'),
    result('31:58.088', 'b', 'sleight: IDENTITY_UNVERIFIED: Close unconfirmed after one bound-window check.', true),
    use('31:59.878', 'c', 'let app = await cua.getApp("TextEdit"); await app.getAXState();'),
    result('31:59.940', 'c', 'sleight: IDENTITY_CHANGED: The window or its owning process changed after binding.', true),
    use('32:01.586', 'd', 'await cua.getState();'),
    result('32:04.213', 'd', '{"apps":[{"id":"com.apple.TextEdit","running":true}],"errors":[],"windows":[]}'),
  ];
  const observations = [
    call('31:55.212', 5),
    reply('31:55.913', 5, { cellMs: 680.525666, actions: [{ method: 'pressKey', totalMs: 677.268208 }] }),
    call('31:57.430', 6),
    reply('31:58.082', 6, { cellMs: 638.702708, actions: [{ method: 'pressKey', totalMs: 630.346999 }] }),
    call('31:59.892', 7),
    reply('31:59.938', 7, { cellMs: 41.61725, actions: [] }),
    call('32:01.590', 8),
    reply('32:04.212', 8, { cellMs: 2619.824041, actions: [] }),
  ];
  const textEdit = 'native-haiku/textedit-edit';
  const row = { seconds: 17.9, passed: true, phases: { phases: [{
    name: 'agent', startedAt: time('31:48.066'), endedAt: time('32:05.880'),
  }] } };
  const probe = validateProbe({ mechanisms: {
    'textedit.save-close.textedit-edit': { medianMs: 800, resolvedRefusals: ['IDENTITY_UNVERIFIED'] },
  } });
  const run = decomposeRun(textEdit, row, events, [observations]);
  close(predictRun(run).ms, 17814);
  const prediction = predictRun(run, probe);
  assert.deepEqual(prediction.removedModelTurns, [3, 4]);
  close(prediction.removedModelMs, 3436);
  close(prediction.ms, 11181.384793);
  events[7] = result('32:04.213', 'd', '{"apps":[{"id":"com.apple.TextEdit","running":true}],"windows":[{}]}');
  assert.deepEqual(predictRun(decomposeRun(textEdit, row, events, [observations]), probe).removedModelTurns, []);
});

test('Glide separates the relay, helper and explicit wait clocks without inventing a cell subphase', () => {
  // gint34 r1 Safari smoke-red, call 4 (trace id 6).
  const callSlot = 'as3-safari/smoke-red';
  const run = decomposeRun(callSlot, { seconds: 3.827, passed: true }, [
    use('26:43.571', 'a', 'await app.pressKey("Return"); await app.waitFor({text: "Red mug"}); await app.getAXState({disableDiffing: true});'),
    result('26:47.398', 'a', 'waitFor -> no match after 3334 ms\nWindow: "Tidewell Demo Shop", App: Safari.'),
  ], [[
    call('26:43.579', 6),
    trace('26:43.581', 'to-server', { id: 6, method: 'tools/call' }),
    trace('26:47.393', 'from-server', { id: 6 }),
    reply('26:47.395', 6, { cellMs: 3810.957917, preparation: { waitMs: 0.146833, elapsedMs: 117.16 },
      actions: [{ method: 'pressKey', totalMs: 361.956458 }] }),
  ]]);
  const ms = kind => run.mechanisms[`safari.${kind}.smoke-red`];
  close(ms('wait.timeout'), 3334);
  close(ms('relay.dispatch'), 2);
  close(ms('relay.result'), 2);
  close(ms('client.ipc'), 11);
  close(ms('helper.wait'), 0.146833);
  close(ms('worker.envelope'), 0.89525);
  close(ms('cell.unprofiled'), 115.001459);
  close(Object.values(run.mechanisms).reduce((a, b) => a + b), 3827);
});

test('engine read and action time uses engine RPC crossings and the measured guard clocks', () => {
  // gint27-run1 shipping-link E, call 2 (trace id 4).
  const at = clock => `2026-11-22T21:03:${clock}Z`;
  const event = (clock, direction, msg) => ({ t: at(clock), direction, msg });
  const run = decomposeRun('safari-haiku/shipping-link', { seconds: 1.058, passed: true }, [
    { ...use('41.741', 'a', 'await app.pressKey("super+t"); await app.getAXState();'), timestamp: at('41.741') },
    { ...result('42.799', 'a', 'Window: "Tidewell Demo Shop", App: Safari.'), timestamp: at('42.799') },
  ], [[
    event('41.765', 'call-received', { id: 4, params: { name: 'js' } }),
    event('41.849', 'native-window-admission', { id: 4, ms: 75.994709 }),
    event('41.858', 'to-server', { id: 4, method: 'tools/call' }),
    event('42.780', 'from-server', { id: 4 }),
    event('42.782', 'guard-read', { id: 4, phase: 'post', ms: 0 }),
    event('42.795', 'to-client', { id: 4 }),
  ]], { side: 'E' });
  const ms = kind => run.mechanisms[`safari.${kind}.shipping-link`];
  close(ms('engine.input+read'), 922);
  close(ms('relay.admission-read'), 75.994709);
  close(ms('relay.dispatch'), 17.005291);
  close(ms('relay.result'), 15);
  close(ms('client.ipc'), 28);
});

test('engine guard reads are inside the engine call envelope', () => {
  // gint27-run1 shipping-link E call 3, trace id 5.
  const at = clock => `2026-11-22T21:03:${clock}Z`;
  const event = (clock, direction, msg) => ({ t: at(clock), direction, msg });
  const run = decomposeRun('safari-haiku/shipping-link', { seconds: 1.582 }, [
    { ...use('44.047', 'a', 'await app.setValue(74, "http://127.0.0.1:5420/t/shipping-link/shop/"); await app.pressKey("Return"); await app.getAXState();'), timestamp: at('44.047') },
    { ...result('45.629', 'a', 'Window: "Tidewell Demo Shop", App: Safari.'), timestamp: at('45.629') },
  ], [[
    event('44.067', 'call-received', { id: 5, params: { name: 'js' } }),
    event('44.080', 'to-server', { id: 5, method: 'tools/call' }),
    event('45.616', 'from-server', { id: 5 }),
    event('45.617', 'guard-read', { id: 5, phase: 'before-action', ms: 79.240959 }),
    event('45.626', 'to-client', { id: 5 }),
  ]], { side: 'E' });
  const ms = kind => run.mechanisms[`safari.${kind}.shipping-link`];
  close(ms('engine.guard-read'), 79.240959);
  close(ms('engine.input+read+write'), 1456.759041);
  close(ms('relay.result'), 10);
  close(Object.values(run.mechanisms).reduce((a, b) => a + b), 1582);
});

test('agent edges reconcile transcript frames and MCP readiness while retaining prompt evidence', () => {
  // gint34 r1 Safari smoke-red. The projected catalog keeps its clipped js
  // description length marker and omits unrelated tools.
  const frame = (clock, type, id, usage) => ({
    type: 'assistant', timestamp: time(clock), message: { id, usage, content: [{ type }] },
  });
  const events = [
    frame('26:34.776', 'thinking', 'first', { input_tokens: 2, cache_read_input_tokens: 7765, cache_creation_input_tokens: 1048 }),
    use('26:35.371', 'a', 'await app.open("http://127.0.0.1:5420/t/smoke-red/shop/");'),
    result('26:47.398', 'a', 'projected last reply timestamp'),
    frame('26:49.059', 'thinking', 'final'),
    frame('26:49.445', 'text', 'final'),
    { type: 'result', num_turns: 5, ttft_stream_ms: 625 },
  ];
  const run = decomposeRun('as3-safari/smoke-red', { seconds: 16.154, passed: true, phases: { phases: [{
    name: 'agent', startedAt: time('26:33.490'), endedAt: time('26:49.747'),
  }] } }, events, [[
    trace('26:33.866', 'to-client', { id: 1, result: { tools: [{ name: 'js', description: 'x'.repeat(300) + '…(758)' }] } }),
    trace('26:49.472', 'call-received', { id: 7, params: { name: 'turn_ended' } }),
    trace('26:49.480', 'to-client', { id: 7 }),
  ]]);
  assert.equal(run.edges.startupMs, 376);
  assert.equal(run.edges.toFirstFrameMs, 910);
  assert.equal(run.edges.firstResponseMs, 595);
  assert.equal(run.edges.toFinalTextMs, 2047);
  assert.equal(run.edges.tailMs, 302);
  assert.equal(run.edges.turnEndedMs, 8);
  assert.equal(run.edges.promptInputTokens, 8815);
  assert.equal(run.edges.toolDescriptionTokensEstimate, 190);
  assert.equal(run.edges.sdkFirstFrameMs, 625);
});

test('Glide counts window selection and its local approval once, outside the open cell', () => {
  // gint34 r1 Safari smoke-red call 1, trace id 3.
  const run = decomposeRun('as3-safari/smoke-red', { seconds: 2.025 }, [
    use('26:35.371', 'a', 'let app = await cua.getApp("Safari", {window:"Sleight Gate a86e05fd-b08e-4e0d-b54a-a8e106b08dca"}); await app.open("http://127.0.0.1:5420/t/smoke-red/shop/"); await app.getAXState();'),
    result('26:37.396', 'a', 'open -> not done: OPEN_ENVELOPE_BLOCKED\nWindow: "Sleight Gate", App: Safari.'),
  ], [[
    call('26:35.411', 3),
    trace('26:35.415', 'window-acquisition-split', { id: 3, select: 'sleight-window-select-0' }),
    trace('26:35.478', 'to-client', { id: 'sleight-elicit-0', method: 'elicitation/create' }),
    trace('26:35.511', 'local-approval', { action: 'allow' }),
    trace('26:35.657', 'window-acquisition', { id: 3, select: 'sleight-window-select-0' }),
    trace('26:35.659', 'to-server', { id: 3, method: 'tools/call' }),
    trace('26:37.178', 'verb-envelope-stop', { verb: 'open', rung: 'return', reason: 'other-role', role: 'AXScrollArea' }),
    trace('26:37.385', 'from-server', { id: 3 }),
    reply('26:37.392', 3, { cellMs: 1725.724708, preparation: { waitMs: 0.107583 } }),
  ]]);
  const ms = kind => run.mechanisms[`safari.${kind}.smoke-red`];
  close(ms('relay.window-acquisition'), 209);
  close(ms('relay.approval'), 33);
  close(ms('relay.dispatch'), 6);
  close(ms('open'), 1511.724708);
  close(ms('read.full'), 214);
});

test('a fill-batch cell isolates action admission reads and policy from its unprofiled verb reads', () => {
  // gint34 r1 survey-p10 call 2, trace id 4. The six action envelopes
  // preserve the recorded totals and the first action's detailed clocks.
  const run = decomposeRun('as3-firefox/survey-p10', { seconds: 5.079 }, [
    use('28:31.987', 'a', 'await app.fillBatch([[44, "p10"], [48, "fixture@example.org"], [70], [85], [102], [113]]); await app.click(149); await app.click(167); await app.getAXState();'),
    result('28:37.066', 'a', 'fillBatch -> verified 6/6.\n5 click(149) stopped STALE_READ step=ambiguous-basis'),
  ], [[
    call('28:32.004', 4),
    trace('28:32.009', 'to-server', { id: 4, method: 'tools/call' }),
    trace('28:37.050', 'from-server', { id: 4 }),
    reply('28:37.057', 4, { cellMs: 5040.777, actions: [
      { method: 'setValue', totalMs: 506.24325, admissionReadMs: 214.410709,
        admissionMs: 7.060291, personMs: 18.762416, policyMs: 5.545, observeMs: 0.252375 },
      { method: 'setValue', totalMs: 515.439416 },
      ...[435.586417, 412.870666, 418.753542, 880.051167].map(totalMs => ({ method: 'click', totalMs })),
    ] }),
  ]]);
  const ms = kind => run.mechanisms[`firefox.${kind}.survey-p10`];
  close(ms('action.admission-read'), 214.410709);
  close(ms('action.admission'), 7.060291);
  close(ms('action.person'), 18.762416);
  close(ms('action.policy'), 5.545);
  close(ms('action.observe'), 0.252375);
  close(ms('verb.fillBatch+input.cell-remainder'), 1871.832542);
});

test('a nested TextEdit file-open RPC is attributed to its outer tool result', () => {
  // gint34 r1 TextEdit call 1, outer id 2 and relay child sleight-open-file-1.
  const open = use('31:50.085', 'a', '');
  open.message.content[0].name = 'mcp__plugin_sleight_computer__open_file';
  const run = decomposeRun('native-haiku/textedit-edit', { seconds: 0.610 }, [
    open, result('31:50.673', 'a', 'Opened in TextEdit.'),
  ], [[
    trace('31:50.092', 'call-received', { id: 2, params: { name: 'open_file' } }),
    trace('31:50.386', 'to-server', { id: 'sleight-open-file-1', method: 'tools/call' }),
    trace('31:50.661', 'from-server', { id: 'sleight-open-file-1' }),
    reply('31:50.669', 2, { cellMs: 275.169292, preparation: { waitMs: 0.096833 } }),
  ]]);
  close(run.mechanisms['textedit.relay.dispatch.textedit-edit'], 294);
  close(run.mechanisms['textedit.local.open_file.cell.textedit-edit'], 275);
  assert.equal(run.mechanisms['textedit.unmatched.textedit-edit'], undefined);
});

test('calibration recovery requires the exact refusal step, task and witnessed path', () => {
  const refusal = fixtureRun().calls[1].refusals[0];
  const source = { slot, code: refusal.code, step: refusal.step, path: 'click:button:add-to-cart' };
  const witness = { ...source, call: 4 };
  assert.equal(typeof predictor.matchCalibrationRecovery, 'function');
  assert.equal(predictor.matchCalibrationRecovery(source, [witness]), witness);
  for (const fields of [
    { slot: 'as3-firefox/survey-p10' }, { code: 'STALE_READ' }, { step: 'relay-outcome-read' },
    { path: 'click:button:cart' }, { step: undefined },
  ]) assert.equal(predictor.matchCalibrationRecovery(source, [{ ...witness, ...fields }]), undefined);
  assert.equal(predictor.matchCalibrationRecovery(source, []), undefined);
});

test('calibration keeps recorded Firefox MDN destinations on separate timing paths', () => {
  const run = (url, explicitRead = '') => decomposeRun('firefox-haiku/mdn', { seconds: 8.016 }, [
    use('25:55.299', 'a', `let app = await cua.getApp("Firefox", {window: "Sleight Gate"}); await app.open("${url}"); ${explicitRead}`),
    result('26:03.315', 'a', 'open -> "Search | MDN" loaded (file-menu, open-location, type, return)'),
  ], [[]]).calls[0].path;
  const search = 'https://developer.mozilla.org/en-US/search?q=418+teapot';
  const status = 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418';
  assert.ok(run(search));
  assert.notEqual(run(search), run(status));
  assert.notEqual(run(search), run(search, 'await app.getAXState();'));
});

test('CLI rejects a null probe as invalid evidence before reading the banks', t => {
  const bank = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-null-probe-')));
  const probe = join(bank, 'probe.json');
  writeFileSync(probe, 'null\n');
  const cli = (...args) => spawnSync(process.execPath, ['bench/predict-canary.mjs', ...args], {
    encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
  });
  assert.equal(cli('--help').status, 0);
  const invalid = cli('--glide', 'unread-bank', '--engine-root', 'unread-bank', '--probe', probe);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /probe.*object/i);
});

test('a partial successful sample group never substitutes a best-case timing', () => {
  const report = { status: 'complete', cleanupConfirmed: true, mechanisms: [
    { id: 'firefox-read-mdn', n: 5, samples: [{ done: true, ms: 100 }, { done: false, ms: 900 }] },
    { id: 'firefox-read-handoff', n: 1, samples: [{ done: true, ms: 200 }] },
  ] };
  const probe = validateProbe(report);
  assert.equal(probe.has('firefox.read.full.mdn'), false);
  assert.equal(probe.get('firefox.read.full.handoff').medianMs, 200);
});

test('a resolved open-only cell preserves the retry turn that delivered the page read', () => {
  // gint34 r3 Safari shipping-link, opening cell and model-directed Return.
  const url = 'http://127.0.0.1:5420/t/shipping-link/shop/';
  const events = [
    use('10.000', 'a', `await app.open("${url}");`),
    result('12.102', 'a', 'open -> not done: the app shows another surface'),
    use('13.000', 'b', 'await app.getAXState();'),
    result('13.177', 'b', 'Window: "Sleight Gate", App: Safari.'),
    use('15.000', 'c', 'await app.pressKey("Return"); await app.waitFor({text: "Shipping"}); await app.getAXState();'),
    result('15.837', 'c', `Window: "Tidewell Demo Shop", App: Safari.\n  23 web area Tidewell, URL: ${url}`),
  ];
  const observations = [
    call('10.013', 3),
    trace('11.549', 'verb-envelope-stop', { verb: 'open', rung: 'return', reason: 'other-role', role: 'AXScrollArea' }),
    reply('12.099', 3, { cellMs: 2102, actions: [] }),
    call('13.014', 4),
    reply('13.175', 4, { cellMs: 149, actions: [] }),
    call('15.013', 5),
    reply('15.835', 5, { cellMs: 815, actions: [{ method: 'pressKey', totalMs: 341 }] }),
  ];
  const probe = validateProbe({ mechanisms: { 'safari.open.shipping-link': {
    medianMs: 900, resolvedRefusals: ['OPEN_ENVELOPE_BLOCKED:return'],
  } } });
  const forecast = predictRun(decomposeRun('safari-haiku/shipping-link', { seconds: 6, passed: true }, events, [observations]), probe);
  assert.ok(!forecast.removedModelTurns.includes(3));
});

test('trace coverage cannot certify a dataset below 95 percent', () => {
  const run = fixtureRun();
  assert.equal(typeof predictor.nativeCoverage, 'function');
  assert.throws(() => predictor.nativeCoverage([run], 'Glide'), /3\/4.*75\.0%.*95%/);
  assert.deepEqual(predictor.nativeCoverage([{ calls: Array.from({ length: 20 }, (_, i) => ({
    nativeMatched: i > 0,
  })) }], 'Glide'), { matched: 19, total: 20, rate: 0.95 });
});
