#!/usr/bin/env node
// Offline replay of scored wall time and counterfactual tool timings. See --help.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainModule } from '../plugins/sleight/lib/main-module.mjs';
import { median } from './release-ab/v200/canary-summary.mjs';
import { timedTelemetry } from './release-ab/v200/scoreboard.mjs';
import { decomposeRun } from './predict-canary-trace.mjs';

export { decomposeRun };

const SCORED = [
  'native-haiku/textedit-edit', 'native-haiku/finder-rename', 'safari-haiku/shipping-link', 'firefox-haiku/handoff',
  'firefox-haiku/mdn', 'as3-safari/smoke-red', 'as3-firefox/smoke-red', 'as3-firefox/survey-p10', 'cc-haiku/cc-new-tab-safari',
];
const SLOTS = [...SCORED, 'safari-haiku/form-checkout', 'firefox-haiku/form-checkout'];
const TASKS = new Set(SLOTS.map(slot => slot.split('/')[1]));
const APPS = new Set(['firefox', 'safari', 'textedit', 'finder']);
const KINDS = new Set(['open', 'read.full', 'read.partial', 'read.other', 'read.post-input', 'reveal-click', 'click',
  'write', 'write.contact', 'input', 'save', 'close', 'save-close', 'wait', 'settle.busy-cap', 'settle.quiet', 'settle.cap',
  'settle.matching-captures', 'settle.skipped-budget', 'settle.skipped-surface', 'settle.window-changed',
  'settle.person-took-over', 'settle.person-active', 'settle.other']);
const RECOVERY = {
  open: /^(?:OPEN_ENVELOPE_BLOCKED(?::(?:start|return))?|OPEN_NOT_DONE|KEY_FOCUS_UNAVAILABLE)$/,
  'reveal-click': /^TARGET_CHANGED:coordinate-object$/,
  'write.contact': /^KEY_FOCUS_UNAVAILABLE:semantic-focus$/,
  close: /^IDENTITY_UNVERIFIED$/,
  'save-close': /^IDENTITY_UNVERIFIED$/,
};
const THRESHOLD = 0.85;
const sum = values => values.reduce((total, value) => total + value, 0);
const range = values => values.length ? [Math.min(...values), Math.max(...values)] : null;
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const jsonl = path => readFileSync(path, 'utf8').split('\n').flatMap((line, i) => {
  if (!line.trim()) return [];
  try { return [JSON.parse(line)]; }
  catch { throw Error(`${path}:${i + 1}: malformed JSONL`); }
});
const slotDir = (slot, arm) => `${slot.replace('/', '-')}-${arm}-r1`;
const isTimed = row => !row.skipped && !row.excluded && timedTelemetry(row) && row.seconds > 0;
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

// driver-probe.mjs reports model-free tool wall time except for the separately
// observed settle clock. Apply only matching fixture and successful samples.
const gprobeKey = {
  'firefox-open-mdn': 'firefox.open.mdn',
  'firefox-open-checkout': 'firefox.open.form-checkout',
  'firefox-read-mdn': 'firefox.read.full.mdn',
  'firefox-read-handoff': 'firefox.read.full.handoff',
  'firefox-read-checkout': 'firefox.read.full.form-checkout',
  'firefox-handoff-settle': 'firefox.settle.busy-cap.handoff',
  'firefox-survey-reveal': 'firefox.reveal-click.survey-p10',
  'safari-open-smoke-red': 'safari.open.smoke-red',
  'safari-open-shipping': 'safari.open.shipping-link',
  'safari-read-shipping': 'safari.read.full.shipping-link',
  'safari-checkout-write': 'safari.write.contact.form-checkout',
  'textedit-save-close': 'textedit.save-close.textedit-edit',
};

