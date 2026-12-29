#!/usr/bin/env node
// Per-bank summary over recorded release-200 canary banks (study GSG1, item GSG1-7). Read-only: it reads each bank's
// summary.json and its slots' transcript.jsonl and prints to stdout. For each bank it prints:
// - the G/E time ratio of every slot both arms passed, their median, and the median on a fixed slot set;
// - the ratio of sums, on agent seconds and on the harness row seconds the scoreboard sums today;
// - the ratio of sums without the pairs whose engine trial is marked;
// - errors per 100 tool calls per arm (every graded trial), the G/E model-turn ratio on the joint pairs, and
//   consequential-tree refusals recorded in each arm's transcripts.
// A marked engine trial took more than twice its slot's median engine time across the banks given.
// Time is the agent's own duration (result.duration_ms, the row's agentSeconds). Model turns are distinct assistant
// messages, as bench/fowl/anatomy.mjs counts them.
// Usage: node bench/release-ab/v200/canary-summary.mjs <bank dir>... [--slots kind/task,...] [--json]
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runAnatomy } from '../../fowl/anatomy.mjs';
import { measureTranscript, timedTelemetry } from './scoreboard.mjs';

const slotOf = row => `${row.kind}/${row.task}`;
const ran = row => !row.skipped && !row.excluded && typeof row.passed === 'boolean';
const divide = (n, d) => d > 0 ? n / d : null;
const finite = value => Number.isFinite(value) ? value : null;
const sum = values => values.reduce((n, value) => n + value, 0);
export const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2 : null;
};

const parseEvents = text => text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return {}; } });

// Older banks only recorded generic STALE_READ codes in their receipts. Count the binding step in error results.
const consequentialTreeError = /^(?:sleight: (?:action (\d+) \w+: )?)?(?:\w+ stopped \(STALE_READ\): )?STALE_READ step=(?:belief|selector):[^\r\n]* binding=consequential-tree$/gm;
function countConsequentialTreeRefusals(events) {
  const seen = new Set();
  let count = 0;
  for (const event of events) {
    if (event?.type !== 'user' || !Array.isArray(event.message?.content)) continue;
    for (const block of event.message.content) {
      if (block.type !== 'tool_result' || block.is_error !== true || seen.has(block.tool_use_id)) continue;
      if (block.tool_use_id) seen.add(block.tool_use_id);
      const text = typeof block.content === 'string' ? block.content :
        (Array.isArray(block.content) ? block.content : []).filter(part => part.type === 'text').map(part => part.text).join('\n');
      const markers = [...text.matchAll(consequentialTreeError)];
      const actions = new Set(markers.map(([, action]) => action).filter(Boolean));
      // A tool result can repeat a refusal in its recovery text. Count each action number once.
      count += actions.size || Number(markers.length > 0);
    }
  }
  return count;
}

// One graded or lost row, reduced to what the summary needs. The transcript supplies model turns, the agent duration
// when the row lacks agentSeconds, and calls and errors when the row lacks scoreboardMetrics.
export function projectRow(row, transcript) {
  const events = transcript == null ? null : parseEvents(transcript);
  const result = events?.find(event => event.type === 'result');
  const metrics = row.scoreboardMetrics ?? (transcript == null ? null : measureTranscript(transcript));
  return { id: row.id, side: row.side, kind: row.kind, task: row.task, round: row.round ?? 1,
    ran: ran(row), passed: row.passed === true, timed: timedTelemetry(row), seconds: finite(row.seconds),
    ...(typeof row.legacyPassed === 'boolean' ? { legacyPassed: row.legacyPassed } : {}),
    agentSeconds: finite(row.agentSeconds) ?? (Number.isFinite(result?.duration_ms) ? result.duration_ms / 1000 : null),
    modelTurns: events ? runAnatomy(events).turns : null,
    consequentialTreeRefusals: events ? countConsequentialTreeRefusals(events) : null,
    calls: finite(metrics?.calls), errors: finite(metrics?.errors) };
}

export function loadBank(dir) {
  const report = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'));
  if (!Array.isArray(report.rows)) throw Error(`${dir}: summary.json has no rows`);
  const rows = report.rows.map(row => {
    // Row IDs name slot folders; never follow one outside the bank.
    const file = typeof row.id === 'string' && /^[A-Za-z0-9._-]+$/.test(row.id) && !/^\.+$/.test(row.id)
      ? join(dir, row.id, 'transcript.jsonl') : null;
    return projectRow(row, file && existsSync(file) ? readFileSync(file, 'utf8') : null);
  });
  return { name: basename(resolve(dir)), build: report.identity?.builds?.G ?? null, rows };
}

