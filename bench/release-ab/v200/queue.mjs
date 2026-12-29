#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canaryVerdict, reachableAdmission, scoreboardMarkdown } from './scoreboard.mjs';
import { loadBank, summarize, summaryMarkdown } from './canary-summary.mjs';
import { BASELINE, BASELINE_TAG, LINE_BASE, ENGINE_GROUPS, GROUPS, PLAIN_GROUPS, SUITE, cloudTasks, plan, score, summary, markdown, scoringFile } from './plan.mjs';
import { ROOT, childEnv, childFlags, execute, git, hostAppsRunning, invocation, preflight, readEngine, sha } from './runner.mjs';
import { exclusionCap } from '../v150/exclusions.mjs';
import { worktreePath } from '../paths.mjs';
import { alive } from '../../live-jobs/spool.mjs';
import { appFor, nativeApps, saveSlot, sweepStop } from './slot.mjs';
import { privateCoverReason } from './cover.mjs';
import { smokeLogins } from '../readiness.mjs';
import { homedir, tmpdir } from 'node:os';
import { CLOUD_CAP, CLOUD_LIMITS, allowCloudCall, claimCloudCall, cloudCLI, redactCloud, takeCloudKey } from '../../cloud-slot.mjs';
import { setupCloud } from '../../cloud-setup.mjs';
import { assertLogin } from '../../preflight.mjs';
import { accountProblem, agentTimeout, fastMarkdown, fastSummary, look, pauseReason, printFast, probes, screen } from './fastbench.mjs';