function driverProbe(input) {
  if (input.status !== 'complete' || input.cleanupConfirmed !== true) throw Error('gprobe1 report is incomplete');
  const mechanisms = Object.create(null);
  const seen = new Set();
  for (const { id, n, samples } of input.mechanisms) {
    const key = gprobeKey[id];
    if (!Object.hasOwn(gprobeKey, id) || seen.has(id) || !Number.isSafeInteger(n) || n < 1 ||
        !Array.isArray(samples) || samples.length > n) throw Error(`Invalid gprobe1 mechanism ${id}`);
    seen.add(id);
    const duration = id === 'firefox-handoff-settle' ? 'settleMs' : 'ms';
    const complete = samples.filter(sample => sample?.done === true &&
      Number.isFinite(sample[duration]) && sample[duration] >= 0);
    if (complete.length !== n) continue;
    const resolvedRefusals = [];
    if (id === 'firefox-survey-reveal' &&
        complete.every(sample => sample.firstHitExact === true || sample.retryUsed === true))
      resolvedRefusals.push('TARGET_CHANGED:coordinate-object');
    if (id.startsWith('safari-open-') && complete.every(sample => sample.d38CompletionList === true))
      resolvedRefusals.push('OPEN_ENVELOPE_BLOCKED:return');
    if (id === 'safari-checkout-write' &&
        complete.every(sample => sample.d39FocusAtWrite === true && sample.outcome === 'verified'))
      resolvedRefusals.push('KEY_FOCUS_UNAVAILABLE:semantic-focus');
    if (id === 'textedit-save-close' && complete.every(sample => sample.saved === true && sample.closeReported === true))
      resolvedRefusals.push('IDENTITY_UNVERIFIED');
    const wholeAction = ['firefox-survey-reveal', 'safari-checkout-write', 'textedit-save-close'].includes(id);
    const entry = { medianMs: median(complete.map(sample => sample[duration])), resolvedRefusals, wholeAction,
      ...(id === 'firefox-open-mdn' && { variant: 'mdn-418' }) };
    mechanisms[key] = entry;
    if (id === 'firefox-handoff-settle') {
      const quiet = complete.filter(sample => sample.busyCap === false);
      if (quiet.length) mechanisms['firefox.settle.quiet.handoff'] = { medianMs: median(quiet.map(sample => sample.settleMs)) };
    }
  }
  return mechanisms;
}

export function validateProbe(input) {
  if (!isObject(input)) throw Error('Probe must be a JSON object');
  const measured = Array.isArray(input?.mechanisms) ? driverProbe(input) : input?.mechanisms;
  if (!isObject(measured) || !Object.keys(measured).length)
    throw Error('Probe must contain usable mechanism medians');
  const mechanisms = new Map();
  for (const [key, entry] of Object.entries(measured)) {
    const [app, ...pieces] = key.split('.');
    if (TASKS.has(pieces.at(-1))) pieces.pop();
    const kind = pieces.join('.');
    if (!APPS.has(app) || !KINDS.has(kind)) throw Error(`Unknown probe mechanism ${key}`);
    if (!Number.isFinite(entry?.medianMs) || entry.medianMs < 0) throw Error(`${key}: invalid medianMs`);
    const resolved = entry.resolvedRefusals ?? [];
    if (!Array.isArray(resolved) || resolved.some(code => typeof code !== 'string' || !RECOVERY[kind]?.test(code)))
      throw Error(`${key}: invalid resolvedRefusals`);
    mechanisms.set(key, { medianMs: entry.medianMs, resolved: new Set(resolved),
      wholeAction: entry.wholeAction === true, variant: entry.variant });
  }
  return mechanisms;
}

const broadKey = key => key.slice(0, key.lastIndexOf('.'));
const probeFor = (probe, key) => probe?.get(key) ?? probe?.get(broadKey(key));
const kindOf = key => key.slice(key.indexOf('.') + 1, key.lastIndexOf('.'));
function measurePart(probe, part) {
  const measure = probeFor(probe, part.key);
  return !measure?.variant || measure.variant === part.variant ? measure : undefined;
}

