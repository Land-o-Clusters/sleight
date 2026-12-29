import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callParts, clocks, codeSleeps, formatRound, parseTrace, parseTranscript, PARTS, roundClocks } from '../bench/clocks6.mjs';

const T0 = Date.parse('2026-12-15T10:00:00.000Z');
const at = (ms) => new Date(T0 + ms).toISOString();
const ev = (ms, direction, msg) => JSON.stringify({ t: at(ms), direction, msg });
const entries = (lines) => lines.map((line) => ({ file: 'task/trace-1.jsonl', line }));
const total = (p) => Object.values(p).reduce((a, b) => a + b, 0);
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);

// A transcript: turn 1 calls a tool (tool_use at 1000, result at 2000), turn 2 is the final answer at 3500.
function transcriptLines({ code = 'await app.click(1)', name = 'mcp__plugin_sleight_computer__js', resultAt = 2000 } = {}) {
  return [
    JSON.stringify({ type: 'system', subtype: 'init' }),
    JSON.stringify({ type: 'assistant', timestamp: at(800), message: { id: 'm1', content: [{ type: 'thinking' }] } }),
    JSON.stringify({ type: 'assistant', timestamp: at(1000), message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu1', name, input: { code } }] } }),
    JSON.stringify({ type: 'user', timestamp: at(resultAt), message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'Window: x' }] }] } }),
    JSON.stringify({ type: 'assistant', timestamp: at(3500), message: { id: 'm2', content: [{ type: 'text', text: 'done' }] } }),
  ];
}

test('model sleeps come from setTimeout, sleep and waitForTimeout in the call code', () => {
  assert.equal(codeSleeps('await new Promise(r => setTimeout(r, 1000)); await sleep(200); await page.waitForTimeout(50)'), 1250);
  assert.equal(codeSleeps('await app.click(3)'), 0);
  assert.equal(codeSleeps(undefined), 0);
});

test('transcript turns group blocks by message and keep tool results with their size', () => {
  const t = parseTranscript(transcriptLines({ code: 'await new Promise(r => setTimeout(r, 800))' }));
  assert.equal(t.turns.length, 2);
  assert.equal(t.turns[0].firstAt, T0 + 800);
  assert.equal(t.turns[0].uses[0].sleepMs, 800);
  assert.deepEqual(t.results.get('tu1'), { at: T0 + 2000, chars: 9, error: false });
});

test('a Glide cell splits into dispatch, settle, post-read and the rest of the cell, the hop is transport', () => {
  const timing = { cellMs: 600, actions: [{ method: 'click', admissionMs: 1, admissionReadMs: 0, personMs: 20, policyMs: 2,
    driverMs: 50, observeMs: 0, settleMs: 100, postReadMs: 70, totalMs: 243 }] };
  const trace = parseTrace(entries([
    ev(1010, 'call-received', { id: 4, method: 'tools/call', params: { name: 'js' } }),
    ev(1012, 'to-server', { id: 4, method: 'tools/call', params: { name: 'js', _meta: { 'claudecode/toolUseId': 'tu1' } } }),
    ev(1712, 'from-server', { id: 4 }),
    ev(1715, 'to-client', { id: 4, result: { timing } }),
  ]));
  const c = trace.calls[0];
  assert.equal(c.toolUseId, 'tu1');
  const { parts, detail } = callParts(c, { sleepMs: 200 });
  close(parts.dispatch, 73, 'dispatch');
  close(parts.app, 100 + 200, 'native settle and the model sleep');
  close(parts.observation, 70 + (600 - 243 - 200), 'post-read and the cell rest');
  close(parts.transport, 2 + 3 + 100, 'relay both ways and the driver hop');
  close(total(parts), 1715 - 1010, 'parts cover the relay time');
  assert.equal(detail.cellMs, 600);
});

