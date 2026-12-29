// Shared fakes of the hand-stage-resume*.test.mjs files.
import { passingPhase, passingPacing, withPairedControls } from './stage-cost-evidence.mjs';
import { stageProbeFixture } from './stage-surface.mjs';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerTemp } from '../../scripts/temp-leftovers.mjs';
import { collectStageEvidence, runLiveStage } from '../../bench/hand/stage-live.mjs';
import { SIZES, stageVerdict } from '../../bench/hand/stage-cost.mjs';
import { stageIdentity, stageUnitOrder, writeStagePartial } from '../../bench/hand/stage-progress.mjs';

export const machine = { mac: 'offline-Mac', macOS: 'offline-OS', maximumHz: 120, machineId: 'offline-machine' };
export const identity = stageIdentity('a'.repeat(40), { kind: 'supplied pack', id: 'fixture', sha256: 'b'.repeat(64) }, machine);
export const options = { sizes: SIZES, identity };
export const order = stageUnitOrder(SIZES);
export const stops = [
  ['after behavior', 'round/1/baseline/quiet/before'],
  ['after round 1', 'round/2/baseline/quiet/before'],
  ['mid-round', 'round/1/phase/medium/changing'],
  ['mid-pacing', 'round/1/pacing/small/60/600/character/timestamps'],
  ['mid-H5', 'capture/front-sit'],
];

// These fakes use the real collector's checkpoint boundary, including failed recorder evidence.
export function harness({ stop, load = 2, held = false, disk } = {}) {
  const calls = [], snapshots = []; let current, closed = 0, substeps = 0, ticking = 0;
  const observe = () => ({ loadAverageMax: typeof load === 'function' ? load(current) : load, puddleWindowHeld: held });
  const perform = async value => {
    calls.push(current);
    if (current === stop) {
      substeps++;
      const error = Error(`offline stop at ${current}`);
      if (current.includes('/pacing/')) error.pacingEvidence = { ...value, ok: false, error: 'stream-stopped', frames: [{ hash: 'partial' }] };
      throw error;
    }
    return structuredClone(value);
  };
  return {
    calls, get snapshots() { return snapshots.map(value => JSON.parse(value)); }, get closed() { return closed; }, get substeps() { return substeps; },
    now: () => new Date(Date.UTC(2026, 0, 1) + ticking++).toISOString(),
    deps: {
      machine: async () => machine, behavior: () => perform({ placements: [{ seed: 17 }] }),
      baseline: surface => perform({ surface, id: current, activeS: 62, wsAvgPct: 1, wsPeakPct: 2 }),
      phase: (size, surface) => perform({ figures: { ...passingPhase(size, surface), id: current }, samples: [{ t: 1000 }],
        marks: { start: 1000 }, replay: { trace: [current] }, visibility: [{ valid: true }],
        dump: { installMs: [1], installsPerPlan: [1], planIDs: [current], unplannedInstalls: 0 } }),
      pacing: (size, hz, ms, metadata) => perform({ ...passingPacing(hz, ms, metadata), size }),
      capture: seat => perform({ seat, modes: { hidden: { samples: [{ seat, handLike: 0 }] }, visible: { samples: [{ seat, handLike: 25 }] } } }),
      qualification: () => perform(observe()), observeQualification: observe,
      checkpoint: async evidence => {
        snapshots.push(JSON.stringify(evidence));
        if (snapshots.length > 5) snapshots.splice(3, snapshots.length - 5);
        current = evidence.collection.inProgress?.id;
        if (disk) writeStagePartial(disk, evidence);
      },
      close: async () => { closed++; },
    },
  };
}
export const shape = evidence => {
  const copy = JSON.parse(JSON.stringify(evidence)); delete copy.collection; return copy;
};
export async function collect(h, opts = {}, collector = collectStageEvidence) {
  let timer;
  try {
    return await Promise.race([collector(h.deps, { ...options, now: h.now, ...opts }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error(
        `offline stage collection timed out after ${h.calls.length} calls, last unit: ${h.calls.at(-1)}`)), 120000); })]);
  } finally { clearTimeout(timer); }
}

let baseline;
export async function baselineEvidence() {
  baseline ??= collect(harness());
  return structuredClone(await baseline);
}
// Load only a private copy of the collector. Dependencies keep their real URLs; no live entry is called.
export async function brokenModule(t, mutation, module = 'stage-live.mjs') {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-stage-resume-variant-')));
  const url = new URL('../../bench/hand/' + module, import.meta.url), source = readFileSync(url, 'utf8');
  const mutated = mutation(source); assert.notEqual(mutated, source, 'variant seam must match');
  const imports = mutated.replace(/from '(\.\.?\/[^']+)'/g, (_, relative) => `from '${new URL(relative, url).href}'`)
    .replace(/import\('(\.\.?\/[^']+)'\)/g, (_, relative) => `import('${new URL(relative, url).href}')`);
  const file = join(dir, 'stage-live.mjs'); writeFileSync(file, imports);
  return import(pathToFileURL(file).href);
}