export function predictRun(run, probe = new Map()) {
  const closeParts = run.calls.flatMap(call => call.parts.filter(part => !call.overlap && ['save', 'close'].includes(kindOf(part.key))));
  const combinedKey = closeParts.length === 2 && kindOf(closeParts[0].key) === 'save' && kindOf(closeParts[1].key) === 'close' &&
    closeParts[0].key.replace('.save.', '.save-close.');
  const combined = combinedKey && probeFor(probe, combinedKey);
  const removed = new Map();
  const resolved = new Set();
  for (const call of run.calls) {
    // Refuse credit where a second independent refusal also contributed to the follow-up.
    const mechanisms = new Set(call.refusals.map(row => row.mechanism));
    if (mechanisms.size !== 1) continue;
    for (const refusal of call.refusals) {
      const part = call.parts.find(part => part.key === refusal.mechanism);
      if (!part) continue;
      const measure = kindOf(part.key) === 'close' && combined || measurePart(probe, part);
      if (!measure?.resolved.has(refusal.signature) && !measure?.resolved.has(refusal.code)) continue;
      for (const recovery of refusal.recovery.filter(step => step.removable)) {
        if (!removed.has(recovery.call)) removed.set(recovery.call, recovery);
      }
      resolved.add(call.ordinal);
    }
  }
  const applied = Object.create(null);
  const toolMs = sum(run.calls.map(call => {
    const recovery = removed.get(call.ordinal);
    if (recovery?.role === 'diagnostic') return 0;
    const covered = new Map();
    if (!call.overlap) for (const part of call.parts) {
      if (part.action === undefined || recovery?.replace?.includes(kindOf(part.key))) continue;
      const measure = combined && closeParts.includes(part) ? combined : measurePart(probe, part);
      if (measure?.wholeAction) covered.set(part.action, part);
    }
    return sum(call.parts.map(part => {
      const kind = kindOf(part.key);
      if (recovery?.replace?.includes(kind)) return 0;
      if (covered.has(part.action) && covered.get(part.action) !== part) return 0;
      if (combined && closeParts.includes(part)) {
        applied[combinedKey] = 1;
        return kind === 'save' ? combined.medianMs : 0;
      }
      const replacement = call.overlap ? null : measurePart(probe, part);
      if (replacement) applied[part.key] = (applied[part.key] ?? 0) + 1;
      return replacement?.medianMs ?? part.ms;
    }));
  }));
  const removedModelTurns = [...removed.keys()].sort((a, b) => a - b);
  const removedModelMs = sum(removedModelTurns.map(ordinal => run.calls[ordinal - 1].modelMs));
  const modelMs = run.modelMs - removedModelMs;
  return { ms: run.edgesMs + modelMs + toolMs, modelMs, toolMs, removedModelMs, removedModelTurns, applied,
    resolvedCalls: [...resolved] };
}

export function summarizeRuns(runs) {
  return [...new Set(runs.map(run => run.slot))].map(slot => {
    const rounds = runs.filter(run => run.slot === slot);
    const passes = rounds.filter(run => run.passed);
    return { slot, medianMs: median(passes.map(run => run.ms)), actualMedianMs: median(passes.map(run => run.recordedMs)),
      bandMs: range(passes.map(run => run.ms)), allRoundBandMs: range(rounds.map(run => run.ms)),
      passed: passes.length, runs: rounds };
  });
}

function tracesAt(dir, slot) {
  const observations = join(dir, 'observations', 'tasks', slot.split('/')[1]);
  return existsSync(observations) ? readdirSync(observations).filter(name => /^trace-\d+\.jsonl$/.test(name))
    .sort().map(name => jsonl(join(observations, name))) : [];
}

function readGlideBank(bank, round) {
  return SLOTS.map(slot => {
    const dir = join(bank, slotDir(slot, 'G'));
    const receipt = json(join(dir, 'receipt.json'));
    if (receipt.side !== 'G' || `${receipt.kind}/${receipt.task}` !== slot || !isTimed(receipt) || typeof receipt.passed !== 'boolean')
      throw Error(`${dir}: expected a graded, timed Glide receipt`);
    const traces = tracesAt(dir, slot);
    if (!traces.length) throw Error(`${dir}: no native observation traces`);
    const run = decomposeRun(slot, receipt, jsonl(join(dir, 'transcript.jsonl')), traces);
    return { ...run, bank, round };
  });
}

function engineEvidence(slot, file) {
  const dir = dirname(file);
  const transcript = join(dir, 'transcript.jsonl');
  const phaseFile = join(dir, 'phases.json');
  if (!existsSync(transcript)) return { file, unavailable: 'missing transcript.jsonl' };
  const receipt = json(file);
  const phases = existsSync(phaseFile) ? json(phaseFile) : receipt.phases;
  try {
    return { file, ...decomposeRun(slot, { ...receipt, phases }, jsonl(transcript), tracesAt(dir, slot), { side: 'E' }) };
  } catch (error) {
    return { file, unavailable: error.message };
  }
}