function jointPairs(bank) {
  const key = row => JSON.stringify([row.kind, row.task, row.round]);
  const engine = new Map(bank.rows.filter(row => row.side === 'E' && row.ran && row.passed).map(row => [key(row), row]));
  const joint = bank.rows.filter(row => row.side === 'G' && row.ran && row.passed && engine.has(key(row)))
    .map(G => ({ slot: slotOf(G), round: G.round, G, E: engine.get(key(G)) }));
  const timed = joint.filter(({ G, E }) => G.timed && E.timed && G.agentSeconds > 0 && E.agentSeconds > 0);
  return { joint: joint.length, pairs: timed.map(pair => ({ ...pair, ratio: pair.G.agentSeconds / pair.E.agentSeconds })) };
}

// Engine trials more than twice their slot's median engine agent time, across every bank given.
export function markEngineTrials(banks) {
  const bySlot = new Map();
  for (const bank of banks) for (const row of bank.rows)
    if (row.side === 'E' && row.ran && row.agentSeconds != null) {
      if (!bySlot.has(slotOf(row))) bySlot.set(slotOf(row), []);
      bySlot.get(slotOf(row)).push({ bank: bank.name, row });
    }
  const marks = [];
  for (const [slot, trials] of bySlot) {
    const middle = median(trials.map(({ row }) => row.agentSeconds));
    for (const { bank, row } of trials) if (row.agentSeconds > 2 * middle)
      marks.push({ bank, slot, round: row.round, id: row.id, seconds: row.agentSeconds, slotMedian: middle, trials: trials.length });
  }
  return marks;
}

function errorRate(rows) {
  const counted = rows.filter(row => row.ran && row.calls != null && row.errors != null);
  const calls = sum(counted.map(row => row.calls)), errors = sum(counted.map(row => row.errors));
  return { trials: counted.length, missing: rows.filter(row => row.ran).length - counted.length, calls, errors,
    per100: divide(errors * 100, calls) };
}

function consequentialTreeRefusals(rows) {
  const arm = side => {
    const slots = rows.filter(row => row.side === side && row.consequentialTreeRefusals > 0)
      .map(row => ({ slot: slotOf(row), round: row.round, count: row.consequentialTreeRefusals }));
    return { count: sum(slots.map(slot => slot.count)), slots };
  };
  const G = arm('G'), E = arm('E');
  return { G, E, total: G.count + E.count };
}

const sumsRatio = (pairs, key) => divide(sum(pairs.map(pair => pair.G[key])), sum(pairs.map(pair => pair.E[key])));

export function summarize(banks, { slots } = {}) {
  if (!banks.length) throw Error('At least one bank is required');
  const marks = markEngineTrials(banks);
  const markedIds = new Set(marks.map(mark => `${mark.bank}\0${mark.id}`));
  const joints = banks.map(jointPairs);
  // The fixed set defaults to the slots that are a timed joint pair in every bank given, so its median compares
  // like with like across banks.
  const fixed = slots ?? [...new Set(joints[0].pairs.map(pair => pair.slot))]
    .filter(slot => joints.every(({ pairs }) => pairs.some(pair => pair.slot === slot))).sort();
  const results = banks.map((bank, i) => {
    const { joint, pairs } = joints[i];
    const kept = pairs.filter(pair => !markedIds.has(`${bank.name}\0${pair.E.id}`));
    const turned = pairs.filter(pair => pair.G.modelTurns != null && pair.E.modelTurns != null);
    const inFixed = pairs.filter(pair => fixed.includes(pair.slot));
    const arm = side => {
      const rows = bank.rows.filter(row => row.side === side), graded = rows.filter(row => row.ran);
      return { passed: graded.filter(row => row.passed).length, ran: graded.length,
        legacyPassed: graded.filter(row => row.legacyPassed ?? row.passed).length, ...errorRate(rows) };
    };
    return {
      bank: bank.name, build: bank.build, G: arm('G'), E: arm('E'), jointPasses: joint, untimedJointPasses: joint - pairs.length,
      pairs: pairs.map(({ slot, round, G, E, ratio }) => ({ slot, round, E: E.agentSeconds, G: G.agentSeconds, ratio,
        turnsE: E.modelTurns, turnsG: G.modelTurns, engineMarked: markedIds.has(`${bank.name}\0${E.id}`) })),
      medianRatio: median(pairs.map(pair => pair.ratio)),
      fixedSet: { slots: inFixed.map(pair => pair.slot), medianRatio: median(inFixed.map(pair => pair.ratio)) },
      sumsRatio: sumsRatio(pairs, 'agentSeconds'),
      rowSumsRatio: pairs.every(pair => pair.G.seconds != null && pair.E.seconds != null) ? sumsRatio(pairs, 'seconds') : null,
      withoutMarked: { dropped: pairs.length - kept.length, droppedSlots: pairs.filter(pair => !kept.includes(pair)).map(pair => pair.slot),
        sumsRatio: sumsRatio(kept, 'agentSeconds') },
      turns: { pairs: turned.length, G: sum(turned.map(pair => pair.G.modelTurns)), E: sum(turned.map(pair => pair.E.modelTurns)),
        ratio: sumsRatio(turned, 'modelTurns') },
      consequentialTreeRefusals: consequentialTreeRefusals(bank.rows),
    };
  });
  return { fixedSlots: fixed, fixedSlotsSource: slots ? 'given' : 'timed joint pair in every bank', marks, banks: results };
}

