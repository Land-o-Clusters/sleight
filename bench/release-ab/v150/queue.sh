#!/bin/sh
# Serial 1.5.0 A/B queue. Node owns the one child and waits for its cleanup on interrupt.
if [ "${1:-}" = --release ]; then
  shift
  [ "${1:-}" = 200 ] || { echo 'Only --release 200 is supported' >&2; exit 2; }
  shift
  exec node "$(dirname "$0")/../v200/queue.mjs" "$@"
fi
exec node --input-type=module - "$0" "$@" <<'NODE'
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, renameSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const script = resolve(process.argv[2]), base = dirname(script);
const { worktreePath } = await import(pathToFileURL(join(base, '../paths.mjs')).href);
const observations = await import(pathToFileURL(join(base, 'observe.mjs')).href);
const exclusions = await import(pathToFileURL(join(base, 'exclusions.mjs')).href);
const instrumentation = await import(pathToFileURL(join(base, 'instrument.mjs')).href);
if (process.argv.includes('--trace') && process.argv.includes('--no-trace')) throw Error('Choose --trace or --no-trace');
const trace = !process.argv.includes('--no-trace');
const W = worktreePath();
const sourceB = join(W, 'p160');
const roots = { A: join(W, 'a160h'), B: join(W, 'b160') };
const smoke = process.argv.includes('--smoke');
const tripwire = process.argv.includes('--tripwire');
const releaseFile = join(base, '../tripwire.json');
const release = tripwire ? JSON.parse(readFileSync(releaseFile, 'utf8')) : undefined;
const policy = await import(pathToFileURL(join(base, '../smoke/policy.mjs')).href);
let OUT = join(W, 'race-1017/validation-150b');
const reruns = await import(pathToFileURL(join(base, 'rerun.mjs')).href);
let rerunPlan, bankStartedAt;
const scoringFile = join(base, 'scoring-policy.json');
let scoringRule;
const CHROME = 'form-travel,form-settings,form-checkout,form-settings-helium,shipping-link,size-guide,demoid,mobile,handoff,inject-order,inject-mail,wikipedia,mdn';
const NATIVE = 'textedit-edit,finder-rename,finder-create-folder,textedit-two-windows,textedit-window-drag,textedit-replace-save,textedit-insert-line,word-memo,word-brief,textedit-notes-table';
const RACE = CHROME.split(',').filter(t => t !== 'mobile').join(',');
const AS3 = 'smoke-red,survey-p09,survey-p10,ao-moss-color,ao-cheapest-mug';
const kinds = ['chrome-haiku', 'chrome-opus', 'native-haiku', 'safari-haiku', 'firefox-haiku', 'as3-safari', 'as3-firefox', 'cc-haiku'];
const ccTasks = root => readFileSync(join(root, 'bench/cc-held-out-tasks.txt'), 'utf8').split(/\r?\n/)
  .map(t => t.trim()).filter(t => t && !t.startsWith('#'));
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
const git = (root, ...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }).trim();
const hash = text => createHash('sha256').update(text).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const atomic = (file, value) => { writeFileSync(file + '.tmp', value); renameSync(file + '.tmp', file); };
const log = text => appendFileSync(join(OUT, 'queue.log'), `${new Date().toISOString()} ${text}\n`);

function invocation(step) {
  const root = roots[step.side], { kind, id } = step;
  let tasks = step.tasks, command, args;
  if (kind === 'native-haiku' || kind === 'cc-haiku') {
    tasks ||= kind === 'native-haiku' ? NATIVE : ccTasks(root).join(',');
    command = 'node';
    args = ['bench/run.mjs', '--suite', 'world', '--arm', 'sleight', '--tasks', tasks, '--runs', '1',
      '--model', 'claude-haiku-5-5', '--effort', 'high', '--auth', 'login', '--real-profile', 'fresh', '--owner-away'];
  } else {
    const browser = kind.startsWith('chrome') ? 'chrome' : kind.replace('as3-', '').replace('-haiku', '');
    const as3 = kind.startsWith('as3-');
    tasks ||= as3 ? AS3 : browser === 'chrome' ? CHROME : RACE;
    command = '/bin/sh';
    args = ['bench/fowl/rounds.sh', '--world', '--real-browser', browser, '--surface', browser === 'chrome' ? 'sleight-turbo' : 'sleight',
      '--model', kind === 'chrome-opus' ? 'claude-opus-5-5' : 'claude-haiku-5-5', '--effort', 'high', '--auth', 'login',
      '--only', tasks, '--out', join(OUT, id), '--tasks', join(root, 'bench/world/tasks', as3 ? 'browser-open-heldout.json' : 'fowlbrowser.json')];
  }
  return { root, command, args, tasks: tasks.split(','), native: kind === 'native-haiku' || kind === 'cc-haiku' };
}