export function engineMedians(roots) {
  const slots = new Map(SLOTS.map(slot => [slotDir(slot, 'E'), slot]));
  const banks = new Map();
  const seen = new Set();
  function walk(root) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const dir = join(root, entry.name);
      const slot = slots.get(entry.name);
      if (!slot) {
        if (!/-[EG]-r\d+(?:$|[.-])/.test(entry.name)) walk(dir);
        continue;
      }
      if (seen.has(dir)) continue;
      seen.add(dir);
      const file = ['receipt.json', 'slot.json'].map(name => join(dir, name)).find(existsSync);
      if (!file) continue;
      const row = json(file);
      if (row.side !== 'E' || `${row.kind}/${row.task}` !== slot) throw Error(`${file}: engine slot identity mismatch`);
      if (!banks.has(root)) banks.set(root, []);
      banks.get(root).push({ slot, passed: row.passed === true, timed: isTimed(row), seconds: row.seconds, file });
    }
  }
  for (const root of new Set(roots.map(root => realpathSync(root)))) walk(root);
  const trials = [...banks.values()].flat();
  const tasks = SLOTS.map(slot => {
    const rows = trials.filter(trial => trial.slot === slot);
    const passes = rows.filter(row => row.passed && row.timed);
    const times = passes.map(row => row.seconds * 1000);
    const sources = passes.map(row => row.file).sort();
    return { slot, medianMs: median(times), bandMs: range(times), passing: times.length,
      timed: rows.filter(row => row.timed).length, found: rows.length, sources,
      decompositions: sources.map(file => engineEvidence(slot, file)) };
  });
  const missing = tasks.filter(task => SCORED.includes(task.slot) && task.medianMs === null);
  if (missing.length) throw Error(`No timed engine pass for ${missing.map(task => task.slot).join(', ')}`);
  return { tasks, banks: [...banks].map(([bank, rows]) => ({ bank, found: rows.length,
    passing: rows.filter(row => row.passed && row.timed).length })).sort((a, b) => a.bank.localeCompare(b.bank)) };
}

export function nativeCoverage(runs, label) {
  const calls = runs.flatMap(run => run.calls ?? []);
  const matched = calls.filter(call => call.nativeMatched).length;
  const total = calls.length;
  const rate = total ? matched / total : 0;
  if (rate < 0.95) throw Error(`${label} transcript-to-native matches ${matched}/${total} (${(rate * 100).toFixed(1)}%), below 95%`);
  return { matched, total, rate };
}

export function matchCalibrationRecovery({ slot, code, step, path }, witnesses) {
  if (!slot || !code || !step || !path) return undefined;
  return witnesses.find(witness =>
    witness.slot === slot && witness.code === code && witness.step === step && witness.path === path);
}

function measuredCalibration(runs) {
  const observed = new Map();
  const witnesses = [];
  for (const run of runs) {
    for (const call of run.calls.filter(call => call.nativeMatched && !call.overlap)) {
      witnesses.push(...call.resolutions.map(witness => ({ ...witness, bank: run.bank })));
      if (!call.path || !call.toolMs) continue;
      const key = `${run.slot}:${call.path}`;
      if (!observed.has(key)) observed.set(key, []);
      observed.get(key).push(call.toolMs);
    }
  }
  return { witnesses, paths: new Map([...observed].map(([key, samples]) =>
    [key, { medianMs: median(samples), samples: samples.length }])) };
}

function calibrateRun(run, calibration) {
  const removed = new Map();
  const resolvedCalls = [];
  for (const call of run.calls) {
    if (call.overlap || call.refusals.length !== 1) continue;
    const [refusal] = call.refusals;
    const witness = matchCalibrationRecovery({ slot: run.slot, ...refusal }, calibration.witnesses);
    if (!witness || !refusal.recovery.some(step => step.removable)) continue;
    for (const step of refusal.recovery.filter(step => step.removable)) removed.set(step.call, step);
    resolvedCalls.push({ call: call.ordinal, witness });
  }
  const applied = Object.create(null);
  const keptMs = sum(run.calls.map(call => {
    const recovery = removed.get(call.ordinal);
    if (recovery?.role === 'diagnostic') return 0;
    if (recovery?.role === 'retry')
      return call.toolMs - sum(call.parts.filter(part => recovery.replace.includes(kindOf(part.key))).map(part => part.ms));
    const key = `${run.slot}:${call.path}`;
    const sample = !call.overlap && call.nativeMatched && calibration.paths.get(key);
    if (!sample) return call.toolMs;
    applied[key] = (applied[key] ?? 0) + 1;
    return sample.medianMs;
  }));
  const removedModelTurns = [...removed.keys()].sort((a, b) => a - b);
  const removedModelMs = sum(removedModelTurns.map(ordinal => run.calls[ordinal - 1].modelMs));
  const modelMs = run.modelMs - removedModelMs;
  return { ms: run.edgesMs + modelMs + keptMs, modelMs, toolMs: keptMs, removedModelMs, removedModelTurns, applied, resolvedCalls };
}