test('a driver phase that holds its own settle and read loses that overlap', () => {
  const timing = { cellMs: 420, actions: [{ admissionMs: 0, personMs: 48, policyMs: 0, driverMs: 326, observeMs: 0,
    settleMs: 257, postReadMs: 39, totalMs: 419 }] };
  const trace = parseTrace(entries([
    ev(0, 'call-received', { id: 2, params: { name: 'js' } }),
    ev(0, 'to-server', { id: 2, method: 'tools/call' }),
    ev(420, 'from-server', { id: 2 }),
    ev(420, 'to-client', { id: 2, result: { timing } }),
  ]));
  const { parts } = callParts(trace.calls[0]);
  close(parts.dispatch + parts.app + parts.observation, 420, 'the phases fit the cell');
  close(parts.dispatch, 48 + 326 - (48 + 326 + 257 + 39 - 419), 'dispatch less the overlap');
});

test('an open: its last poll read shows the screen, earlier polls and gaps are waiting', () => {
  const timing = { cellMs: 3000, actions: [{ admissionMs: 0, personMs: 0, policyMs: 0, driverMs: 100, observeMs: 0,
    settleMs: 400, postReadMs: 300, totalMs: 800 }] };
  const trace = parseTrace(entries([
    ev(0, 'call-received', { id: 3, params: { name: 'js' } }),
    ev(1, 'to-server', { id: 3, method: 'tools/call' }),
    ev(500, 'firefox-open', { cell: 1, phase: 'read', elapsedMs: 900, complete: false }),
    ev(1500, 'firefox-open', { cell: 1, phase: 'read', elapsedMs: 600, complete: true }),
    ev(3001, 'from-server', { id: 3 }),
    ev(3001, 'to-client', { id: 3, result: { timing } }),
  ]));
  const { parts, detail } = callParts(trace.calls[0]);
  close(parts.observation, 300 + 600, 'post-read and the last poll');
  close(parts.app, 400 + (3000 - 800 - 600), 'settle, the earlier poll and the gaps');
  assert.equal(detail.openPolls, 2);
  assert.equal(detail.pollReadsMs, 900);
});

test('a waitFor cell without per-read timing stays unsplit', () => {
  const trace = parseTrace(entries([
    ev(0, 'call-received', { id: 3, params: { name: 'js' } }),
    ev(0, 'to-server', { id: 3, method: 'tools/call' }),
    ev(1000, 'from-server', { id: 3 }),
    ev(1000, 'to-client', { id: 3, result: { timing: { cellMs: 1000, actions: [] } } }),
  ]));
  const { parts, detail } = callParts(trace.calls[0], { waits: true });
  assert.equal(parts.unsplit, 1000);
  assert.equal(detail.unsplitWhy, 'waitFor polls');
});

test('an engine call: guard reads are observation, a client approval is transport, the rest of its JS is unsplit', () => {
  const trace = parseTrace(entries([
    ev(0, 'call-received', { id: 4, params: { name: 'js' } }),
    ev(50, 'native-window-admission', { id: 4, ms: 45, confirmed: true }),
    ev(55, 'to-server', { id: 4, method: 'tools/call' }),
    ev(60, 'from-server', { id: 0, method: 'elicitation/create' }),
    ev(61, 'to-client', { jsonrpc: '2.0', id: 0, method: 'elicitation/create' }),
    ev(91, 'to-server', { jsonrpc: '2.0', id: 0, result: { action: 'accept' } }),
    ev(1055, 'from-server', { id: 4 }),
    ev(1056, 'guard-read', { id: 4, phase: 'after-call', ms: 300 }),
    ev(1060, 'to-client', { id: 4, result: { _meta: { 'codex/nodeReplExecutionDurationMs': 990 } } }),
  ]));
  const c = trace.calls[0];
  assert.equal(c.engineAsks, 1);
  const { parts, detail } = callParts(c);
  close(parts.observation, 45 + 300, 'admission read and guard read');
  close(parts.transport, 30 + (1000 - 30 - 970) + (55 - 45 + 5), 'approval, engine hop and relay less its read');
  close(parts.unsplit, 970 - 300, 'engine JS less the guard read');
  assert.equal(parts.dispatch, 0);
  assert.equal(parts.app, 0);
  close(total(parts), 1060, 'parts cover the relay time');
  assert.equal(detail.nodeReplMs, 990);
});