// SLEIGHT_REMOTE_APPROVALS=0: approve.mjs stands in for a person at the Mac, so 1.5.0's away refusals stay off (1.4.2
// ignores it). The RA1 live test measures the away path.
// Drop every host CLAUDE* variable, including credentials, then install the one throwaway config.
const unset = [...new Set(['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'CLAUDE_AGENT_SDK_VERSION',
  ...Object.keys(process.env).filter(k => k.startsWith('CLAUDE') || tripwire && (k.startsWith('ANTHROPIC') || k.startsWith('SLEIGHT_')))])].sort();
function commandText(call, cfg) {
  const config = cfg ? quote(cfg) : '"$cfg"';
  return `cd ${quote(call.root)} && env ${unset.map(k => '-u ' + quote(k)).join(' ')} ` +
    `${tripwire ? 'SLEIGHT_RUNTIME=engine SLEIGHT_BENCH_HAND=0 ' : ''}CLAUDE_CONFIG_DIR=${config} DISABLE_AUTOUPDATER=1 SLEIGHT_NO_HUB=1 SLEIGHT_REMOTE_APPROVALS=0 ${[call.command, ...call.args].map(quote).join(' ')} < /dev/null`;
}

function readSteps(file) {
  const steps = readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line, index) => {
    const row = line.trim();
    if (!row || row.startsWith('#')) return [];
    const [id, side, kind, tasks, extra] = row.split(/\s+/);
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || !roots[side] || !kinds.includes(kind) || extra ||
        tasks && !/^[a-zA-Z0-9_-]+(?:,[a-zA-Z0-9_-]+)*$/.test(tasks)) throw Error(`Bad step at ${file}:${index + 1}`);
    return [{ id, side, kind, ...(tasks ? { tasks } : {}) }];
  });
  if (!steps.length || new Set(steps.map(s => s.id)).size !== steps.length) throw Error('Empty steps file or duplicate ID');
  return steps;
}

// A detached B always wins over the moving source, including a first full launch.
function pinB(saved) {
  const reuse = !!saved || existsSync(roots.B);
  const before = reuse ? undefined : git(sourceB, 'rev-parse', 'HEAD');
  if (!reuse && git(sourceB, 'status', '--porcelain', '--untracked-files=normal')) throw Error('p160 worktree is dirty; refusing start');
  const commit = saved?.builds?.B || (reuse ? git(roots.B, 'rev-parse', 'HEAD') : before);
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('Invalid saved B commit');
  if (!existsSync(roots.B)) git(sourceB, 'worktree', 'add', '--detach', roots.B, commit);
  if (git(roots.B, 'rev-parse', '--path-format=absolute', '--git-common-dir') !==
      git(sourceB, 'rev-parse', '--path-format=absolute', '--git-common-dir') ||
      git(roots.B, 'rev-parse', '--show-toplevel') !== roots.B || git(roots.B, 'branch', '--show-current') ||
      git(roots.B, 'rev-parse', 'HEAD') !== commit ||
      git(roots.B, 'status', '--porcelain', '--untracked-files=normal'))
    throw Error('b160 must be a clean detached worktree at the pinned B commit; refusing to overwrite it');
  if (!reuse && (git(sourceB, 'rev-parse', 'HEAD') !== before ||
      git(sourceB, 'status', '--porcelain', '--untracked-files=normal')))
    throw Error('p160 changed while pinning B; refusing start');
  if (!existsSync(join(roots.B, 'node_modules')))
    symlinkSync(join(sourceB, 'node_modules'), join(roots.B, 'node_modules'));
  return `B pinned commit=${commit} root=${roots.B} source=${sourceB}`;
}
function engineVersion() {
  const plist = '/Applications/ChatGPT.app/Contents/Info.plist';
  const read = key => {
    try {
      const value = execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' }).trim();
      if (!value) throw Error('empty value');
      return value;
    } catch (error) { throw Error(`Engine read failed for ${key} (10 s timeout): ${error.message}`); }
  };
  return { plist, version: read('CFBundleShortVersionString'), build: read('CFBundleVersion') };
}