// Use the same central run(s) for the sum and its components. Independent
// component medians can imply an error larger or smaller than the wall miss.
function wallMedianParts(runs, wall) {
  const passes = runs.filter(run => run.passed).sort((a, b) => a[wall] - b[wall]);
  if (!passes.length) return null;
  const central = passes.slice(Math.floor((passes.length - 1) / 2), Math.floor(passes.length / 2) + 1);
  const mean = value => sum(central.map(value)) / central.length;
  return {
    toolMs: mean(run => run.toolMs), modelMs: mean(run => run.modelMs), edgesMs: mean(run => run.edgesMs),
    receiptDeltaMs: mean(run => run[wall] - run.toolMs - run.modelMs - run.edgesMs),
    rounds: central.map(run => run.round),
    calls: mean(run => run.calls.length), turns: mean(run => run.turns),
  };
}

function dataset(banks) {
  if (banks.length !== 3) throw Error('Provide exactly three Glide round banks');
  const paths = banks.map(bank => realpathSync(bank));
  if (new Set(paths).size !== 3) throw Error('Glide round banks must be distinct');
  return paths.flatMap((bank, index) => readGlideBank(bank, index + 1));
}

function outputFor(runs, engine, probe, target) {
  const calibration = target && measuredCalibration(target);
  const tasks = summarizeRuns(runs.map(run => ({ ...run, ...(calibration ? calibrateRun(run, calibration) : predictRun(run, probe)) })));
  if (tasks.some(task => task.medianMs === null)) throw Error('Every measured task needs at least one passing Glide round');
  const scored = tasks.filter(task => SCORED.includes(task.slot));
  const engineMs = sum(engine.tasks.filter(task => SCORED.includes(task.slot)).map(task => task.medianMs));
  const predictedMs = sum(scored.map(task => task.medianMs));
  const comparison = target ? summarizeRuns(target.map(run => ({ ...run, ms: run.recordedMs }))) : tasks;
  for (const [i, task] of tasks.entries()) {
    task.targetMedianMs = comparison[i].actualMedianMs;
    if (!task.targetMedianMs) throw Error(`No measured comparison pass for ${task.slot}`);
    task.errorPercent = (task.medianMs / task.targetMedianMs - 1) * 100;
    if (target) {
      const predicted = wallMedianParts(task.runs, 'ms');
      const actual = wallMedianParts(comparison[i].runs, 'recordedMs');
      const error = Object.fromEntries(['toolMs', 'modelMs', 'edgesMs', 'receiptDeltaMs']
        .map(key => [key, predicted[key] - actual[key]]));
      task.calibration = { predicted, actual, error };
    }
  }
  const ratio = predictedMs / engineMs;
  const applied = new Map();
  for (const task of tasks) for (const run of task.runs) for (const [key, count] of Object.entries(run.applied))
    applied.set(key, (applied.get(key) ?? 0) + count);
  if (probe && !applied.size) throw Error('Probe contains no measured mechanism that matches the recorded paths');
  const mode = target ? 'calibration' : probe ? 'probe' : 'replay';
  const coverage = {
    glide: nativeCoverage(runs, 'Glide'),
    ...(target && { calibrationTarget: nativeCoverage(target, 'Calibration target') }),
    engine: nativeCoverage(engine.tasks.flatMap(task => task.decompositions), 'Engine'),
  };
  return { mode, tasks, engine, coverage, applied: Object.fromEntries(applied),
    ...(calibration && { calibration: { paths: Object.fromEntries(calibration.paths), witnesses: calibration.witnesses } }),
    overall: { predictedMs, engineMs, ratio, threshold: THRESHOLD,
    meetsThreshold: probe && !target ? ratio <= THRESHOLD : null } };
}

