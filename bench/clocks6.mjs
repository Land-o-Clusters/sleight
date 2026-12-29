#!/usr/bin/env node
// Six clocks per step, for Glide (G) and the engine (E), from what a paired run already records: Claude Code's
// transcript (each block's `timestamp`), the relay trace (trace-*.jsonl: each call's arrival, its trip to the engine or
// Glide's driver, its answer), Glide's per-call timing receipt and the engine's own `codex/nodeReplExecutionDurationMs`.
//
// A step is one tool call the model made. Its time splits into:
// - inference: the model's turn, from the previous step's result in the transcript (or the MCP server ready) to the
//   tool_use block; a turn with several calls counts once, on its first call. The final answer is a turn of its own.
// - transport: Claude Code to the relay (tool_use block to call-received, so PreToolUse hooks too), the relay's own
//   handling not counted below, approval round trips to the client, and the hop between the relay and the engine
//   or Glide's driver process (the round trip less the engine's JS time or Glide's cell time).
// - observation: reads of the app: Glide's post-action reads, the final read of an open, a cell's other reads and its
//   JS; the engine arm's sleight guard reads (the after-call read is the window text the model sees) and the relay's
//   window admission and identity reads; a getApp acquisition.
// - dispatch: sending the input: Glide's per-action admission, person, policy and driver phases (the native send is
//   inside the driver phase); a local tool's own work (open_file opening the file, a relay window selection).
// - app: the app's response until the screen settles: Glide's native settle, an open's polls before its last read
//   with the rest of that cell (the waits between polls, plus its getApp and JS, which the receipt doesn't time),
//   and the model's own sleeps (setTimeout in its code).
// - feedback: the relay's answer to the tool_result in the transcript (MCP back to Claude Code).
// Not every part is measured on both arms. `unsplit` holds time the records cannot divide: on the engine arm, its JS
// time less the guard reads and sleeps (input, settle and the model's own reads together; a trip the relay split off
// a call has no JS record and counts whole); on Glide, a cell that waits (waitFor) without per-read timing. startup (spawn to MCP ready) and tail (final answer to the agent phase's
// end) sit outside the steps; `rest` is the agent phase's wall time the parts do not cover (below zero when calls
// overlap).
// Usage: node bench/clocks6.mjs <round dir>... [--steps] [--json]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PARTS = ['observation', 'transport', 'inference', 'dispatch', 'app', 'feedback'];
const EXTRA = ['unsplit'];
const LOCAL_DISPATCH = new Set(['open_file', 'select_window', 'drag', 'hover', 'menu_bar']);
const LOCAL_READ = new Set(['notifications', 'browser_read', 'browser_tabs']);
const ms = (t) => (typeof t === 'string' ? Date.parse(t) : NaN);
const pos = (n) => (Number.isFinite(n) && n > 0 ? n : 0);
const sum = (xs) => xs.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
const zero = () => Object.fromEntries([...PARTS, ...EXTRA].map((k) => [k, 0]));
const shortTool = (name) => String(name).split('__').at(-1);

// Model-written waits in one call's code, in ms: setTimeout(r, N), sleep(N), waitForTimeout(N).
export function codeSleeps(code) {
  if (typeof code !== 'string') return 0;
  let total = 0;
  for (const m of code.matchAll(/setTimeout\(\s*\w+\s*,\s*(\d+)\s*\)|\b(?:sleep|waitForTimeout)\(\s*(\d+)\s*\)/g))
    total += Number(m[1] ?? m[2]);
  return total;
}