test('an engine call split into two trips: the earlier trip is engine time, a guard read logged twice counts once', () => {
  const trace = parseTrace(entries([
    ev(0, 'call-received', { id: 5, params: { name: 'js' } }),
    ev(10, 'to-server', { id: 5, method: 'tools/call' }),
    ev(1010, 'from-server', { id: 5 }),
    ev(1011, 'guard-read', { id: 5, phase: 'before-action', ms: 900, chars: 40 }),
    ev(1011, 'guard-read', { id: 5, phase: 'before-action', ms: 900, chars: 40 }),
    ev(1100, 'to-server', { id: 5, method: 'tools/call' }),
    ev(3700, 'from-server', { id: 5 }),
    ev(3701, 'guard-read', { id: 5, phase: 'before-action', ms: 300, chars: 41 }),
    ev(3710, 'to-client', { id: 5, result: { _meta: { 'codex/nodeReplExecutionDurationMs': 2550 } } }),
  ]));
  const { parts, detail } = callParts(trace.calls[0]);
  assert.equal(detail.untimedTrips, 1);
  close(parts.observation, 1200, 'each guard read once');
  close(parts.transport, 10 + 90 + 10 + 50, 'relay gaps and the last trip less its engine JS');
  close(parts.unsplit, 1000 + 2550 - 1200, 'both trips of engine JS less the guard reads');
  close(total(parts), 3710, 'parts cover the relay time');
});

test('open_file: the local open is dispatch, the acquisition read is observation, the relay approval is transport', () => {
  const trace = parseTrace(entries([
    ev(0, 'call-received', { id: 2, params: { name: 'open_file' } }),
    ev(1, 'from-client', { id: 2, method: 'tools/call', params: { name: 'open_file', _meta: { 'claudecode/toolUseId': 'tu1' } } }),
    ev(80, 'to-client', { jsonrpc: '2.0', id: 'sleight-elicit-0', method: 'elicitation/create' }),
    ev(130, 'local-approval', { action: 'accept' }),
    ev(140, 'acquisition-split', { id: 2, acquisition: 'sleight-open-file-3' }),
    ev(250, 'to-server', { id: 'sleight-open-file-3', method: 'tools/call' }),
    ev(550, 'from-server', { id: 'sleight-open-file-3' }),
    ev(560, 'to-client', { id: 2, result: { _meta: { 'codex/nodeReplExecutionDurationMs': 290 } } }),
  ]));
  const { parts } = callParts(trace.calls[0]);
  close(parts.transport, 50 + 10 + 10, 'approval, engine hop, relay after the read');
  close(parts.dispatch, 250 - 50, 'the local open');
  close(parts.observation, 290, 'the acquisition read');
});

test('a relay window selection is dispatch, less its approval round trip', () => {
  const trace = parseTrace(entries([
    ev(0, 'call-received', { id: 4, params: { name: 'js' } }),
    ev(3, 'window-acquisition-split', { id: 4, select: 'sleight-window-select-2' }),
    ev(150, 'to-client', { jsonrpc: '2.0', id: 'sleight-elicit-0', method: 'elicitation/create' }),
    ev(186, 'local-approval', { action: 'accept' }),
    ev(1213, 'window-acquisition', { id: 4, select: 'sleight-window-select-2' }),
    ev(1320, 'to-server', { id: 4, method: 'tools/call' }),
    ev(1505, 'from-server', { id: 4 }),
    ev(1510, 'to-client', { id: 4, result: { _meta: { 'codex/nodeReplExecutionDurationMs': 185 } } }),
  ]));
  const { parts } = callParts(trace.calls[0]);
  close(parts.dispatch, 1210 - 36, 'selection less its approval');
  close(parts.transport, 36 + (1325 - 1210), 'approval and the rest of the relay');
  close(total(parts), 1510, 'parts cover the relay time');
});