const seconds = ms => ms === null ? '—' : (ms / 1000).toFixed(3);
const band = bounds => bounds ? bounds.map(seconds).join('–') : '—';
function markdown(summary) {
  const { mode, tasks, engine, overall, applied, coverage } = summary;
  const delta = mode === 'probe' ? 'Change from recorded' : 'Error';
  return [
    `| Task | Passes | Predicted s | Pass band s | All-round band s | Recorded s | ${delta} | Engine median s | Engine passes/timed/found |`,
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...tasks.map((task, i) => {
      const row = engine.tasks[i];
      return `| ${task.slot} | ${task.passed}/3 | ${seconds(task.medianMs)} | ${band(task.bandMs)} | ${band(task.allRoundBandMs)} | ${seconds(task.targetMedianMs)} | ${task.errorPercent.toFixed(2)}% | ${seconds(row.medianMs)} | ${row.passing}/${row.timed}/${row.found} |`;
    }),
    '',
    `Nine tasks: ${seconds(overall.predictedMs)} s / ${seconds(overall.engineMs)} s = ${overall.ratio.toFixed(4)}x.`,
    ...(mode !== 'calibration' ? [] : [
      '', '| Task | Tool error s | Inter-call model error s | Edge error s | Receipt delta s |',
      '|---|---:|---:|---:|---:|',
      ...tasks.map(({ slot, calibration: { error } }) =>
        `| ${slot} | ${[error.toolMs, error.modelMs, error.edgesMs, error.receiptDeltaMs].map(seconds).join(' | ')} |`),
    ]),
    ...(overall.meetsThreshold === null ? [] : [`Probe prediction ${overall.meetsThreshold ? 'meets' : 'exceeds'} ${overall.threshold}x.`]),
    ...(Object.keys(applied).length ? [`${mode === 'calibration' ? 'Path' : 'Mechanism'} substitutions across all rounds: ${sum(Object.values(applied))}.`] : []),
    ...Object.entries(coverage).map(([name, row]) =>
      `${name} transcript-to-native matches: ${row.matched}/${row.total} (${(row.rate * 100).toFixed(1)}%).`),
    '', 'Engine banks (timed passes / recorded slots):',
    ...engine.banks.map(row => `- ${row.bank} (${row.passing}/${row.found})`),
  ].join('\n') + '\n';
}

const HELP = `Usage: node bench/predict-canary.mjs --glide BANK (three times) --engine-root DIR [--engine-root DIR ...]
  [--probe FILE | --calibrate BANK --calibrate BANK --calibrate BANK | --self-check] [--json]

Reads recorded receipts, transcripts and native observations and writes to stdout.
--calibrate matches recorded call paths against the three target banks.
--self-check exits 1 if any replay median differs from its scored median by over 2%.
--probe exits 1 when the prediction exceeds the 0.85x canary threshold.
--json includes per-call phase and refusal/recovery evidence, agent edges and exact engine sources.

Accepts a completed gprobe1 report or normalized probe JSON:
{"mechanisms":{"firefox.open.mdn":{"medianMs":1300},
  "firefox.reveal-click.survey-p10":{"medianMs":400,"resolvedRefusals":["TARGET_CHANGED:coordinate-object"]}}}
Keys are APP.MECHANISM.TASK or APP.MECHANISM for an app-wide measurement. Durations are milliseconds.
`;

function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    glide: { type: 'string', multiple: true }, 'engine-root': { type: 'string', multiple: true },
    calibrate: { type: 'string', multiple: true }, probe: { type: 'string' },
    'self-check': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) { process.stdout.write(HELP); return; }
  if (!values['engine-root']?.length || [values.probe !== undefined, values.calibrate, values['self-check']].filter(Boolean).length > 1)
    throw Error(HELP);
  const measured = values.probe !== undefined ? json(values.probe) : undefined;
  const probe = values.probe !== undefined ? validateProbe(measured) : null;
  const glide = dataset(values.glide ?? []);
  const target = values.calibrate && dataset(values.calibrate);
  if (target && target.some(run => glide.some(old => old.bank === run.bank))) throw Error('Calibration banks must be independent of the old banks');
  const result = outputFor(glide, engineMedians(values['engine-root']), probe, target);
  if (measured) result.probe = measured;
  process.stdout.write(values.json ? JSON.stringify(result, null, 2) + '\n' : markdown(result));
  if (result.overall.meetsThreshold === false ||
      values['self-check'] && result.tasks.some(task => Math.abs(task.errorPercent) > 2)) process.exitCode = 1;
}

if (isMainModule(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`predict-canary: ${error.message}\n`); process.exitCode = 2; }
}