// Turns, tool calls and tool results from Claude Code's stream-json transcript.
export function parseTranscript(lines) {
  const turns = [], byId = new Map(), results = new Map();
  for (const line of lines) {
    if (!line) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const at = ms(e.timestamp);
    if (e.type === 'assistant' && e.message && Number.isFinite(at)) {
      const id = e.message.id ?? e.uuid;
      let turn = byId.get(id);
      if (!turn) { turn = { id, firstAt: at, lastAt: at, uses: [], outputTokens: 0 }; byId.set(id, turn); turns.push(turn); }
      turn.lastAt = Math.max(turn.lastAt, at);
      turn.outputTokens = Math.max(turn.outputTokens, e.message.usage?.output_tokens ?? 0);
      for (const b of e.message.content ?? []) if (b.type === 'tool_use')
        turn.uses.push({ id: b.id, name: b.name, at, code: b.input?.code, sleepMs: codeSleeps(b.input?.code),
          waits: /\bwaitFor\w*\(/.test(b.input?.code ?? '') });
    }
    if (e.type === 'user' && Array.isArray(e.message?.content) && Number.isFinite(at)) {
      for (const b of e.message.content) if (b.type === 'tool_result' && !results.has(b.tool_use_id)) {
        const chars = Array.isArray(b.content) ? sum(b.content.map((c) => (c.text ?? '').length)) : String(b.content ?? '').length;
        results.set(b.tool_use_id, { at, chars, error: b.is_error === true });
      }
    }
  }
  return { turns, results };
}

// Per-call relay records from trace lines (one or more trace files, each line tagged with its file).
export function parseTrace(entries) {
  const calls = new Map(), alias = new Map(), order = [];
  const approvals = [];
  let ready;
  const owner = (file, id) => calls.get(alias.get(`${file}:${id}`) ?? `${file}:${id}`);
  const open = (file, t) => order.filter((c) => c.file === file && c.R <= t && (c.C === undefined || c.C >= t)).at(-1);
  for (const { file, line } of entries) {
    if (!line) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const t = ms(e.t), m = e.msg ?? {}, d = e.direction;
    if (!Number.isFinite(t)) continue;
    if (d === 'to-client' && Array.isArray(m.result?.tools) && ready === undefined) ready = t;
    if (d === 'call-received' && m.params?.name && m.params.name !== 'turn_ended' && !calls.has(`${file}:${m.id}`)) {
      const c = { key: `${file}:${m.id}`, file, id: m.id, tool: m.params.name, R: t, trips: [], relayReadsMs: 0,
        guardReadsMs: 0, openReads: [], approvalsMs: 0, engineApprovalsMs: 0, engineAsks: 0, selectMs: 0 };
      calls.set(c.key, c); order.push(c);
      continue;
    }
    if (d === 'acquisition-split' || d === 'window-acquisition-split') {
      const target = m.acquisition ?? m.select;
      alias.set(`${file}:${target}`, `${file}:${m.id}`);
      if (d === 'window-acquisition-split') { const c = calls.get(`${file}:${m.id}`); if (c) c.selectFrom = t; }
      continue;
    }
    if (d === 'window-acquisition') { const c = calls.get(`${file}:${m.id}`); if (c && c.selectFrom !== undefined) c.selectMs += pos(t - c.selectFrom); continue; }
    const c = m.id !== undefined ? owner(file, m.id) : undefined;
    if ((d === 'from-client' || d === 'to-server') && c && m.params?._meta?.['claudecode/toolUseId'] && !c.toolUseId)
      c.toolUseId = m.params._meta['claudecode/toolUseId'];
    // Approvals: the relay's own (to-client sleight-elicit-N, closed by local-approval) and the engine's forwarded
    // to the client (to-client elicitation/create, closed by the to-server answer with the same id).
    if (d === 'to-client' && m.method === 'elicitation/create') { approvals.push({ file, id: m.id, at: t, call: open(file, t) }); continue; }
    if (d === 'local-approval' || (d === 'to-server' && m.result && m.method === undefined)) {
      const a = d === 'local-approval' ? approvals.find((x) => x.file === file && x.end === undefined && /^sleight-elicit-/.test(String(x.id)))
        : approvals.find((x) => x.file === file && x.end === undefined && x.id === m.id);
      if (a) { a.end = t; if (a.call) a.call.approvals = [...(a.call.approvals ?? []), a]; }
      continue;
    }
    if (d === 'from-server' && m.method === 'elicitation/create') { const o = open(file, t); if (o) o.engineAsks++; continue; }
    if (d === 'native-window-admission' || d === 'native-window-read-identity') { if (c && Number.isFinite(m.ms)) c.relayReadsMs += m.ms; continue; }
    // The relay can log one guard read twice in a batch (same phase, ms and size): count it once.
    if (d === 'guard-read') {
      const key = `${m.phase}:${m.ms}:${m.chars}`;
      if (c && Number.isFinite(m.ms) && !(c.guardKeys ??= new Set()).has(key)) { c.guardKeys.add(key); c.guardReadsMs += m.ms; }
      continue;
    }
    if (d === 'firefox-open' && m.phase === 'read') { const o = open(file, t); if (o && Number.isFinite(m.elapsedMs)) o.openReads.push({ ms: m.elapsedMs, complete: m.complete === true }); continue; }
    if (!c) continue;
    if (d === 'to-server' && m.method !== undefined) c.trips.push({ id: m.id, S: t });
    if (d === 'from-server' && m.method === undefined) { const trip = c.trips.find((x) => x.id === m.id && x.D === undefined); if (trip) trip.D = t; }
    if (d === 'to-client' && m.method === undefined && m.id === c.id && c.C === undefined) {
      c.C = t;
      c.glide = m.result?.timing;
      c.nodeReplMs = m.result?._meta?.['codex/nodeReplExecutionDurationMs'];
    }
  }
  for (const c of order) for (const a of c.approvals ?? []) {
    const trip = c.trips.find((x) => x.D !== undefined && a.at >= x.S && a.end <= x.D);
    if (trip) { c.engineApprovalsMs += pos(a.end - a.at); trip.approvalsMs = (trip.approvalsMs ?? 0) + pos(a.end - a.at); }
    else c.approvalsMs += pos(a.end - a.at);
  }
  return { calls: order, ready };
}

// One call's split of its relay time (R to C) into parts. `use` is the transcript's tool_use for it.
export function callParts(c, use = {}) {
  const p = zero();
  const done = c.trips.filter((x) => x.D !== undefined);
  const engineRT = sum(done.map((x) => x.D - x.S));
  const relayMs = pos(c.C - c.R - engineRT);
  // Relay side: approvals to the client, the relay's window reads, a local tool's or window selection's own work.
  p.transport += c.approvalsMs;
  p.observation += Math.min(c.relayReadsMs, pos(relayMs - c.approvalsMs));
  let relayLeft = pos(relayMs - c.approvalsMs - c.relayReadsMs);
  const tool = shortTool(c.tool);
  const first = done[0]?.S ?? c.C;
  const localWork = pos(first - c.R - c.approvalsMs - c.relayReadsMs);
  if (LOCAL_DISPATCH.has(tool) || LOCAL_READ.has(tool)) {
    const own = Math.min(localWork, relayLeft);
    p[LOCAL_READ.has(tool) ? 'observation' : 'dispatch'] += own; relayLeft -= own;
  } else if (c.selectMs) {
    // The selection's own approval, if it asked, is already transport.
    const own = Math.min(pos(c.selectMs - c.approvalsMs), relayLeft);
    p.dispatch += own; relayLeft -= own;
  }
  p.transport += relayLeft;
  // Engine or driver side.
  p.transport += Math.min(c.engineApprovalsMs, engineRT);
  const inner = pos(engineRT - c.engineApprovalsMs);
  const sleepMs = use.sleepMs ?? 0;
  const g = c.glide;
  const detail = { engineRT, relayMs, sleepMs, engineAsks: c.engineAsks };
  if (g && Number.isFinite(g.cellMs)) {
    const cell = Math.min(g.cellMs, inner);
    p.transport += inner - cell;
    const actions = Array.isArray(g.actions) ? g.actions : [];
    const totals = sum(actions.map((a) => a.totalMs));
    const scale = totals > cell && totals > 0 ? cell / totals : 1;
    const settles = [];
    for (const a of actions) {
      // A driver call that acts and reads in one reply (a click returning its read) holds the settle and post-read
      // inside driverMs, so the phases add up to more than totalMs. That overlap comes off the driver phase.
      const phases = [a.admissionMs, a.admissionReadMs, a.personMs, a.policyMs, a.driverMs, a.observeMs, a.settleMs, a.postReadMs];
      const overlap = Number.isFinite(a.totalMs) ? pos(sum(phases) - a.totalMs) : 0;
      p.dispatch += scale * pos(sum([a.admissionMs, a.admissionReadMs, a.personMs, a.policyMs, a.observeMs]) + pos(a.driverMs - overlap));
      p.app += scale * pos(a.settleMs);
      p.observation += scale * pos(a.postReadMs);
      detail.nativeSettleMs = (detail.nativeSettleMs ?? 0) + scale * pos(a.settleMs);
      for (const s of [a.nativeSettle, ...(a.postReads ?? []).map((r) => r?.nativeSettle)])
        if (typeof s?.reason === 'string') settles.push(s.reason.split(' ')[0]);
    }
    if (settles.length) detail.settleReasons = settles.join('+');
    let residual = pos(cell - totals * scale);
    const slept = Math.min(sleepMs, residual);
    p.app += slept; residual -= slept;
    if (c.openReads.length) {
      // An open polls full reads until the page is complete: its last read shows the screen, the rest is waiting.
      const last = Math.min(c.openReads.at(-1).ms, residual);
      p.observation += last; p.app += residual - last;
      detail.openPolls = c.openReads.length;
      detail.pollReadsMs = Math.min(sum(c.openReads.slice(0, -1).map((r) => r.ms)), residual - last);
    } else if (use.waits) { p.unsplit += residual; detail.unsplitWhy = 'waitFor polls'; }
    else p.observation += residual;
    detail.cellMs = g.cellMs;
  } else if (Number.isFinite(c.nodeReplMs)) {
    // The engine's JS time describes the trip whose reply carries it, the last. A call the relay split into
    // several trips (a tab continuation) has earlier trips with no engine record: their time counts as engine JS.
    const last = done.at(-1), lastInner = pos(last.D - last.S - (last.approvalsMs ?? 0));
    const recorded = Math.min(c.nodeReplMs, lastInner);
    const js = recorded + pos(inner - lastInner);
    p.transport += lastInner - recorded;
    if (done.length > 1) detail.untimedTrips = done.length - 1;
    if (tool === 'open_file') { p.observation += js; }
    else {
      const guard = Math.min(c.guardReadsMs, js);
      const slept = Math.min(sleepMs, js - guard);
      p.observation += guard; p.app += slept;
      if (guard) detail.guardReadsMs = guard;
      p.unsplit += js - guard - slept; detail.unsplitWhy = 'engine JS: input, settle and own reads';
    }
    detail.nodeReplMs = c.nodeReplMs;
  } else if (inner) {
    if (tool === 'open_file' || LOCAL_READ.has(tool)) p.observation += inner;
    else { p.unsplit += inner; detail.unsplitWhy = 'no engine or cell timing'; }
  }
  return { parts: p, detail };
}

// One run folder: receipt.json, transcript.jsonl and observations/tasks/*/trace-*.jsonl.
export function runClocks(dir) {
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  const transcript = parseTranscript(readFileSync(join(dir, 'transcript.jsonl'), 'utf8').split('\n'));
  const entries = [];
  const tasks = join(dir, 'observations', 'tasks');
  for (const task of existsSync(tasks) ? readdirSync(tasks) : [])
    for (const f of readdirSync(join(tasks, task)).filter((x) => /^trace-\d+\.jsonl$/.test(x)).sort())
      for (const line of readFileSync(join(tasks, task, f), 'utf8').split('\n')) entries.push({ file: `${task}/${f}`, line });
  return clocks({ receipt, transcript, trace: parseTrace(entries) });
}

export function clocks({ receipt, transcript, trace }) {
  const agent = receipt.phases?.phases?.find((x) => x.name === 'agent');
  const start = agent?.startedMs, end = ms(agent?.endedAt);
  const calls = [...trace.calls];
  const byUse = new Map(calls.filter((c) => c.toolUseId).map((c) => [c.toolUseId, c]));
  const unmatched = calls.filter((c) => !c.toolUseId);
  const steps = [];
  let ready = trace.ready ?? start;
  const startupMs = pos(ready - start);
  for (const turn of transcript.turns) {
    const final = !turn.uses.length;
    const turnInference = pos((final ? turn.lastAt : turn.uses[0].at) - ready);
    if (final) { steps.push({ n: steps.length + 1, tool: 'final answer', parts: { ...zero(), inference: turnInference } }); ready = Math.max(ready, turn.lastAt); continue; }
    turn.uses.forEach((use, i) => {
      const result = transcript.results.get(use.id);
      let c = byUse.get(use.id);
      const tool = shortTool(use.name);
      if (!c && unmatched.length && shortTool(unmatched[0].tool) === tool) c = unmatched.shift();
      const step = { n: steps.length + 1, tool, sleepMs: use.sleepMs, chars: result?.chars ?? null };
      if (c && c.C !== undefined) {
        const { parts, detail } = callParts(c, use);
        parts.transport += pos(c.R - use.at);
        parts.feedback += result ? pos(result.at - c.C) : 0;
        Object.assign(step, { parts, detail });
      } else {
        step.parts = { ...zero(), unsplit: result ? pos(result.at - use.at) : 0 };
        step.detail = { unsplitWhy: c ? 'call never answered' : 'not a relay call' };
      }
      step.parts.inference += i === 0 ? turnInference : 0;
      steps.push(step);
    });
    ready = Math.max(turn.lastAt, ...turn.uses.map((u) => transcript.results.get(u.id)?.at ?? turn.lastAt));
  }
  const lastAt = transcript.turns.at(-1)?.lastAt ?? ready;
  const total = zero();
  for (const s of steps) for (const k of Object.keys(total)) total[k] += s.parts[k];
  const wallMs = Number.isFinite(end) && Number.isFinite(start) ? end - start : null;
  const tailMs = Number.isFinite(end) ? pos(end - Math.max(lastAt, ready)) : null;
  const restMs = wallMs == null ? null : wallMs - startupMs - tailMs - sum(Object.values(total));
  return { id: receipt.id, task: receipt.task, kind: receipt.kind, side: receipt.side, passed: receipt.passed,
    seconds: receipt.seconds, turns: transcript.turns.length, calls: steps.filter((x) => x.tool !== 'final answer').length,
    wallMs, startupMs, tailMs, restMs, total, steps };
}

// Every run folder in a round directory that has a transcript and a timed receipt.
export function roundClocks(roundDir) {
  const rows = [];
  for (const name of readdirSync(roundDir).sort()) {
    const dir = join(roundDir, name);
    if (!existsSync(join(dir, 'transcript.jsonl')) || !existsSync(join(dir, 'receipt.json'))) continue;
    let r; try { r = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')); } catch { continue; }
    if (!Number.isFinite(r.seconds) || !r.phases) continue;
    rows.push(runClocks(dir));
  }
  return rows;
}

const s2 = (x) => (x == null || !Number.isFinite(x) ? '–' : (x / 1000).toFixed(2));
const COLS = [...PARTS, ...EXTRA];
export function formatRound(rows, { steps = false } = {}) {
  const out = [];
  const label = (r) => `${r.kind}/${r.task}`;
  out.push(`| Task | Arm | Pass | Calls | Wall s | ${COLS.join(' | ')} | startup | tail | rest |`);
  out.push(`|---|---|---|---|---|${COLS.map(() => '---').join('|')}|---|---|---|`);
  for (const task of [...new Set(rows.map(label))]) {
    const pair = rows.filter((r) => label(r) === task).sort((a, b) => (a.side < b.side ? 1 : -1));
    for (const r of pair) out.push(`| ${task} | ${r.side} | ${r.passed ? 'yes' : 'no'} | ${r.calls} | ${s2(r.wallMs)} | ${COLS.map((k) => s2(r.total[k])).join(' | ')} | ${s2(r.startupMs)} | ${s2(r.tailMs)} | ${s2(r.restMs)} |`);
    const g = pair.find((r) => r.side === 'G'), e = pair.find((r) => r.side === 'E');
    if (g && e) out.push(`| ${task} | G−E | | ${g.calls - e.calls} | ${s2(g.wallMs - e.wallMs)} | ${COLS.map((k) => s2(g.total[k] - e.total[k])).join(' | ')} | ${s2(g.startupMs - e.startupMs)} | ${s2(g.tailMs - e.tailMs)} | ${s2(g.restMs - e.restMs)} |`);
  }
  const sides = ['G', 'E'].map((side) => {
    const t = zero(); let wall = 0, n = 0, calls = 0, startup = 0, tail = 0, rest = 0;
    for (const r of rows.filter((x) => x.side === side)) {
      n++; wall += r.wallMs ?? 0; calls += r.calls; startup += r.startupMs; tail += r.tailMs ?? 0; rest += r.restMs ?? 0;
      for (const k of COLS) t[k] += r.total[k];
    }
    return { side, t, wall, n, calls, startup, tail, rest };
  });
  for (const { side, t, wall, n, calls, startup, tail, rest } of sides)
    if (n) out.push(`| all ${n} | ${side} | | ${calls} | ${s2(wall)} | ${COLS.map((k) => s2(t[k])).join(' | ')} | ${s2(startup)} | ${s2(tail)} | ${s2(rest)} |`);
  if (steps) {
    out.push('', `| Run | Step | Tool | ${COLS.join(' | ')} | result chars | detail |`, `|---|---|---|${COLS.map(() => '---').join('|')}|---|---|`);
    for (const r of rows) for (const s of r.steps)
      out.push(`| ${r.side} ${r.task} | ${s.n} | ${s.tool} | ${COLS.map((k) => s2(s.parts[k])).join(' | ')} | ${s.chars ?? ''} | ${s.detail ? Object.entries(s.detail).filter(([, v]) => v !== undefined && v !== 0).map(([k, v]) => `${k} ${typeof v === 'number' ? Math.round(v) : v}`).join(', ') : ''} |`);
  }
  return out.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dirs = args.filter((a) => !a.startsWith('--'));
  if (!dirs.length) { console.error('usage: node bench/clocks6.mjs <round dir>... [--steps] [--json]'); process.exit(64); }
  for (const dir of dirs) {
    const rows = roundClocks(dir);
    if (args.includes('--json')) console.log(JSON.stringify({ dir, rows }, null, 1));
    else console.log(`## ${dir}\n\n${formatRound(rows, { steps: args.includes('--steps') })}\n`);
  }
}