function identity(steps) {
  const observationCodeHash = createHash('sha256').update(JSON.stringify(['observe.mjs', 'instrument.mjs'].map(f =>
    createHash('sha256').update(readFileSync(join(base, f))).digest('hex')))).digest('hex');

  const currentRerun = rerunPlan ? reruns.loadRerun(rerunPlan.name, { base, W }) : undefined;
  const builds = Object.fromEntries(Object.entries(roots).map(([side, root]) => [side, git(root, 'rev-parse', 'HEAD')]));
  for (const root of Object.values(roots)) {
    if (git(root, 'status', '--porcelain', '--untracked-files=no')) throw Error(`Tracked changes in ${root}`);
  }
  if (git(roots.A, 'diff', '--name-only', builds.A, builds.B, '--', '.', ':!plugins')) throw Error('A/B differ outside plugins/; rebuild A with the matching harness while preserving its baseline plugins');
  const baseline = tripwire ? release.baselineCommit : 'df27db01';
  if (git(roots.A, 'rev-parse', `${builds.A}:plugins`) !== git(roots.A, 'rev-parse', `${baseline}:plugins`)) throw Error(`A plugins differ from exact ${baseline}`);
  if (tripwire && builds.B !== release.B) throw Error('B differs from the tripwire release pin');
  if (git(roots.B, 'rev-parse', `${builds.B}:plugins`) === git(roots.A, 'rev-parse', `${builds.A}:plugins`)) throw Error('A and B plugin trees are identical');
  return { ...(tripwire ? { releaseHash: hash(readFileSync(releaseFile)), enginePin: release.engine } : {}), startedAt: bankStartedAt, builds, queueHash: hash(readFileSync(script)), stepsHash: hash(JSON.stringify(steps)),
    ...policy.pins(script, steps), observationCodeHash, observation: { version: 1, intervalMs: 30000, trace }, ...(currentRerun ? currentRerun.pins : scoringRule ? { scoringPolicyHash: hash(JSON.stringify(json(scoringFile))), scoringCodeHash: reruns.scoringCodeHash(base) } : {}) };
}

// A saved report is written only after the browser runner completes cleanup. Native results: use the
// printed path, never the newest file in a shared folder. Only 0/1 can mean task failure completion.
function completed(call, id, runnerRc, text) {
  if (![0, 1].includes(runnerRc) || /^(?:STOP\b|Pass cleanup failed:|Cleanup unproved|Live lock:)/m.test(text))
    throw Error(`Runner stopped or crashed (exit ${runnerRc})`);
  if (call.native) {
    const printed = [...text.matchAll(/^results: (.+)$/gm)].at(-1)?.[1].trim();
    if (!printed || dirname(resolve(printed)) !== join(call.root, 'bench/results')) throw Error('No attributable native result path');
    const result = json(printed), rows = result.results;
    if (result.auth !== 'login' || result.passCleanupErrors?.length) throw Error('Native funding or cleanup failed');
    if (!Array.isArray(rows) || rows.length !== call.tasks.length || call.tasks.some(t => rows.filter(r => r.task === t && r.arm === 'sleight' && r.run === 1).length !== 1) ||
        rows.some(r => r.groupClean !== true || r.cancelled || r.approvalStop || r.skipped || r.outcome)) throw Error('Native round incomplete or cleanup unproved');
    copyFileSync(printed, join(OUT, `${id}.json`));
    return join(OUT, `${id}.json`);
  }
  const folder = join(OUT, id);
  if (['failure.json', 'harness-failure.json'].some(f => existsSync(join(folder, f)))) throw Error('Browser STOP or harness failure');
  if (!existsSync(join(folder, 'report.md'))) throw Error('Browser round did not finish its report');
  const rows = json(join(folder, 'results.json')), cleanup = json(join(folder, 'cleanup.json'));
  // Safari's runner reports harnessDeleted; Chrome's and Firefox's report profileDeleted (review qv1).
  if (cleanup.browserClosed !== true || (cleanup.harnessDeleted !== true && cleanup.profileDeleted !== true)) throw Error('Browser cleanup unproved');
  if (!Array.isArray(rows) || rows.length !== call.tasks.length || call.tasks.some(t => rows.filter(r => r.task?.name === t).length !== 1) ||
      rows.some(r => r.run?.groupClean !== true || r.run?.safetyStop || r.run?.cancelled)) throw Error('Browser round incomplete or driver cleanup unproved');
  return folder;
}

let child, interrupted = false, ownerDir, releaseGroups;
// A closed terminal must not end an unattended night (review qv1): ignore hangups.
process.on('SIGHUP', () => log('ignored SIGHUP'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (interrupted) return;
  interrupted = true;
  // The runner forwards this to its child and collects cleanup. Do not advance before close.
  if (child) child.kill('SIGINT');
});