export function parseArgs(argv, smoke = false) {
  const options = { smoke, dryRun: false, candidateRoot: ROOT };
  const names = { '--auth': 'auth', '--claude-bin': 'claudeBin', '--claude-version': 'claudeVersion', '--bank': 'bank', '--out': 'out', '--candidate-root': 'candidateRoot', '--baseline-root': 'baselineRoot',
    '--owner-away-file': 'ownerAwayFile', '--exclude': 'exclude', '--skip': 'skip', '--reason': 'reason', '--rerun-group': 'rerunGroup', '--cleared': 'cleared',
    '--harness-changed': 'harnessChanged', '--previous-canary': 'previousCanary', '--conformance': 'conformance',
    '--stop-at': 'stopAt', '--group': 'smokeGroup' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--fast') options.fast = true;
    else if (arg === '--cloud') options.cloud = true;
    else if (arg === '--untimed') {
      if (!smoke) throw Error('--untimed is smoke-only');
      options.untimed = true;
    }
    else if (arg === '--paired' || arg === '--canary') {
      if (!smoke) throw Error(`${arg} is smoke-only`);
      options.paired = true;
      if (arg === '--canary') options.canary = true;
    }
    else if (arg === '--resume') options.resume = true;
    else if (names[arg]) {
      const value = argv[++i];
      if (arg === '--skip' || arg === '--reason' && options.skips?.some(entry => entry.reason === undefined)) {
        if (!value || value.startsWith('--')) throw Error(`Invalid ${arg}`);
        if (arg === '--skip') (options.skips ??= []).push({ target: value });
        else for (const entry of options.skips) entry.reason ??= value;
        continue;
      }
      if (!value || value.startsWith('--') || options[names[arg]] !== undefined && !['candidateRoot', 'baselineRoot'].includes(names[arg]))
        throw Error(`Invalid ${arg}`);
      options[names[arg]] = value;
    } else throw Error(`Unknown argument ${arg}`);
  }
  if (options.fast && (!smoke || !options.baselineRoot || options.untimed || options.skips || options.harnessChanged))
    throw Error('--fast requires a fixed timed smoke with --baseline-root and no skips');
  if (options.cloud) {
    if (!smoke || options.auth !== 'api-env' || options.untimed || options.paired || options.resume || options.skips ||
        options.candidateRoot !== ROOT) throw Error('Cloud requires a fresh Glide smoke with --auth api-env');
    Object.assign(options, cloudCLI(options.claudeBin, options.claudeVersion));
  } else if (options.auth || options.claudeBin || options.claudeVersion) throw Error('Cloud options require --cloud');
  if (!options.ownerAwayFile) throw Error('--owner-away-file is required (also with --dry-run)');
  if (options.previousCanary && !options.canary) throw Error('--previous-canary requires --canary');
  if (options.canary && options.skips?.length) throw Error('--canary retries harness losses automatically');
  if (options.conformance && !options.paired) throw Error('--conformance requires --paired or --canary');
  if (options.paired && options.untimed) throw Error('--paired is a timing result; drop --untimed');
  if (options.paired && process.env.SLEIGHT_GLIDE_VERIFY_AFTER === '1') options.verifyAfter = true;
  if (!smoke && !/^validation-200[a-zA-Z0-9_-]{1,60}$/.test(options.bank ?? '')) throw Error('Use --bank validation-200NAME');
  if (smoke && !options.out) throw Error('Smoke requires --out DIR');
  if (options.smokeGroup && (!options.paired || options.canary || !PLAIN_GROUPS.includes(options.smokeGroup)))
    throw Error(`--group takes a --paired smoke of ${PLAIN_GROUPS.join(' or ')}`);
  validateSkips(options.skips, plan(options), smoke);
  if (options.skips?.length && (options.exclude || options.rerunGroup)) throw Error('Choose --skip or bank repair');
  if (options.exclude && options.rerunGroup) throw Error('Choose --exclude or --rerun-group');
  if ((options.exclude || options.rerunGroup) && (!options.reason?.trim() || options.dryRun || smoke)) throw Error('Bank repair requires --reason TEXT');
  if (options.reason && !options.exclude && !options.rerunGroup) throw Error('--reason needs a bank repair');
  if (options.harnessChanged !== undefined && !options.harnessChanged.trim()) throw Error('--harness-changed needs a reason');
  // ab20: the bank pauses for another project's window. No slot starts at or after this time; --resume continues.
  if (options.stopAt !== undefined && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z$/.test(options.stopAt)) throw Error('Use --stop-at YYYY-MM-DDTHH:MMZ');
  if (options.exclude) {
    const [kind, task, extra] = options.exclude.split('/');
    if (extra || !SUITE[kind]?.includes(task)) throw Error('Use --exclude GROUP/TASK');
  }
  if (options.rerunGroup && options.rerunGroup.split(',').some(kind => !GROUPS.includes(kind))) throw Error('Unknown rerun group');
  options.baselineRoot ??= smoke ? ROOT : worktreePath('a160h');
  for (const key of ['candidateRoot', 'baselineRoot', 'ownerAwayFile']) options[key] = resolve(options[key]);
  options.out = resolve(options.out ?? worktreePath('race-1017', options.bank));
  return options;
}
function validateSkips(skips = [], scheduled, smoke) {
  if (!Array.isArray(skips)) throw Error('Invalid harness skips');
  if (skips.length && !smoke) throw Error('--skip is smoke-only');
  const seen = new Set();
  for (const entry of skips) {
    if (!scheduled.some(row => `${row.kind}/${row.task}` === entry.target)) throw Error('Use --skip GROUP/TASK from the smoke plan');
    if (typeof entry.reason !== 'string' || !entry.reason.trim()) throw Error('--skip requires --reason TEXT');
    if (seen.has(entry.target)) throw Error(`Duplicate --skip ${entry.target}`);
    seen.add(entry.target);
  }
}
export function printPlan(options, print = console.log, logins) {
  const rows = plan(options);
  if (options.smoke && !options.fast) print(options.canary ? '# GX1 Glide canary' : '# E5 Glide release smoke');
  if (options.fast) printFast(print);
  else if (options.smoke) print(options.paired
    ? '# Paired smoke: E runtime=engine and G runtime=own on the same build, one round each, order alternating by slot.'
    : '# G runtime=own (explicit smoke selection; serving receipt required).');
  else {
    print(`# Release 200 bank, baseline ${BASELINE_TAG} ${BASELINE.slice(0, 9)}`);
    print('# A runtime=engine, E runtime=engine, G runtime=own (SLEIGHT_RUNTIME unset; serving receipt required).');
    print('# Baseline A runs on Chrome groups only; native slots alternate EG and GE.');
    print('# ChatGPT engine version/build read and pinned at bank creation; checked before and after each attempt.');
  }
  if (options.untimed) print('# Untimed smoke: not a timing result. Admission skips its load reading; each slot still records load.');
  for (const row of rows) {
    const root = row.side === 'A' ? options.baselineRoot : options.candidateRoot;
    const call = invocation(row, root, join(options.out, row.id), options);
    const skip = options.skips?.find(entry => entry.target === `${row.kind}/${row.task}`);
    print(JSON.stringify({ ...row, root, command: [call.command, ...call.args],
      login: logins?.get(row.id),
      ...(skip ? { skipped: true, status: `skipped (harness): ${skip.reason}` } : {}) }));
  }
  if (options.cloud) {
    print('# 9 G slots, --auth api-env via ANTHROPIC_API_KEY, Claude Code 2.1.352, no engine. HTTP(S) proxy with local bypass.');
    print('# Fresh config per slot, load < 3.5 within 120s, $0.50 VM cap. No live actions performed.');
    return rows;
  }
  if (options.fast) return rows;
  const minutes = options.canary ? 30 : options.smoke ? 55 : rows.length * .94;
  print(`# ${rows.length} trials; expected duration ${minutes.toFixed(1)} min (${(minutes / 60).toFixed(2)} h), ` +
    'planning estimate; isolated-slot setup, holds and retries can add time; no live actions performed.');
  if (options.canary) {
    print(`# Previous canary: ${options.previousCanary ?? 'none (baseline)'}.`);
    print(`# Offline conformance report: ${options.conformance ?? 'none'}.`);
  }
  if (options.smoke) print('# One round per slot. Use --resume to keep completed slots and retry the stopped slot.');
  else {
    print('# First native E/G cycle (118 trials) is the checkpoint; Chrome runs last. Resume keeps completed slots and retries the stopped slot.');
    print('# One E/G top-up to 5 runs on the two groups with the largest G-over-E gap, then final.');
  }
  print('# AS-3 on every side: SLEIGHT_BROWSER_CORE unset, AS3_WINDOW_PROMPT unset (1.6.0 flags).');
  print('# Each slot is classed; cancel and runner death resume without --cleared. Identity changes need explicit clearance.');
  return rows;
}
const json = file => JSON.parse(readFileSync(file, 'utf8'));
export function atomic(file, value) {
  writeFileSync(file + '.tmp', JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); renameSync(file + '.tmp', file);
}
export function safeOutput(out) {
  for (let dir = out; dir !== dirname(dir); dir = dirname(dir)) {
    try {
      if (lstatSync(dir).isSymbolicLink()) {
        let canonical;
        try { canonical = join(realpathSync(dir), relative(dir, out)); } catch {}
        throw Error('OUTPUT_SYMLINK' + (canonical ? `: use ${canonical}` : ''));
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
export function candidateRuntime(root) {
  const url = pathToFileURL(join(root, 'plugins/sleight/lib/runtime-choice.mjs')).href;
  return execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { selectRuntime } from ${JSON.stringify(url)}; process.stdout.write(selectRuntime({}));`], {
    encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
  }).trim();
}
// Pin the code we actually load, including the serving verifier and its dependencies.
export function harnessSources(entries, sources = {}) {
  for (const file of entries) {
    const url = new URL(file, import.meta.url), path = fileURLToPath(url);
    if (sources[path]) continue;
    const source = readFileSync(url, 'utf8'); sources[path] = sha(source);
    const imports = [...source.matchAll(/(?:from\s*|import\s*)['"](\.[^'"]+\.mjs)['"]/g)].map(m => new URL(m[1], url).href);
    harnessSources(imports, sources);
  }
  return sources;
}
export function identity(options, { readGit = git, readRuntime = candidateRuntime } = {}) {
  const roots = options.fast ? { A: options.baselineRoot, G: options.candidateRoot }
    : options.smoke ? options.paired ? { E: options.candidateRoot, G: options.candidateRoot } : { G: options.candidateRoot }
    : { A: options.baselineRoot, E: options.candidateRoot, G: options.candidateRoot };
  const builds = {}, hashes = {}, products = {};
  for (const [side, root] of Object.entries(roots)) {
    if (readGit(root, 'status', '--porcelain', '--untracked-files=normal')) throw Error(`CLEAN_COMMIT_REQUIRED: ${side}`);
    builds[side] = readGit(root, 'rev-parse', 'HEAD');
    products[side] = readGit(root, 'rev-parse', 'HEAD:plugins');
    hashes[side] = Object.fromEntries(['bench/run.mjs', 'bench/fowl/real-gate.mjs', 'bench/fowl/real-gate-setup.mjs',
      'bench/fowl/rounds.sh'].map(file => [file, sha(readFileSync(join(root, file)))]));
    for (const tree of ['bench', 'scripts']) hashes[side][tree] = readGit(root, 'rev-parse', `HEAD:${tree}`);
  }
  if (!options.smoke) {
    const a = options.baselineRoot, c = builds.G;
    if (readGit(a, 'rev-parse', 'HEAD:plugins') !== readGit(a, 'rev-parse', `${BASELINE}:plugins`)) throw Error(`BASELINE_MUST_BE_${BASELINE_TAG}`);
    if (readGit(a, 'diff', '--name-only', 'HEAD', c, '--', '.', ':!plugins')) throw Error('A_CANDIDATE_HARNESS_DIFFERS');
    readGit(options.candidateRoot, 'merge-base', '--is-ancestor', LINE_BASE, c);
    if (readRuntime(options.candidateRoot) !== 'own') throw Error('CANDIDATE_DEFAULT_MUST_BE_GLIDE');
  }
  const files = ['plan.mjs', 'queue.mjs', 'runner.mjs', 'instrument.mjs', '../tripwire.json'];
  // The bank already pins these entire trees. Keep each blob digest too, so a
  // shell, fixture or data-file edit is as visible as an imported scorer edit.
  const sources = {};
  const index = readGit(options.candidateRoot, 'ls-tree', '-r', 'HEAD', '--', 'bench', 'scripts');
  for (const line of index.split('\n').filter(Boolean)) {
    const entry = /^\d+ blob ([a-f0-9]{40,64})\t(.+)$/.exec(line);
    if (!entry) throw Error('HARNESS_SOURCE_INDEX_INVALID');
    sources[entry[2]] = `git-blob:${entry[1]}`;
  }
  // Loaded code is hashed from bytes, including dependencies outside those trees.
  Object.assign(sources, Object.fromEntries(Object.entries(harnessSources(files)).map(([path, hash]) => [relative(ROOT, path), hash])));
  const harnessHash = sha(JSON.stringify({ sources, hashes }));
  return { schema: 'sleight.release-200/2', smoke: options.smoke,
    ...(options.canary ? { canary: true, canaryScheduleHash: sha(JSON.stringify(plan({ ...options, verifyAfter: false }))) } : {}),
    ...(options.untimed ? { untimed: true } : {}), roots, builds, products, hashes, harnessHash, sources,
    scheduleHash: sha(JSON.stringify(plan(options))), baseline: options.smoke ? null : BASELINE_TAG, baselineCommit: options.smoke ? null : BASELINE };
}
export function lockOut(out) {
  const file = join(out, '.queue-owner');
  try { writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = json(file);
    if (alive(owner.pid)) throw Error(`QUEUE_OWNER_RETAINED: ${file}; collect the previous runner (alive or unverified)`);
    renameSync(file, file + `.dead-${Date.now()}-${randomUUID()}`);
    writeFileSync(file, JSON.stringify({ pid: process.pid, recovered: owner, at: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 });
  }
  return () => rmSync(file);
}
function materialize(state, scheduled) {
  return scheduled.flatMap(row => {
    const exclusion = [...state.exclusions, ...(state.autoExclusions ?? [])].find(e => e.kind === row.kind && e.task === row.task);
    const skip = harnessSkip(state, row);
    return exclusion ? [{ ...row, class: 'harness-skip', excluded: true, outsideSelection: state.exclusions.includes(exclusion),
      reason: exclusion.reason, fromStep: exclusion.fromStep }]
      : state.completed[row.id] ? [state.completed[row.id]]
      : skip ? [{ ...row, class: 'harness-skip', skipped: true, reason: skip.reason, outsideSelection: skip.outsideSelection === true,
        status: `skipped (harness): ${skip.reason}` }] : [];
  });
}
export function writeReport(out, state, scheduled, stopped, verdict, { progress = false } = {}) {
  const report = summary(materialize(state, scheduled), scheduled, stopped ?? state.stop?.cause, verdict,
    { paired: state.paired, conformance: state.conformance });
  const trials = Object.values(state.completed), byHash = new Map(), flags = new Map(), historical = new Map();
  for (const event of state.history) for (const row of event.type === 'rerun' ? event.rows : []) {
    const hash = row.harnessHash ?? 'unrecorded';
    if (!historical.has(hash)) historical.set(hash, []);
    historical.get(hash).push(row.id);
  }
  for (const row of trials) {
    const hash = row.harnessHash ?? 'unrecorded';
    if (!byHash.has(hash)) byHash.set(hash, []);
    byHash.get(hash).push(row.id);
    flags.set(`${row.side}/${row.kind}`, { side: row.side, kind: row.kind, ...row.flags });
  }
  Object.assign(report, { untimed: !!state.untimed, timingResult: !state.untimed,
    identity: state.identity, enginePin: state.enginePin, glidePreparation: state.glidePreparation ?? null,
    exclusions: [...state.exclusions, ...(state.autoExclusions ?? [])], skips: state.skips ?? [], history: state.history, engineHistory: state.engineHistory ?? [], stop: state.stop ?? null,
    harnessTrials: [...new Set([...byHash.keys(), ...historical.keys()])].map(hash =>
      ({ hash, trials: byHash.get(hash) ?? [], historicalTrials: historical.get(hash) ?? [] })), flags: [...flags.values()] });
  if (state.canary) {
    report.canary = true;
    const stamps = Object.values(state.slotAttempts).flatMap(attempts => attempts.map(row => Date.parse(row.at)));
    report.canaryElapsedSeconds = stamps.length ? (Math.max(...stamps) - Date.parse(state.createdAt)) / 1000 : null;
    report.previousCanaryBuild = state.previousCanary?.identity?.builds?.G ?? null;
    report.canaryVerdict = canaryVerdict(report, state.previousCanary);
  }
  report.classes = Object.fromEntries(['pass', 'glide-fail', 'harness-skip', 'indeterminate'].map(kind =>
    [kind, report.rows.filter(row => (row.class ?? (typeof row.passed === 'boolean' ? row.passed ? 'pass' : 'glide-fail' : null)) === kind).length]));
  const uncertain = report.rows.filter(row => !row.outsideSelection &&
    ['harness-skip', 'indeterminate'].includes(row.class)).length;
  const classLine = Object.entries(report.classes).map(([kind, count]) => `${count} ${kind}`).join(', ') + '.';
  const coverReason = row => {
    const source = row.excluded && row.reason?.startsWith('twice skipped: ') ? state.completed[row.fromStep] : row;
    const cover = source?.verdict?.cover;
    if (!cover) return undefined;
    let title;
    if (source.verdict.rule === 3 && /^[a-zA-Z0-9_-]+$/.test(source.id)) {
      try {
        const titles = json(join(out, source.id, 'cover-summary.json'));
        const candidate = titles[source.facts.startCover ? 'startCover' : 'alertCover'];
        if (typeof candidate === 'string') title = candidate;
      } catch {}
    }
    return privateCoverReason(cover, title);
  };
  if (state.total_cost_usd !== undefined) report.total_cost_usd = state.pendingCloudDebit ? null : state.total_cost_usd;
  if (state.fast) report.fast = { ...fastSummary(report.rows, cloudTasks, state.earlyStop),
    preflight: state.preflight, preparations: state.preparations };
  atomic(join(out, 'summary.json'), report);
  let canarySummary = '';
  if (report.canary && !progress) {
    try {
      canarySummary = '\n' + summaryMarkdown(summarize([loadBank(out)]));
    } catch (error) {
      canarySummary = `\nCanary summary failed: ${error.message.replace(/[\r\n\u2028\u2029]+/g, ' ')}\n`;
    }
  }
  writeFileSync(join(out, 'summary.md'), (report.fast ? fastMarkdown(report) : '') +
    (uncertain > report.selection.total * .1 ? `Skips plus indeterminates exceed 10%: ${uncertain} of ${report.selection.total}.\n` : '') +
    classLine + '\n' + markdown(report, { coverReason }) + canarySummary, { mode: 0o600 });
  return report;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const excluded = (state, row) => [...state.exclusions, ...(state.autoExclusions ?? [])].some(e => e.kind === row.kind && e.task === row.task);
const harnessSkip = (state, row) => state.skips?.find(entry => entry.target === `${row.kind}/${row.task}`);
const nextRow = (state, scheduled) => scheduled.find(row => !state.completed[row.id] && !excluded(state, row) && !harnessSkip(state, row));

function recordSkips(state, scheduled, options, existing) {
  validateSkips(state.skips, scheduled, options.smoke);
  for (const entry of state.skips ?? []) {
    if (!same(state.history.find(event => event.type === 'harness-skip' && event.target === entry.target),
      { type: 'harness-skip', ...entry })) throw Error('SKIP_HISTORY_INVALID');
  }
  for (const entry of options.skips ?? []) {
    const previous = state.skips?.find(saved => saved.target === entry.target);
    if (previous && previous.reason !== entry.reason) throw Error(`SKIP_REASON_CHANGED: ${entry.target}`);
  }
  for (const entry of options.skips ?? []) {
    if (state.skips?.some(saved => saved.target === entry.target)) continue;
    // The night planners encode the complement of their initial selection as
    // --skip pairs. A later skip cannot remove a selected task on resume.
    const saved = { ...entry, outsideSelection: !existing, at: new Date().toISOString() };
    (state.skips ??= []).push(saved);
    state.history.push({ type: 'harness-skip', ...saved });
  }
}

export function reconcileIdentity(state, current, options) {
  if (same(state.identity, current)) return false;
  const old = state.identity;
  if (!same(old.roots, current.roots) || old.scheduleHash !== current.scheduleHash || !!old.untimed !== !!current.untimed)
    throw Error('BANK_IDENTITY_CHANGED');
  const productChanged = !same(old.products, current.products);
  if (productChanged && !options.rerunGroup) throw Error('PRODUCT_CHANGED: trace and fix, then --rerun-group with --reason');
  const changed = old.harnessHash !== current.harnessHash;
  if (changed && !options.harnessChanged?.trim()) throw Error('HARNESS_CHANGED: resume with --harness-changed "reason"');
  const at = new Date().toISOString();
  const changedFiles = [...new Set([...Object.keys(old.sources ?? {}), ...Object.keys(current.sources ?? {})])]
    .filter(file => old.sources?.[file] !== current.sources?.[file])
    .sort((a, b) => Number(scoringFile(b)) - Number(scoringFile(a)) || a.localeCompare(b));
  if (changed) state.history.push({ type: 'harness-change', oldHash: old.harnessHash, newHash: current.harnessHash,
    oldSources: old.sources ?? {}, newSources: current.sources ?? {}, changedFiles, reason: options.harnessChanged, at });
  state.history.push({ type: 'identity-change', previousIdentity: old, identity: current, reason: options.reason ?? options.harnessChanged, at });
  state.identity = current;
  return productChanged || changed;
}

export function excludeTask(state, scheduled, options, out) {
  const [kind, task] = options.exclude.split('/');
  if (state.exclusions.some(e => e.kind === kind && e.task === task)) throw Error('ALREADY_EXCLUDED');
  const rows = Object.values(state.completed).filter(row => row.kind === kind && row.task === task);
  if (rows.some(row => row.cause === 'NO_GLIDE_RECEIPT')) throw Error('NO_GLIDE_RECEIPT_MUST_NOT_BE_EXCLUDED');
  const count = state.exclusions.filter(e => e.kind === kind).length + 1;
  if (count > exclusionCap(SUITE[kind].length)) throw Error(`EXCLUSION_CAP: ${kind} ${count}; cap ${exclusionCap(SUITE[kind].length)}; larger exclusion needs owner approval`);
  const boundary = nextRow(state, scheduled), stop = state.stop;
  if (!boundary || boundary.kind !== kind || boundary.task !== task || stop?.step !== boundary.id ||
      !/HARNESS|FIXTURE|CHILD_EXIT_UNEXPECTED|TASK_RESULT_UNVERIFIED/.test(stop.cause)) throw Error('EXCLUSION_NEEDS_RECORDED_HARNESS_OR_FIXTURE_FAILURE_AT_STEP');
  const stopFile = join(out, boundary.id, 'stop.json');
  if (!existsSync(stopFile) || json(stopFile).cause !== stop.cause) throw Error('EXCLUSION_FAILURE_EVIDENCE_MISSING');
  const sides = [...new Set(scheduled.filter(row => row.kind === kind).map(row => row.side))];
  const entry = { kind, task, sides, reason: options.reason, fromStep: boundary.id, fromIndex: scheduled.indexOf(boundary),
    at: new Date().toISOString(), failure: { stop: `${boundary.id}/stop.json`, sha256: sha(readFileSync(stopFile)), cause: stop.cause }, rows };
  state.exclusions.push(entry);
  state.history.push({ type: 'exclusion', ...entry });
}

export function verifyExclusions(state, scheduled, out) {
  const seen = new Set();
  for (const entry of state.exclusions) {
    const key = `${entry.kind}/${entry.task}`, boundary = scheduled[entry.fromIndex];
    const sides = [...new Set(scheduled.filter(row => row.kind === entry.kind).map(row => row.side))];
    if (seen.has(key) || !SUITE[entry.kind]?.includes(entry.task) || !entry.reason?.trim() ||
        boundary?.id !== entry.fromStep || boundary.kind !== entry.kind || boundary.task !== entry.task || !same(entry.sides, sides) ||
        entry.failure?.stop !== `${boundary.id}/stop.json` ||
        !same(state.history.find(event => event.type === 'exclusion' && event.kind === entry.kind && event.task === entry.task), { type: 'exclusion', ...entry }))
      throw Error('EXCLUSION_HISTORY_INVALID');
    seen.add(key);
    const file = join(out, entry.failure.stop);
    if (!existsSync(file) || sha(readFileSync(file)) !== entry.failure.sha256) throw Error('EXCLUSION_FAILURE_EVIDENCE_CHANGED');
    if (entry.rows.some(row => row.cause === 'NO_GLIDE_RECEIPT')) throw Error('NO_GLIDE_RECEIPT_MUST_NOT_BE_EXCLUDED');
  }
  for (const kind of GROUPS) if (state.exclusions.filter(entry => entry.kind === kind).length > exclusionCap(SUITE[kind].length))
    throw Error(`EXCLUSION_CAP: ${kind}`);
}

// Only pass a fixed cause to the stop receipt, never the account message or transcript.
function accountStop(row, dir, task) {
  const reason = accountProblem([row.reason, row.receiptError, row.facts?.graded?.reason, row.facts?.setupFailed].join(' '));
  if (reason) return reason;
  const read = file => existsSync(file) ? readFileSync(file, 'utf8') : '';
  const transcript = read(join(dir, 'transcript.jsonl')) || read(join(dir, 'browser', task, 'events.jsonl'));
  for (const line of transcript.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.type === 'rate_limit_event' && e.rate_limit_info?.status === 'rejected') return 'USAGE_LIMIT';
    if (e?.type === 'result' && e.is_error || e?.type === 'assistant' && e.error || e?.type === 'error') {
      const cause = accountProblem(line);
      if (cause) return cause;
    }
  }
  if (row.passed) return;
  for (const file of ['command.log', 'browser/failure.json', 'browser/' + task + '/stderr.txt']) {
    const cause = accountProblem(read(join(dir, file)));
    if (cause) return cause;
  }
}

export async function runBank(options, dependencies = {}) {
  const controller = new AbortController();
  const checkLock = dependencies.checkLock ?? (() => {
    if (lstatSync('/tmp/sleight-live.lock', { throwIfNoEntry: false })) throw Error('LIVE_LOCK_KEPT: check live lock before resuming');
  });
  if (options.untimed && !options.smoke) throw Error('--untimed is smoke-only');
  validateSkips(options.skips, plan(options), options.smoke);
  if (options.skips?.length && (options.exclude || options.rerunGroup)) throw Error('Choose --skip or bank repair');
  const print = dependencies.print ?? console.log;
  // Both the bank and the slot runner check admission. Stop receipts store only the message.
  const withLockReason = operation => async (...args) => {
    try { return await operation(...args); }
    catch (error) {
      if (error.code === 'LIVE_LOCK_KEPT') error.message = error.code + ': ' + error.message;
      throw error;
    }
  };
  const check = withLockReason(dependencies.preflight ?? preflight);
  const identify = dependencies.identity ?? identity, read = options.cloud || options.fast ? () => null : dependencies.readEngine ?? readEngine,
    admit = (away, row) => {
      if (options.fast) checkLock();
      return check(away, { untimed: !!options.untimed, signal: controller.signal, row,
        // Wait up to 10 minutes for load under 8 instead of losing the trial (canary 2026-11-21: 14 and 17 lost at 5).
        maxLoad: 8, quietWaitMs: options.untimed ? 0 : 600000,
        ...(options.cloud && { cloud: true, ...CLOUD_LIMITS }) });
    }, run = withLockReason(dependencies.execute ?? execute),
    prepare = dependencies.prepare ?? (async (root, signal) => {
      const module = await import(pathToFileURL(join(root, 'bench/glide-preflight.mjs')).href);
      const receipt = await module.prepareGlide({ signal });
      if (receipt.status !== 'ready') throw Error('GLIDE_PREPARATION_UNAVAILABLE');
      return receipt;
    });
  if (options.dryRun) {
    if (!options.smoke || options.cloud || options.fast) { printPlan(options, print); return 0; }
    const selected = plan(options).filter(row => !harnessSkip(options, row));
    const logins = smokeLogins(selected, { login: assertLogin, ...dependencies.readiness });
    printPlan(options, print, logins);
    const unavailable = selected.filter(row => !logins.get(row.id)?.loggedIn);
    const ready = selected.length > 0 && !unavailable.length;
    print(`# ${ready ? 'READY' : 'NOT READY'}: ${selected.length - unavailable.length}/${selected.length} runnable slots logged in` +
      (unavailable.length ? '; unavailable: ' + unavailable.map(row => row.id).join(', ') : ''));
    return ready ? 0 : 1;
  }
  const host = dependencies.host ?? process.env;
  const cloudKey = options.cloud ? takeCloudKey(host) : undefined;
  safeOutput(options.out);
  const stateFile = join(options.out, 'bank.json'), existing = existsSync(stateFile);
  if (options.smoke && existing && !options.resume) throw Error('OUT_EXISTS: use --resume');
  if (!existing && (options.exclude || options.rerunGroup || options.resume)) throw Error('BANK_NOT_INITIALIZED');
  // A slot can only clean up an app it launched itself. One that was already open can end a run stuck, and nothing here may
  // end it (TextEdit, 2026-12-24). So a round starts with its native apps closed. A refusal records nothing.
  const appsRunning = dependencies.appsRunning ?? (dependencies.execute || dependencies.preflight || options.cloud ? () => [] : hostAppsRunning);
  if (!options.exclude && !options.rerunGroup) {
    const saved = existing ? json(stateFile) : { completed: {}, exclusions: [], skips: options.skips };
    const apps = nativeApps(plan(options).filter(row => !saved.completed?.[row.id] && !excluded(saved, row) && !harnessSkip(saved, row)));
    const open = apps.length ? await appsRunning(apps.map(app => app.bundle)) : [];
    if (open.length) throw Error(`Not started. Close these apps first: ${apps.filter(app => open.includes(app.bundle)).map(app => app.name).join(', ')}`);
  }
  if (!existing) await admit(options.ownerAwayFile);
  mkdirSync(options.out, { recursive: true, mode: 0o700 });
  const unlock = lockOut(options.out);
  let unlockBudget, sites;
  const interrupt = () => controller.abort(Error('CANCELLED'));
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  let state, scheduled = plan(options), stopped, verdict, success, step = scheduled[0]?.id ?? 'BANK';
  try {
    state = existing ? json(stateFile) : { identity: null, enginePin: null, untimed: !!options.untimed,
      createdAt: new Date().toISOString(), completed: {}, exclusions: [], skips: [], topup: [], history: [], engineHistory: [] };
    state.quarantined ??= {}; state.slotAttempts ??= {}; state.autoExclusions ??= [];
    if (!!state.untimed !== !!options.untimed) throw Error('BANK_TIMING_MODE_CHANGED: resume with the original smoke mode');
    scheduled.push(...(state.topup.length ? plan({ topup: state.topup }) : []));
    step = nextRow(state, scheduled)?.id ?? 'BANK';
    for (const [id, row] of Object.entries(state.completed)) {
      const receipt = join(options.out, id, 'receipt.json');
      if (!/^[a-zA-Z0-9_-]+$/.test(id) || !existsSync(receipt) || !same(json(receipt), row)) throw Error(`SAVED_RECEIPT_INVALID: ${id}`);
    }
    verifyExclusions(state, scheduled, options.out);
    for (const entry of state.autoExclusions) {
      if (!state.history.some(event => event.type === 'twice-skipped-exclusion' && same(event.entry, entry)) ||
          !SUITE[entry.kind]?.includes(entry.task) || !entry.reason ||
          state.autoExclusions.filter(e => e.kind === entry.kind).length + state.exclusions.filter(e => e.kind === entry.kind).length > exclusionCap(SUITE[entry.kind].length))
        throw Error('AUTOMATIC_EXCLUSION_HISTORY_INVALID');
    }
    // Repairs only edit bank metadata. They work while the Mac is busy or its engine has updated.
    const repair = options.exclude || options.rerunGroup;
    const current = identify(options);
    if (options.fast) {
      if (existing && (!state.fast || !same(state.identity, current))) throw Error('BANK_IDENTITY_CHANGED');
      if (current.builds.A === current.builds.G) throw Error('FAST_REQUIRES_TWO_BUILDS');
      state.fast = true;
    }
    const identityChanged = state.identity ? reconcileIdentity(state, current, options) : (state.identity = current, false);
    state.paired = !!options.paired;
    state.canary = !!options.canary;
    if (options.previousCanary) {
      const previous = json(resolve(options.previousCanary));
      const { canary, enginePin, scoreboard, stopped, notRun } = previous;
      const { canaryScheduleHash, builds } = previous.identity ?? {};
      const evidence = { canary, identity: { canaryScheduleHash, builds }, enginePin, scoreboard, stopped, notRun };
      if (state.previousCanary && !same(state.previousCanary, evidence)) throw Error('PREVIOUS_CANARY_CHANGED');
      state.previousCanary = evidence;
    }
    if (options.conformance) {
      const conformance = reachableAdmission(json(resolve(options.conformance)));
      if (state.conformance && !same(state.conformance, conformance)) throw Error('CONFORMANCE_REPORT_CHANGED');
      state.conformance = conformance;
    }
    // Validate new skips without making a refused resume permanent.
    const proposedSkips = structuredClone(state);
    recordSkips(proposedSkips, scheduled, options, existing);
    const skipEvents = proposedSkips.history.slice(state.history.length);
    let skipsCommitted = false;
    const commitSkips = () => {
      if (skipsCommitted) return;
      state.skips = proposedSkips.skips;
      state.history.push(...skipEvents);
      for (const row of scheduled.filter(row => harnessSkip(state, row) && !state.completed[row.id])) {
        const dir = join(options.out, row.id); mkdirSync(dir, { recursive: true, mode: 0o700 });
        saveSlot(dir, row, { preSkipped: harnessSkip(state, row).reason }, { reason: harnessSkip(state, row).reason });
      }
      skipsCommitted = true;
    };
    if (options.exclude) excludeTask(state, scheduled, options, options.out);
    if (options.rerunGroup) {
      const kinds = options.rerunGroup.split(',');
      const removed = Object.values(state.completed).filter(row => kinds.includes(row.kind));
      const loadReading = /\bload(?:Average)?\b[^0-9]*([0-9]+(?:\.[0-9]+)?)/i.exec(options.reason ?? '');
      const spoiled = removed.filter(row => [row.loadStart?.[0], row.loadEnd?.[0]].some(n =>
        n >= 5 && loadReading && Math.abs(n - Number(loadReading[1])) < 0.001));
      if (!identityChanged && !spoiled.length)
        throw Error('RERUN_NEEDS_TRACED_FIX_OR_RECORDED_LOAD: reason must name the spoiled load reading');
      state.history.push({ type: 'rerun', rerun: kinds, reason: options.reason, rows: removed, at: new Date().toISOString() });
      for (const row of removed) delete state.completed[row.id];
      state.checkpointPassed = false;
    }
    atomic(stateFile, state);
    if (repair) { writeReport(options.out, state, scheduled); return 0; }
    if (state.stop) {
      step = state.stop.step;
      const harnessAcknowledged = identityChanged && options.harnessChanged && /^HARNESS_CHANGED:/.test(state.stop.cause);
      const stopFile = join(options.out, step, 'stop.json');
      const skippedStop = scheduled.some(row => row.id === step && !state.completed[row.id] && harnessSkip(proposedSkips, row)) &&
        /^(?:HARNESS|FIXTURE|CHILD_EXIT_UNEXPECTED|TASK_RESULT_UNVERIFIED)(?:_|:|$)/.test(state.stop.cause) &&
        existsSync(stopFile) && json(stopFile).cause === state.stop.cause;
      // Stops that interrupt a slot before or between trials resume without --cleared: the slot reruns whole.
      const restart = options.resume && (/^(CANCELLED|RUNNER_DIED)$/.test(state.stop.cause) ||
        /^(?:PAUSED|SYSTEM_DIALOG|LIVE_LOCK_KEPT|LIVE_HOLD|OWNER_AWAY_REQUIRED)(?::|$)/.test(state.stop.cause));
      if (options.cleared !== step && !harnessAcknowledged && !skippedStop && !restart)
        throw Error(`RESUME_STOP: ${step} ${state.stop.cause}; after resolving it use --cleared ${step}`);
      await admit(options.ownerAwayFile);
      commitSkips();
      // Clearing an engine-change stop acknowledges the new pin without discarding earlier trials.
      if (/CHATGPT_ENGINE_CHANGED/.test(state.stop.cause)) {
        const pin = read();
        state.engineHistory ??= [];
        state.engineHistory.push({ oldPin: state.enginePin, newPin: pin, fromStep: step, at: new Date().toISOString() });
        state.enginePin = pin;
      }
      if (state.stop.cause === 'FIRST_CYCLE_PASS_LOSS') state.checkpointPassed = true;
      state.history.push({ type: 'stop-cleared', ...state.stop,
        by: options.cleared === step ? 'operator' : restart ? 'restart' : harnessAcknowledged ? 'harness-change' : 'skip',
        clearedAt: new Date().toISOString() });
      delete state.stop;
      atomic(stateFile, state);
    }
    await admit(options.ownerAwayFile);
    commitSkips(); atomic(stateFile, state);
    // Reserve the VM's budget before the first attempt. A crashed or unpriced
    // attempt leaves a pending debit, never a fresh budget on the next run.
    let spendFile;
    if (options.cloud) {
      const budget = join(dependencies.host ? options.out : homedir(), 'Library/Caches/sleight-bench/cloud');
      mkdirSync(budget, { recursive: true, mode: 0o700 });
      unlockBudget = lockOut(budget);
      spendFile = join(budget, 'spend.json');
      sites = await (dependencies.setupCloud ?? setupCloud)({ out: options.out, signal: controller.signal });
      state.total_cost_usd = 0;
    }
    if (!options.cloud && !state.enginePin) { state.enginePin = read(); atomic(stateFile, state); }
    if (!same(read(), state.enginePin)) throw Error('CHATGPT_ENGINE_CHANGED');
    const checkpointRows = plan().filter(row => ENGINE_GROUPS.includes(row.kind) && row.round === 1);
    const pending = options.fast && !state.earlyStop && nextRow(state, scheduled);
    if (pending) {
      step = 'PREFLIGHT';
      const logins = smokeLogins(scheduled, { login: assertLogin, ...dependencies.readiness });
      if ([...logins.values()].some(login => !login.loggedIn)) throw Error('PREFLIGHT_LOGIN_FAILED');
      state.preflight = [];
      state.preparations = {};
      atomic(stateFile, state);
    }
    let index = pending ? -probes.length : 0, prepared = false;
    for (;;) {
      while (index < scheduled.length && !(options.fast && state.earlyStop)) {
        controller.signal.throwIfAborted();
        const probe = index < 0;
        const row = probe ? probes.at(index) : scheduled[index];
        index++; step = row.id;
        if (!options.smoke && !state.checkpointPassed && checkpointRows.every(r => state.completed[r.id] || excluded(state, r))) {
          step = 'CHECKPOINT';
          const checkpoint = score(materialize(state, checkpointRows), { checkpoint: true });
          atomic(join(options.out, 'checkpoint.json'), checkpoint);
          // A pass loss changes the bank verdict, never whether other slots get measured.
          state.checkpointPassed = true; atomic(stateFile, state); step = row.id;
        }
        if (state.completed[row.id] || excluded(state, row) || harnessSkip(state, row)) continue;
        if (options.stopAt && (dependencies.now ?? Date.now)() >= Date.parse(options.stopAt)) throw Error(`PAUSED: stop-at ${options.stopAt}`);
        const dir = join(options.out, row.id);
        if (existsSync(dir)) renameSync(dir, dir + `.stopped-${Date.now()}-${randomUUID()}`);
        print(`${probe ? 'preflight' : index + '/' + scheduled.length} ${row.id} runtime=${row.runtime} runtimeEnv=${row.runtimeEnv ?? 'unset'}`);
        let result, interruption;
        try {
          await admit(options.ownerAwayFile, state.quarantined[appFor(row)] ? undefined : row);
          if (!same(identify(options), state.identity)) throw Error(`BANK_IDENTITY_CHANGED: resume with --harness-changed "reason" and --cleared ${step}`);
          if (state.enginePin && !same(read(), state.enginePin)) throw Error('CHATGPT_ENGINE_CHANGED');
          if (state.quarantined[appFor(row)]) {
            mkdirSync(dir, { mode: 0o700 });
            result = saveSlot(dir, row, { preSkipped: 'app quarantined' }, { reason: 'app quarantined', app: appFor(row) });
          } else {
            if (probe) {
              state.preparations[row.side] = await prepare(state.identity.roots[row.side], controller.signal);
              atomic(stateFile, state); await admit(options.ownerAwayFile, row);
            } else if (!options.fast && row.side === 'G' && !prepared) {
              state.glidePreparation = await prepare(options.candidateRoot, controller.signal); prepared = true;
              atomic(stateFile, state); await admit(options.ownerAwayFile);
            }
            const runSlot = cloudConfig => run(row, state.identity.roots[row.side], dir, options.ownerAwayFile,
              { signal: controller.signal, enginePin: state.enginePin,
                ...(options.cloud && { cloud: true, cloudKey, cloudConfig, sites: sites?.dir, ...cloudCLI(options.claudeBin, options.claudeVersion) }),
                glidePreparation: options.fast ? state.preparations[row.side] : state.glidePreparation,
                harnessHash: state.identity.harnessHash, harnessSourceDiffs: {}, untimed: !!options.untimed,
                sweepStartedAtMs: Date.parse(state.createdAt) });
            if (!options.cloud) result = await runSlot();
            else {
              const slot = await runCloudSlot(runSlot, spendFile, state, row.id);
              result = slot.result;
              if (slot.spent >= CLOUD_CAP) interruption = Error('CLOUD_SPEND_STOP');
              if (result.quarantine?.exited === false || result.cleanupWarning || result.facts?.approvalStop ||
                  result.facts?.appDialog || result.facts?.observerError) interruption = Error('CLOUD_SAFETY_STOP');
            }
          }
          if (options.fast) {
            checkLock();
            const cause = accountStop(result, dir, row.task);
            if (cause) throw Error(cause);
            const reason = pauseReason(result);
            if (reason) throw Error('HARNESS_PAUSE: ' + reason);
            if (!['native-haiku', 'cc-haiku'].includes(row.kind)) {
              const browser = join(dir, 'browser');
              if (existsSync(join(browser, 'harness-failure.json')) ||
                  !agentTimeout(result) && existsSync(join(browser, 'failure.json')))
                throw Error('BROWSER_HARNESS_STOP');
              const cleanup = json(join(browser, 'cleanup.json'));
              if (cleanup.browserClosed !== true || cleanup.profileDeleted !== true && cleanup.harnessDeleted !== true)
                throw Error('BROWSER_CLEANUP_UNPROVEN');
            }
            if (probe) {
              if (!result.passed || !result.transcript?.toolCalls ||
                  !result.phases?.launched?.some(item => item.launched && item.bundle === appFor(row)))
                throw Error('PREFLIGHT_CALL_OR_LAUNCH_FAILED');
              state.preflight.push({ id: row.id, calls: result.transcript.toolCalls, seconds: result.seconds });
              atomic(join(dir, 'receipt.json'), result);
              atomic(stateFile, state);
              continue;
            }
          }
        }
        catch (error) {
          if (options.cloud) error.message = redactCloud(error.message);
          if (options.fast && !sweepStop(error.message) && !/^(?:SYSTEM_DIALOG|LIVE_LOCK|LOAD_NOT_QUIET)/.test(error.message)) {
            error.message = accountProblem(error.message) ?? error.message;
            // Pauses already stop on the first error. Successful probes on resume
            // are not measured attempts and cannot erase the retry streak.
            state.harnessErrors = (state.harnessErrors ?? 0) + 1;
            if (state.harnessErrors >= 3) error.message = 'THREE_CONSECUTIVE_HARNESS_ERRORS: ' + error.message;
          }
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          atomic(join(dir, 'stop.json'), { cause: error.message, at: new Date().toISOString(),
            harnessHash: state.identity.harnessHash, harnessSourceDiffs: {} });
          // A system alert or a kept lock covers every later admission. Leave this slot unspent.
          if (options.fast || options.cloud || /^(?:SYSTEM_DIALOG|LIVE_LOCK_KEPT):/.test(error.message)) throw error;
          if (sweepStop(error.message)) {
            if (!existsSync(join(dir, 'slot.json'))) saveSlot(dir, row, { interrupted: error.message }, { reason: error.message });
            const slot = json(join(dir, 'slot.json'));
            if (slot.class !== 'glide-fail' || slot.facts?.interruptedAfterGrade !== error.message) throw error;
            result = slot;
            interruption = error;
          } else {
            result = saveSlot(dir, row, /^(?:SETUP|FIXTURE|SYSTEM_DIALOG|LIVE_LOCK)/.test(error.message)
              ? { setupFailed: error.message } : {}, { reason: error.message });
          }
        }
        if (controller.signal.aborted && !interruption) throw Error('CANCELLED');
        if (!result.class) result = saveSlot(dir, { ...row, ...result },
          { graded: { passed: result.passed, completeTrace: typeof result.passed === 'boolean' } });
        if (result.quarantine?.exited === false) state.quarantined[appFor(row)] = {
          slot: row.id, reason: result.reason ?? result.cleanupError ?? 'exit unconfirmed', proof: result.quarantine };
        const { harnessSources: _legacySources, ...trial } = result;
        (state.slotAttempts[row.id] ??= []).push({ class: trial.class, reason: trial.reason, at: new Date().toISOString() });
        state.completed[row.id] = { ...trial, sourceCommit: state.identity.builds[row.side], harnessHash: state.identity.harnessHash,
          harnessSourceDiffs: {}, untimed: !!options.untimed, timingResult: !options.untimed,
          flags: result.flags ?? childFlags(childEnv(row, 'receipt')) };
        atomic(join(dir, 'receipt.json'), state.completed[row.id]);
        atomic(join(dir, 'slot.json'), state.completed[row.id]);
        if (!options.smoke && trial.class === 'harness-skip' && state.slotAttempts[row.id].length >= 2 && !excluded(state, row)) {
          const count = [...state.exclusions, ...state.autoExclusions].filter(entry => entry.kind === row.kind).length;
          if (count < exclusionCap(SUITE[row.kind].length)) {
            const entry = { kind: row.kind, task: row.task, fromStep: row.id,
              sides: [...new Set(scheduled.filter(r => r.kind === row.kind).map(r => r.side))], reason: 'twice skipped: ' + trial.reason };
            state.autoExclusions.push(entry); state.history.push({ type: 'twice-skipped-exclusion', entry });
          }
        }
        if (options.fast) state.harnessErrors = 0;
        if (options.fast && index === look * 4) {
          const deltas = new Map();
          for (const r of Object.values(state.completed)) {
            const key = r.kind + '/' + r.task;
            deltas.set(key, (deltas.get(key) ?? 0) + (r.passed ? r.side === 'G' ? 1 : -1 : 0));
          }
          state.earlyStop = screen([...deltas.values()]);
        }
        atomic(stateFile, state); writeReport(options.out, state, scheduled, undefined, undefined, { progress: true });
        if (interruption) throw interruption;
      }
      const retry = scheduled.filter(row => !excluded(state, row) && !harnessSkip(state, row) &&
        (state.slotAttempts[row.id]?.length ?? 0) < 2 &&
        ['harness-skip', 'indeterminate'].includes(state.completed[row.id]?.class));
      if (retry.length) {
        for (const row of retry) {
          state.history.push({ type: 'slot-retry', row: state.completed[row.id] }); delete state.completed[row.id];
        }
        atomic(stateFile, state); index = 0; continue;
      }
      if (options.smoke) break;
      verdict = score(materialize(state, scheduled), { topup: state.topup });
      if (!verdict.needsTopup) break;
      state.topup = verdict.topup; atomic(stateFile, state);
      scheduled.push(...plan({ topup: state.topup }));
    }
  } catch (error) {
    stopped = options.cloud ? redactCloud(error.message) : error.message;
    if (state && !/^RESUME_STOP:/.test(stopped)) {
      const stop = { step, cause: stopped, at: new Date().toISOString(), harnessHash: state.identity?.harnessHash,
        harnessSourceDiffs: {} };
      state.history.push({ type: 'stop', ...stop });
      state.stop ??= stop;
      atomic(stateFile, state);
      atomic(join(options.out, 'stop.json'), state.stop);
    }
  } finally {
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
    try {
      if (state) {
        const report = writeReport(options.out, state, scheduled, stopped, verdict);
        if (report.canary) print(scoreboardMarkdown(report).join('\n'));
        success = report.selection.ok && (options.smoke || verdict?.pass);
        const outcome = report.verdict?.status === 'incomplete' ? `incomplete (${report.verdict.missing} missing)` : success ? 'PASS' : 'FAIL';
        print(`${report.selection.passed}/${report.selection.total} selected passed, ${report.selection.failed} failed, ` +
          `${report.selection.missing} missing, ${report.excluded} excluded; ${stopped ?? outcome}`);
      }
    } finally {
      try { sites?.dispose(); }
      finally { try { unlockBudget?.(); } finally { unlock(); } }
    }
  }
  if (stopped) return 2;
  return success ? 0 : 1;
}
// The queue keeps the config until it can distinguish a pre-call failure
// from a lost receipt. Never clear a debit on an absent or damaged permit.
async function runCloudSlot(run, file, state, id) {
  const prior = existsSync(file) ? json(file).spent : 0;
  if (!Number.isFinite(prior) || prior < 0 || prior >= CLOUD_CAP) throw Error('CLOUD_SPEND_STOP');
  const config = mkdtempSync(join(tmpdir(), 'lane-claude-'));
  try {
    allowCloudCall(config);
    atomic(file, { pending: id, prior });
    state.pendingCloudDebit = id;
    let result;
    try { result = await run(config); }
    catch (error) {
      if (claimCloudCall(config)) {
        atomic(file, { spent: prior });
        delete state.pendingCloudDebit;
      }
      throw error;
    }
    if (!Number.isFinite(result.cost_usd) || result.cost_usd < 0 ||
        (result.cloudCall === 'unused' && !claimCloudCall(config))) throw Error('CLOUD_COST_UNVERIFIED');
    atomic(file, { spent: prior + result.cost_usd });
    state.total_cost_usd += result.cost_usd;
    delete state.pendingCloudDebit;
    return { result, spent: prior + result.cost_usd };
  } finally { rmSync(config, { recursive: true, force: true }); }
}

export async function main(argv, smoke = false) {
  try { return await runBank(parseArgs(argv, smoke)); }
  catch (error) { console.error(`release-200: ${error.message}`); return 2; }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main(process.argv.slice(2));