test('a run: startup, inference, transport, feedback, final answer and tail add up to the agent wall time', () => {
  const trace = parseTrace(entries([
    ev(400, 'to-client', { id: 1, result: { tools: [] } }),
    ev(1010, 'call-received', { id: 4, params: { name: 'js' } }),
    ev(1012, 'to-server', { id: 4, method: 'tools/call', params: { _meta: { 'claudecode/toolUseId': 'tu1' } } }),
    ev(1900, 'from-server', { id: 4 }),
    ev(1990, 'to-client', { id: 4, result: { timing: { cellMs: 800, actions: [] } } }),
  ]));
  const receipt = { id: 'x', task: 't', kind: 'k', side: 'G', passed: true, seconds: 4,
    phases: { phases: [{ name: 'agent', startedMs: T0, endedAt: at(4000) }] } };
  const r = clocks({ receipt, transcript: parseTranscript(transcriptLines()), trace });
  assert.equal(r.startupMs, 400);
  assert.equal(r.tailMs, 500);
  assert.equal(r.calls, 1);
  assert.equal(r.turns, 2);
  assert.equal(r.steps[0].parts.inference, 600);
  assert.equal(r.steps[0].parts.feedback, 10);
  close(r.steps[0].parts.transport, 10 + 2 + 90 + 88, 'MCP in, relay, hop');
  assert.equal(r.steps[1].tool, 'final answer');
  assert.equal(r.steps[1].parts.inference, 1500);
  close(r.restMs, 0, 'nothing left over');
  close(r.startupMs + r.tailMs + r.restMs + total(r.total), r.wallMs, 'wall');
});

test('a call without a tool-use id matches by order, and a non-relay tool is unsplit', () => {
  const lines = transcriptLines({ name: 'ToolSearch', code: undefined });
  const receipt = { id: 'x', task: 't', kind: 'k', side: 'E', phases: { phases: [{ name: 'agent', startedMs: T0, endedAt: at(4000) }] } };
  const r = clocks({ receipt, transcript: parseTranscript(lines), trace: parseTrace([]) });
  assert.equal(r.steps[0].parts.unsplit, 1000);
  assert.equal(r.steps[0].detail.unsplitWhy, 'not a relay call');
  const trace = parseTrace(entries([
    ev(1010, 'call-received', { id: 4, params: { name: 'js' } }),
    ev(1012, 'to-server', { id: 4, method: 'tools/call' }),
    ev(1900, 'from-server', { id: 4 }),
    ev(1990, 'to-client', { id: 4, result: { _meta: { 'codex/nodeReplExecutionDurationMs': 880 } } }),
  ]));
  const matched = clocks({ receipt, transcript: parseTranscript(transcriptLines()), trace });
  assert.equal(matched.steps[0].detail.nodeReplMs, 880);
});

test('a round folder prints both arms, their difference and the per-step table', () => {
  const root = mkdtempSync(join(tmpdir(), 'clocks6-'));
  try {
    for (const side of ['G', 'E']) {
      const dir = join(root, `k-t-${side}-r1`), tasks = join(dir, 'observations', 'tasks', 't');
      mkdirSync(tasks, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ id: `k-t-${side}-r1`, kind: 'k', task: 't', side, passed: true, seconds: 4,
        phases: { phases: [{ name: 'agent', startedMs: T0, endedAt: at(side === 'G' ? 4000 : 5000) }] } }));
      writeFileSync(join(dir, 'transcript.jsonl'), transcriptLines().join('\n'));
      writeFileSync(join(tasks, 'trace-1.jsonl'), [
        ev(400, 'to-client', { id: 1, result: { tools: [] } }),
        ev(1010, 'call-received', { id: 4, params: { name: 'js' } }),
        ev(1012, 'to-server', { id: 4, method: 'tools/call', params: { _meta: { 'claudecode/toolUseId': 'tu1' } } }),
        ev(1900, 'from-server', { id: 4 }),
        ev(1990, 'to-client', { id: 4, result: side === 'G' ? { timing: { cellMs: 800, actions: [] } } : { _meta: { 'codex/nodeReplExecutionDurationMs': 880 } } }),
      ].join('\n'));
    }
    mkdirSync(join(root, 'k-u-G-r1'));
    const rows = roundClocks(root);
    assert.deepEqual(rows.map((r) => r.side).sort(), ['E', 'G']);
    const text = formatRound(rows, { steps: true });
    assert.match(text, /\| k\/t \| G−E \| \| 0 \| -1\.00 \|/);
    assert.match(text, /\| all 1 \| E \|/);
    assert.match(text, /\| G t \| 2 \| final answer \|/);
    for (const part of PARTS) assert.match(text.split('\n')[0], new RegExp(part));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