export const brokenCollector = async (t, mutation) => (await brokenModule(t, mutation)).collectStageEvidence;

export async function assertBehaviorLoad(collector = collectStageEvidence) {
  const dynamic = () => harness({ load: id => id === 'behavior' ? 14 : 2 });
  const full = dynamic(), expected = await collect(full, {}, collector);
  const first = dynamic(); first.deps.baseline = async () => { throw Error('after behavior'); };
  await assert.rejects(collect(first, {}, collector), /after behavior/);
  const next = harness(), actual = await collect(next, { resumeEvidence: first.snapshots.at(-1) }, collector);
  assert.equal(expected.runs[0].loadAverageMax, 14);
  assert.equal(actual.runs[0].loadAverageMax, 14);
  assert.equal(actual.runs[1].loadAverageMax, 2);
  assert.equal(stageVerdict(actual).runs[0].quiet, false);
  assert.equal(stageVerdict(expected).runs[0].quiet, false);
}
export function liveFake(t, { stop, load = id => id === 'behavior' ? 14 : 2, signalName, parentSignal,
  changed = {}, dirty = false, priorityError = false, held = false, earlyExit = false } = {}) {
  const out = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-stage-live-fake-')));
  const events = [], signals = new EventEmitter(), controller = new AbortController();
  const h = harness({ stop }), probe = stageProbeFixture(); let current, collectorOptions, exitCode;
  const runtime = {
    platform: 'darwin', createWork: () => registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-stage-work-fake-'))),
    signalTarget: signals, setExitCode: code => { exitCode = code; },
    isHeld: () => { events.push('hold'); return held; }, readLoad: () => typeof load === 'function' ? load(current) : load,
    createGuard: () => ({
      signal: controller.signal, abort: error => { events.push('abort'); controller.abort(error); },
      execute: async (file, args) => {
        events.push(args.includes('rev-parse') ? 'source' : args.includes('status') ? 'clean' : 'compile-helper');
        return { stdout: args.includes('rev-parse') ? changed.commit ?? identity.sourceCommit : args.includes('status') && dirty ? ' M fixture' : '' };
      },
      close: async () => { events.push('guard-close'); },
    }),
    startPriority: async () => {
      events.push('priority'); if (priorityError) throw Error('nice 0 required');
      return { close: async () => { events.push('priority-close'); } };
    },
    holdAwake: () => ({ ready: Promise.resolve(), ended: earlyExit,
      close: async () => { events.push('awake-close'); } }),
    prepareCharacter: () => { events.push('character'); return { identity: { ...identity.character, ...changed.character } }; },
    machineIdentity: async () => { events.push('machine-id'); return changed.machineId ?? machine.machineId; },
    buildBench: async () => { events.push('build'); return 'offline-binary'; }, moduleCache: () => out,
    makeHelper: () => async args => { events.push('recording'); return probe.helper(args); },
    openFixture: async () => { events.push('probe'); return { ready: { machine: { ...machine, ...changed.machine } },
      request: async () => probe.snapshot, close: async () => { events.push('probe-close'); } }; },
    collectEvidence: async (deps, opts) => {
      events.push('collect'); collectorOptions = opts;
      const fake = { ...h.deps, machine: deps.machine, roundStart: deps.roundStart,
        observeQualification: deps.observeQualification, finished: deps.finished,
        checkpoint: async evidence => {
          current = evidence.collection.inProgress?.id;
          await h.deps.checkpoint(evidence); await deps.checkpoint(evidence);
        } };
      for (const name of ['behavior', 'baseline', 'phase', 'pacing', 'capture', 'qualification']) fake[name] = async (...args) => {
        if (signalName && current?.includes('/phase/')) signals.emit(signalName);
        if (parentSignal && current?.includes('/phase/')) parentSignal.abort(Error('offline parent stopped'));
        const observed = await deps.qualification();
        if (name === 'qualification') return observed;
        const value = await h.deps[name](...args);
        return name === 'phase' ? withPairedControls(value) : value;
      };
      return collectStageEvidence(fake, { ...opts, now: h.now });
    },
  };
  return { out, h, events, signals, runtime, controller, probe,
    outputFiles: () => readdirSync(out),
    get exitCode() { return exitCode; }, get collectorOptions() { return collectorOptions; },
    run: (runner = runLiveStage, extra = {}) => runner({ ownerAway: true, size: 'all', out, ...extra }, {
      runtime, signal: parentSignal?.signal,
      acquireLock: async () => { events.push('lock'); return async () => { events.push('unlock'); }; },
    }) };
}