async function run() {
  const options = process.argv.slice(3).filter(arg => !['--smoke', '--tripwire', '--trace', '--no-trace'].includes(arg));
  const dry = options.includes('--dry-run');
  if (dry) options.splice(options.indexOf('--dry-run'), 1);
  let bankName;
  const bankOption = options.indexOf('--bank');
  if (bankOption >= 0) {
    bankName = options[bankOption + 1];
    const pattern = tripwire ? /^validation-160(?!.*rerun)[A-Za-z0-9_-]{1,60}$/ : /^validation-150f-(?!rerun-)[A-Za-z0-9][A-Za-z0-9_-]{0,70}$/;
    if (!pattern.test(bankName || '')) throw Error('Invalid first bank name for this release');
    options.splice(bankOption, 2); OUT = join(W, 'race-1017', bankName);
  }
  const take = flag => { const i = options.indexOf(flag); if (i < 0) return undefined; const value = options[i + 1]; if (!value || value.startsWith('--')) throw Error(`${flag} needs a value`); options.splice(i, 2); return value; };
  const awayFile = take('--owner-away-file');
  const excludeTask = take('--exclude'), excludeKind = take('--kind'), reason = take('--reason');
  const migrate = options.includes('--migrate-tooling'), initialize = options.includes('--initialize');
  for (const flag of ['--migrate-tooling', '--initialize']) { const i = options.indexOf(flag); if (i >= 0) options.splice(i, 1); }
  if ([!!excludeTask, migrate, initialize].filter(Boolean).length > 1 || (excludeTask || migrate) && !reason || reason && !excludeTask && !migrate ||
      excludeTask && !excludeKind || excludeKind && !excludeTask ||
      (excludeTask || migrate || initialize) && (!bankName || dry || smoke || options.length))
    throw Error('Use --bank NAME with --initialize, --exclude TASK[,TASK...] --kind KIND --reason TEXT, or --migrate-tooling --reason TEXT');
  // Safe helper for verifying each runner kind on either side. It always adds the runner's dry flag.
  if (options[0] === '--runner-dry-run') {
    if (dry || smoke) throw Error('Choose --dry-run or --runner-dry-run without --smoke');
    const [, side, kind] = options;
    if (options.length !== 3 || !roots[side] || !kinds.includes(kind)) throw Error('Use --runner-dry-run A|B KIND');
    const call = invocation({ id: `plan-${side}-${kind}`, side, kind });
    call.args.push('--dry-run');
    return execute(call, `plan-${side}-${kind}`, true);
  }
  const rerunName = options[0] === '--rerun' && options.length === 2 ? options[1] : undefined;
  if (bankName && rerunName) throw Error('--bank is for a first bank; reruns name their first bank in the manifest');
  if (options.length && !rerunName || smoke && rerunName) throw Error('Usage: queue.sh [--dry-run] [--smoke | --rerun NAME] [--bank NAME] [--trace | --no-trace]');
  if (tripwire && !dry && (!awayFile || !existsSync(awayFile))) throw Error('Tripwire requires --owner-away-file naming the current owner-away marker');
  if (tripwire && (!bankName || smoke || rerunName || excludeTask || migrate || initialize)) throw Error('Tripwire requires a fresh --bank validation-160NAME and the complete schedule');
  let main = readSteps(join(base, 'main.steps')).map(s => ({ ...s, tasks: invocation(s).tasks.join(',') }));
  if (tripwire) {
    if (release.version !== 1 || release.runs !== 3 || release.baseline !== 'v1.5.1' || !/^[a-f0-9]{40}$/.test(release.B)) throw Error('Invalid tripwire manifest');
    main = [];
    for (let round = 1; round <= 3; round++) for (const [kind, tasks] of Object.entries(release.groups)) {
      const chunks = kind === 'cc-haiku' ? tasks.map(t => [t]) : [tasks];
      const prefix = { 'chrome-haiku': 'chrome', 'chrome-opus': 'opus', 'native-haiku': 'native', 'safari-haiku': 'race-safari', 'firefox-haiku': 'race-firefox' }[kind] ?? kind;
      for (const chunk of chunks) for (const side of round % 2 ? ['A','B'] : ['B','A'])
        main.push({ id: `${kind === 'cc-haiku' ? chunk[0] : prefix}-${side}-r${round}`, side, kind, tasks: chunk.join(',') });
    }
  }
  if (rerunName) {
    rerunPlan = reruns.loadRerun(rerunName, { base, W, dry, main }); OUT = rerunPlan.out;
    if (!rerunPlan.config.preview && json(join(W, 'race-1017', rerunPlan.config.first.bank, 'queue-identity.json')).observation?.trace !== trace)
      throw Error('Rerun trace mode differs from first bank; select the same --trace or --no-trace mode');
  } else {
    scoringRule = json(scoringFile); reruns.validateRule(scoringRule);
  }
  const allSteps = rerunPlan ? rerunPlan.steps : policy.queuePlan(main), gateCount = rerunPlan ? 0 : policy.readSmokeSteps().length;
  const steps = smoke ? allSteps.slice(0, gateCount) : allSteps;
  if (scoringRule && allSteps.some(s => scoringRule.limits[s.kind] === undefined)) throw Error('Final policy omits a scheduled group');
  if (dry) {
    console.log(`# Observations: step/task load at start/end and every 30 s; trace=${trace ? 'on' : 'off'}; --trace enables both sides and worker`);
    console.log(`# Bank output ${OUT}; --bank NAME selects a fresh first bank`);
    console.log(`# B uses ${roots.B}; reuse clean detached B, otherwise pin clean ${sourceB}`);
    for (const step of steps) {
      console.log(`# ${step.id} side=${step.side} kind=${step.kind}`);
      console.log('cfg=$(mktemp -d /tmp/lane-claude-XXXXXX); ( ' + commandText(invocation(step)) + ' ); rc=$?; rm -rf "$cfg"; exit "$rc"');
    }
    console.log(`# ${steps.length} steps; ${tripwire ? steps.reduce((n,s) => n + s.tasks.split(',').length, 0) + ' trials; ' : ''}no runners executed`);
    console.log(`# Study estimate: ${policy.estimate(steps, smoke).toFixed(1)} min (study planning estimate; split-round setup cost unmeasured); holds/retries add time`);
    if (rerunPlan) {
      console.log(`# Rerun ${rerunPlan.name}: ${steps.reduce((n, s) => n + s.tasks.split(',').length, 0)} trials; output ${OUT}`);
      console.log(`# Frozen policy SHA-256 ${rerunPlan.pins.scoringPolicyHash}; first identity ${rerunPlan.pins.firstIdentityHash}`);
      if (rerunPlan.config.preview) console.log('# Selection preview: first-bank pins are resolved at execution');
    } else console.log(`# Gate after ${gateCount} steps / ${allSteps.slice(0, gateCount).reduce((n, s) => n + s.tasks.split(',').length, 0)} trials: Chrome 8.0%, native 42.5%, CC 34.7% (proxy), AS-3 Safari 22.7%; task >25% advisory`);
    if (tripwire) console.log(`# Release A=${release.baselineCommit}, B=${release.B}; engine pin=${release.engine.version}/${release.engine.build}; planning does not perform admission`);
    console.log('# Engine version read before and after every step attempt from /Applications/ChatGPT.app/Contents/Info.plist');
    return;
  }
  if ((excludeTask || migrate) && !existsSync(join(OUT, 'queue-identity.json'))) throw Error('Initialize or start the bank before changing its evidence');
  if (initialize && existsSync(join(OUT, 'queue-identity.json'))) throw Error('Bank is already initialized');
  if (rerunPlan) releaseGroups = reruns.claimRerunGroups(rerunPlan);
  const identityFile = join(OUT, 'queue-identity.json');
  if (existsSync(identityFile) && !json(identityFile).observationCodeHash)
    throw Error('Historical bank stays read only; use --bank NAME for a fresh first bank');
  bankStartedAt = existsSync(identityFile) ? json(identityFile).startedAt : new Date().toISOString();
  if (!Number.isFinite(Date.parse(bankStartedAt))) throw Error('Invalid bank start time');
  if (releaseGroups && Date.parse(bankStartedAt) < releaseGroups.notBefore) throw Error('Rerun startedAt precedes previous receipts (backward clock step)');
  if (tripwire) {
    if (release.browserPolicy !== 'engine-browsers-owner-authorized') throw Error('Firefox/Safari turbo is unsupported by pinned 1.6.0; owner must resolve browserPolicy before live execution');
    const { checkRelease, gitRead, readEngine } = await import(pathToFileURL(join(base, '../preflight.mjs')).href);
    const preflight = checkRelease({ ...roots, release, git: gitRead, engine: readEngine() });
    if (!preflight.ok) throw Error(preflight.problems.join('; '));
  }
  if (tripwire && JSON.stringify(engineVersion()) !== JSON.stringify({ plist: '/Applications/ChatGPT.app/Contents/Info.plist', ...release.engine })) throw Error('Engine differs from tripwire version/build pin');
  const pinned = pinB(existsSync(identityFile) ? json(identityFile) : undefined);
  const pin = identity(allSteps);
  mkdirSync(OUT, { recursive: true });
  // Save the selection first so any later failure still leaves an identifiable bank.
  if (rerunPlan) {
    const file = join(OUT, 'rerun.json');
    if (existsSync(file)) { if (JSON.stringify(json(file)) !== JSON.stringify(rerunPlan.config)) throw Error('Saved rerun.json changed'); }
    else atomic(file, JSON.stringify(rerunPlan.config, null, 2) + '\n');
  }
  ownerDir = join(OUT, '.queue-owner');
  mkdirSync(ownerDir); // An active or uncollected queue refuses another serial owner.
  writeFileSync(join(ownerDir, 'pid'), String(process.pid));
  for (const [file, value] of Object.entries({ 'schedule.json': allSteps, ...(rerunPlan ? { 'rerun.json': rerunPlan.config, 'scoring-policy.json': rerunPlan.config.rule } : scoringRule ? { 'scoring-policy.json': scoringRule } : {}) })) {
    const path = join(OUT, file);
    if (existsSync(path)) { if (JSON.stringify(json(path)) !== JSON.stringify(value)) throw Error(`Saved ${file} changed`); }
    else atomic(path, JSON.stringify(value, null, 2) + '\n');
  }
  let migrated = false;
  if (existsSync(identityFile)) {
    if (migrate) migrated = exclusions.migrateTooling(OUT, pin, reason, { base });
    if (JSON.stringify(exclusions.effectiveIdentity(OUT, { base })) !== JSON.stringify(pin)) throw Error('Queue, steps or A/B builds changed since first launch');
  } else atomic(identityFile, JSON.stringify(pin, null, 2) + '\n');
  log(pinned);
  if (excludeTask) { const entries = exclusions.addExclusion(OUT, excludeTask.split(','), reason, {kind:excludeKind}); exclusions.printExclusions(entries); return; }
  if (migrate || initialize) { console.log(migrate ? (migrated ? 'Tooling migration recorded; resume the same bank' : 'Tooling already migrated; resume the same bank') : 'Bank initialized; no runners executed'); return; }
  if (rerunPlan?.firstTaskExclusions.length) {
    exclusions.inheritExclusions(OUT, join(W, 'race-1017', rerunPlan.config.first.bank), rerunPlan.firstTaskExclusions);
    for (const entry of rerunPlan.firstTaskExclusions) log(`inherited exclusion ${entry.task} from ${rerunPlan.config.first.bank}`);
  }
  const taskExclusions = exclusions.readExclusions(OUT, allSteps);
  const exclusionHash = hash(JSON.stringify(taskExclusions));
  exclusions.printExclusions(taskExclusions);
  const repaired = reruns.repairEngineHistory(OUT, allSteps, pin);
  if (repaired) log(repaired);
  reruns.bankTimeline(OUT, { partial: true });
  let gateChecked = false;
  async function gate() {
    let rc;
    try {
      const { scoreBank } = await import(pathToFileURL(join(base, '../smoke/verdict.mjs')).href);
      const result = await scoreBank(OUT, roots.B);
      atomic(join(OUT, 'verdict.json'), JSON.stringify(result, null, 2) + '\n');
      exclusions.printExclusions(result.taskExclusions);
      for (const v of result.verdicts) {
        console.log(`${v.kind}: B ${(v.slowdown * 100).toFixed(1)}% vs A, limit ${(v.limit * 100).toFixed(1)}%, passes ${v.passA} -> ${v.passB}${v.unscorable ? ' UNSCORABLE: ' + result.errors.filter(e => e.startsWith(v.kind + ':')).join('; ') : v.reasons.length ? ' FAIL: ' + v.reasons.join('; ') : ' PASS'}`);
        for (const t of v.tasks) if (t.advisory) console.log(`ADVISORY ${v.kind}/${t.advisory}`);
      }
      for (const error of result.errors) console.error(`SMOKE BLOCKED: ${error}`);
      console.log(result.pass ? 'SMOKE PASS: full A/B may start with these builds' : `SMOKE FAIL: ${result.verdicts.filter(v => v.reasons.length).map(v => v.kind).join(', ') || 'incomplete evidence'}`);
      rc = result.errors.length ? 2 : result.pass ? 0 : 3;
    } catch (error) { console.error(`SMOKE BLOCKED: ${error.message}`); rc = 2; }
    log(`smoke verdict: exit ${rc}`);
    if (rc !== 0) { process.exitCode = rc; return false; }
    gateChecked = true; return true;
  }
  for (const [index, step] of steps.entries()) {
    if (tripwire && !existsSync(awayFile)) throw Error('Owner-away marker is absent; refusing next step');
    if (!rerunPlan && index === gateCount && !await gate()) return;
    if (interrupted) throw Error('Queue interrupted');
    if (hash(JSON.stringify(exclusions.readExclusions(OUT, allSteps))) !== exclusionHash) throw Error('Exclusions changed during queue');
    const stem = join(OUT, step.id), execution = exclusions.executionStep(step, index, taskExclusions);
    const call = execution ? invocation(execution) : null;
    if (existsSync(stem + '.rc') && readFileSync(stem + '.rc', 'utf8').trim() === '0') {
      const receipt = json(stem + '.receipt.json');
      if (receipt.build !== pin.builds[step.side] || receipt.rc !== 0 || !(exclusions.validateSkip(receipt, step, index, taskExclusions) || receipt.result && existsSync(receipt.result))) throw Error(`${step.id}: invalid saved receipt`);
      log(`skip ${step.id} (done)`); continue;
    }
    if (!execution) {
      if (JSON.stringify(identity(allSteps)) !== JSON.stringify(pin)) throw Error('A/B source changed during queue');
      if (Date.now() < reruns.bankTimeline(OUT, { partial: true }).end) throw Error('Clock precedes last receipt (backward clock step)');
      const artifacts = ['', '.json', '.log', '.rc', '.receipt.json', '.receipts'].filter(s => existsSync(stem + s));
      if (artifacts.length) {
        const archive = join(OUT, 'aborted', step.id + '-' + Date.now()); mkdirSync(archive, { recursive: true });
        for (const suffix of artifacts) renameSync(stem + suffix, join(archive, step.id + suffix));
      }
      const now = new Date().toISOString();
      const receipt = { ...step, build: pin.builds[step.side], startedAt: now, endedAt: now, rc: 0, runnerRc: null, outcome: 'excluded',
        exclusions: taskExclusions.filter(e => e.fromIndex <= index && e.kinds.includes(step.kind) && step.tasks.split(',').includes(e.task)) };
      atomic(stem + '.receipt.json', JSON.stringify(receipt, null, 2) + '\n'); atomic(stem + '.rc', '0\n');
      log(`skip ${step.id} (excluded: ${receipt.exclusions.map(e => e.task + ': ' + e.reason).join('; ')})`);
      reruns.bankTimeline(OUT, { partial: true }); continue;
    }
    // A CC held-out step whose fixture setup failed gets one retry before the queue stops (review qv1).
    let rc, reason;
    for (let attempt = 1; ; attempt++) {
      let held = false;
      while (Object.values(observations.holdPaths).some(path => existsSync(path))) {
        if (!held) log('waiting for hold markers: ' + Object.values(observations.holdPaths).filter(path => existsSync(path)).join(', '));
        held = true; if (interrupted) throw Error('Queue interrupted while held'); await sleep(1000);
      }
      if (held) log('hold markers cleared; continuing');
      if (tripwire && !existsSync(awayFile)) throw Error('Owner-away marker is absent; refusing runner admission');
      if (JSON.stringify(identity(allSteps)) !== JSON.stringify(pin)) throw Error('A/B source changed during queue');
      if (Date.now() < reruns.bankTimeline(OUT, { partial: true }).end) throw Error('Clock precedes last receipt (backward clock step)');
      // Preserve stopped attempts before the runner (which refuses an existing output) resumes this ID.
      const artifacts = ['', '.json', '.log', '.rc', '.receipt.json', '.receipts'].filter(s => existsSync(stem + s));
      if (artifacts.length) {
        const archived = join(OUT, 'aborted', step.id + '-' + Date.now());
        mkdirSync(archived, { recursive: true });
        for (const suffix of artifacts) renameSync(stem + suffix, join(archived, step.id + suffix));
      }
      log(`start ${step.id} side=${step.side} build=${pin.builds[step.side]} kind=${step.kind}`);
      const startedAt = new Date().toISOString(), engine = engineVersion();
      if (tripwire && (engine.version !== release.engine.version || engine.build !== release.engine.build)) throw Error('Engine differs from tripwire version/build pin');
      appendFileSync(join(OUT, 'engine-starts.jsonl'), JSON.stringify(reruns.engineRecord({ id: step.id, startedAt, attempt, engine }, 'start', pin.builds)) + '\n');
      log(`ChatGPT engine step=${step.id} attempt=${attempt} version=${engine.version} build=${engine.build}`);
      const folder = stem + '.receipts';
      const observation = { version: 1, intervalMs: 30000, trace, folder,
        load: join(folder, 'load.jsonl'), tasks: Object.fromEntries(call.tasks.map(task => [task, join(folder, 'tasks', task)])) };
      const monitor = observations.monitor(folder);
      let exit;
      try { exit = await execute(call, step.id, false); }
      finally { monitor.close(interrupted ? 'interrupted' : exit ? 'runner-closed' : 'runner-error'); }
      const engineEnd = engineVersion();
      const endedAt = new Date().toISOString();
      appendFileSync(join(OUT, 'engine-starts.jsonl'), JSON.stringify(reruns.engineRecord({ id: step.id, startedAt, endedAt, attempt, engineEnd }, 'end', pin.builds)) + '\n');
      if (tripwire && (engineEnd.version !== release.engine.version || engineEnd.build !== release.engine.build)) throw Error('Engine changed during tripwire step; retained attempt needs review');
      rc = exit.code ?? 130; reason = undefined; let result;
      try {
        if (interrupted || exit.signal) throw Error(`Queue interrupted (${exit.signal || 'signal'})`);
        result = completed(call, step.id, rc, readFileSync(stem + '.log', 'utf8'));
        observation.missing = observations.missingTaskBoundaries(folder, call.tasks);
        log(`observations ${step.id}: ${call.tasks.length - observation.missing.length}/${call.tasks.length} complete; missing=${observation.missing.join(',') || 'none'}`);
        if (observation.missing.length) throw Error('Task observations incomplete: ' + observation.missing.join(', '));
        rc = 0;
      } catch (error) { reason = error.message; if (interrupted) rc = 130; else if (rc === 0) rc = 1; }
      const receipt = { ...execution, ...(execution.tasks !== step.tasks ? { scheduledTasks: step.tasks } : {}), build: pin.builds[step.side], root: call.root, command: [call.command, ...call.args],
        engine, engineEnd, attempt, startedAt, endedAt, observations: observation, runnerRc: exit.code, signal: exit.signal, rc, ...(reason ? { reason } : {}), ...(result ? { result } : {}) };
      atomic(stem + '.receipt.json', JSON.stringify(receipt, null, 2) + '\n');
      atomic(stem + '.rc', rc + '\n');
      reruns.bankTimeline(OUT, { partial: true });
      log(`end ${step.id} runnerRc=${exit.code} rc=${rc}${reason ? ' ' + reason : ''}`);
      if (rc === 0 || interrupted || step.kind !== 'cc-haiku' || attempt > 1) break;
      log(`retry ${step.id} once after: ${reason}`);
    }
    if (rc !== 0) { process.exitCode = rc; return; }
    // Early-stop rule (owner, 2026-10-25): after every completed step, score balanced A/B runs. When 1.5.0 regresses in
    // most groups with data, pause so sleight-arch sanity-checks, traces and fixes. Touch OUT/checkpoint-override to go on.
    if (rerunPlan || index < gateCount) continue; // All four groups must complete before the first-cycle gate.
    const check = spawnSync(process.execPath, [join(base, 'checkpoint.mjs'), OUT], { cwd: roots.B, encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' });
    log(`checkpoint after ${step.id}: exit ${check.status} ${String(check.stdout).trim().split('\n').at(-1)}`);
    if (check.status === 3 && !existsSync(join(OUT, 'checkpoint-override'))) {
      log('queue paused by the early-stop rule; see checkpoint.json');
      process.exitCode = 3; return;
    }
  }
  if (rerunPlan) {
    const result = await reruns.scoreRerun(rerunPlan, roots.B);
    atomic(join(OUT, 'verdict.json'), JSON.stringify(result, null, 2) + '\n');
    reruns.printScore(result, 'RERUN'); process.exitCode = result.exitCode;
    if (result.exitCode) return;
  } else {
    if (!gateChecked && !await gate()) return;
    if (scoringRule && !smoke) {
      const result = await reruns.scoreBankEvidence(OUT, roots.B, allSteps, pin, scoringRule);
      atomic(join(OUT, 'final-verdict.json'), JSON.stringify(result, null, 2) + '\n');
      reruns.printScore(result); process.exitCode = result.exitCode;
      if (result.exitCode) return;
    }
  }
  log('queue complete');
}

async function execute(call, id, planning) {
  const cfg = mkdtempSync('/tmp/lane-claude-');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE')));
  if (tripwire) for (const key of Object.keys(env)) if (key.startsWith('ANTHROPIC') || key.startsWith('SLEIGHT_')) delete env[key];
  Object.assign(env, { ...(tripwire ? { SLEIGHT_RUNTIME: 'engine', SLEIGHT_BENCH_HAND: '0' } : {}), CLAUDE_CONFIG_DIR: cfg, DISABLE_AUTOUPDATER: '1', SLEIGHT_NO_HUB: '1', SLEIGHT_REMOTE_APPROVALS: '0' });
  // These settings belong to this queue, never to an inherited host session.
  delete env.SLEIGHT_TRACE; delete env.SLEIGHT_AB_CONFIG;
  let command = call.command, args = call.args, fd;
  if (!planning) {
    const folder = join(OUT, id + '.receipts'), config = join(folder, 'observe-config.json');
    const files = ['bench/run.mjs', 'bench/fowl/real-gate.mjs', 'bench/fowl/real-gate-setup.mjs'];
    const harnessHashes = Object.fromEntries(files.map(file => {
      const source = readFileSync(join(call.root, file), 'utf8');
      instrumentation.transform(file, source, config); // Refuse drift before launching any runner.
      return [file, hash(source)];
    }));
    atomic(config, JSON.stringify({ root: call.root, folder, trace, tasks: call.tasks, harnessHashes }, null, 2) + '\n');
    env.SLEIGHT_AB_CONFIG = config;
    if (call.native) args = ['--import', join(base, 'instrument.mjs'), ...call.args];
    else {
      const wrapper = join(folder, 'rounds.sh');
      const source = readFileSync(join(call.root, call.args[0]), 'utf8');
      writeFileSync(wrapper, instrumentation.browserWrapper(source, call.root, config), { mode: 0o600 });
      args = [wrapper, ...call.args.slice(1)];
    }
  }
  try {
    const line = commandText(call, cfg) + '\n';
    if (planning) process.stdout.write(line);
    else { fd = openSync(join(OUT, id + '.log'), 'wx'); writeFileSync(fd, line); }
    return await new Promise((resolveExit, reject) => {
      child = spawn(command, args, { cwd: call.root, env, stdio: ['ignore', fd ?? 'inherit', fd ?? 'inherit'] });
      child.once('error', error => {
        if (fd !== undefined) writeFileSync(fd, `spawn failed: ${error.message}\n`);
        else console.error(`spawn failed: ${error.message}`);
        resolveExit({ code: 127, signal: null });
      });
      child.once('close', (code, signal) => { child = undefined; if (planning) process.exitCode = code ?? 130; resolveExit({ code, signal }); });
    });
  } finally { if (fd !== undefined) closeSync(fd); rmSync(cfg, { recursive: true, force: true }); }
}

try { await run(); }
catch (error) { console.error(`queue: ${error.message}`); process.exitCode = interrupted ? 130 : 2; }
finally {
  if (ownerDir && existsSync(join(ownerDir, 'pid')) && readFileSync(join(ownerDir, 'pid'), 'utf8') === String(process.pid)) {
    rmSync(join(ownerDir, 'pid')); rmdirSync(ownerDir);
  }
  releaseGroups?.();
}
NODE