const show = (value, digits = 2) => Number.isFinite(value) ? value.toFixed(digits) : 'n/a';

const showRefusals = ({ count, slots }) => count === 0 ? '0' : `${count} (${slots.map(({ slot, round, count }) =>
  `${slot}${round !== 1 ? ` r${round}` : ''}: ${count}`).join(', ')})`;

export function summaryMarkdown(summary) {
  const lines = [`# Canary summary over ${summary.banks.length} bank(s)`, '',
    'Time is agent seconds (result.duration_ms). Ratios are Glide over engine (G/E). "Row s" is the harness row seconds the scoreboard sums.',
    `Fixed slot set (${summary.fixedSlotsSource}): ${summary.fixedSlots.length ? summary.fixedSlots.join(', ') : 'none'}.`, '',
    'Marked engine trials (over twice the slot median across these banks):',
    ...(summary.marks.length ? summary.marks.map(mark =>
      `- ${mark.bank} ${mark.slot}: ${show(mark.seconds, 1)} s, slot median ${show(mark.slotMedian, 1)} s over ${mark.trials} trials`) : ['- none'])];
  for (const bank of summary.banks) {
    const changed = bank.withoutMarked.dropped ? `${show(bank.withoutMarked.sumsRatio)} without ${bank.withoutMarked.droppedSlots.join(', ')}` : 'no marked pair';
    const refusals = bank.consequentialTreeRefusals;
    lines.push('', `## ${bank.bank}${bank.build ? ` (G ${bank.build.slice(0, 9)})` : ''}`, '',
      `Passed: Glide ${bank.G.passed}/${bank.G.ran}, engine ${bank.E.passed}/${bank.E.ran}. Joint passes ${bank.jointPasses}, timed ${bank.pairs.length}.`,
      `Legacy passed: Glide ${bank.G.legacyPassed}/${bank.G.ran}, engine ${bank.E.legacyPassed}/${bank.E.ran}.`, '',
      '| slot | E s | G s | G/E | E turns | G turns |', '|---|---|---|---|---|---|',
      ...bank.pairs.map(pair => `| ${pair.slot}${pair.round !== 1 ? ` r${pair.round}` : ''}${pair.engineMarked ? ' (E marked)' : ''} | ${show(pair.E, 1)} | ${show(pair.G, 1)} | ${show(pair.ratio)} | ${pair.turnsE ?? 'n/a'} | ${pair.turnsG ?? 'n/a'} |`), '',
      `- Median per-slot ratio: ${show(bank.medianRatio)} on all ${bank.pairs.length} pairs, ${show(bank.fixedSet.medianRatio)} on the fixed set (${bank.fixedSet.slots.length} pairs).`,
      `- Ratio of sums: ${show(bank.sumsRatio)} (row s ${show(bank.rowSumsRatio)}); ${changed}.`,
      `- Errors per 100 calls: Glide ${show(bank.G.per100, 1)} (${bank.G.errors}/${bank.G.calls}), engine ${show(bank.E.per100, 1)} (${bank.E.errors}/${bank.E.calls})${bank.G.missing + bank.E.missing ? `, ${bank.G.missing + bank.E.missing} trials without metrics` : ''}.`,
      `- Turn ratio: ${show(bank.turns.ratio)} (${bank.turns.G}/${bank.turns.E} model turns on ${bank.turns.pairs} pairs).`,
      `- Consequential-tree refusals recorded: Glide ${showRefusals(refusals.G)}, engine ${showRefusals(refusals.E)}. Total ${refusals.total}.`);
  }
  return lines.join('\n') + '\n';
}

export function main(argv) {
  const json = argv.includes('--json');
  const at = argv.indexOf('--slots');
  const slots = at >= 0 ? (argv[at + 1] ?? '').split(',').filter(Boolean) : undefined;
  if (at >= 0 && !slots.length) throw Error('--slots needs kind/task,...');
  const dirs = argv.filter((arg, i) => !arg.startsWith('--') && !(at >= 0 && i === at + 1));
  if (!dirs.length) throw Error('Usage: node bench/release-ab/v200/canary-summary.mjs <bank dir>... [--slots kind/task,...] [--json]');
  const summary = summarize(dirs.map(loadBank), { slots });
  return json ? JSON.stringify(summary, null, 2) + '\n' : summaryMarkdown(summary);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { process.stdout.write(main(process.argv.slice(2))); }
  catch (error) { console.error(`canary-summary: ${error.message}`); process.exitCode = 2; }
}
