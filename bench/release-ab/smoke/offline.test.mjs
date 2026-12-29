import { test } from 'node:test';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { estimate, groups, judge, queuePlan, readSmokeSteps, sha, validatePlan } from './policy.mjs';
import { addExclusion } from '../v150/exclusions.mjs';
import { traceExceptions } from './verdict.mjs';
import { simulate } from './bootstrap.mjs';
import { schedule, judgeRerun, loadRerun, prepareRerun, engineRecord, claimRerunGroups } from '../v150/rerun.mjs';
const here = dirname(fileURLToPath(import.meta.url)), p160 = resolve(here, '..');
import { trackTemp } from '../../../scripts/temp-leftovers.mjs';
const bank = realpathSync(trackTemp(mkdtempSync(join(tmpdir(), 'sleight-ab2-'))));
const git = (root, ...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (p, value) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, value); };
const json = p => JSON.parse(readFileSync(p, 'utf8'));
const sampleRows = () => Object.entries(groups).flatMap(([kind, g]) => g.tasks.flatMap(task => ['A', 'B'].flatMap(side =>
  Array.from({ length: g.runs }, () => ({ kind, task, side, seconds: 100, passed: true })))));
function fixture() {
  const W = mkdtempSync(join(bank, 'fixture-')), base = join(W, 'ledger/p160'), source = join(W, 'p160');
  mkdirSync(base, { recursive: true });
  copyFileSync(join(p160, 'paths.mjs'), join(base, 'paths.mjs'));
  for (const f of ['v150/observe.mjs', 'v150/instrument.mjs', 'v150/exclusions.mjs', 'v150/ql2-migration.json', 'v150/scoring-policy.json', 'v150/rerun.mjs', 'v150/score.mjs', 'v150/queue.sh', 'v150/main.steps', 'v150/checkpoint.mjs', 'smoke/policy.mjs', 'smoke/verdict.mjs', 'smoke/smoke.steps', 'night/smoke.command', 'night/ab.command', 'night/after-live.command']) {
    write(join(base, f), readFileSync(join(p160, f), 'utf8').replaceAll('/tmp/sleight-hold', join(W, 'hold')).replaceAll('/tmp/puddle-hold', join(W, 'puddle-hold')).replace('/usr/bin/caffeinate -dims -w $$ &', ': # no host assertions in offline fixtures'));
  }
  write(join(source, 'plugins/version'), '1.4.2');
  mkdirSync(join(source, 'node_modules'));
  write(join(source, '.gitignore'), 'node_modules\nbench/results/\n');
  write(join(source, 'harness.txt'), 'fixed');
  // Deliberately fake the browser grader, not the benchmark runner or real app APIs.
  write(join(source, 'bench/fowl/race-score.mjs'), `import {readFileSync} from 'node:fs'; import {join} from 'node:path';
export function loadRound(p) { return { rows: JSON.parse(readFileSync(join(p,'results.json'))).map(r => ({task:r.task.name,seconds:r.seconds,passed:r.passed})) }; }`);
  git(source, 'init', '-q'); git(source, 'config', 'user.name', 'Offline Fixture'); git(source, 'config', 'user.email', 'fixture@example.invalid');
  const commit = message => { git(source, 'add', '--', 'plugins/version', '.gitignore', 'harness.txt', 'bench/fowl/race-score.mjs'); git(source, 'commit', '-qm', message, '--', 'plugins/version', '.gitignore', 'harness.txt', 'bench/fowl/race-score.mjs'); return git(source, 'rev-parse', 'HEAD'); };
  const old = commit('baseline'); git(source, 'tag', 'baseline142');
  write(join(source, 'plugins/version'), '1.5.0'); const current = commit('candidate');
  const A = join(W, 'a160h'); git(source, 'worktree', 'add', '--detach', A, current); git(A, 'checkout', old, '--', 'plugins/'); git(A, 'commit', '-qm', 'A plugins', '--', 'plugins/');
  const qp = join(base, 'v150/queue.sh');
  let code = readFileSync(qp, 'utf8')
    .replace('observations.monitor(folder)', 'observations.monitor(folder, {sample: () => ({fixture:true})})').replaceAll('df27db01:plugins', 'baseline142:plugins').replace("'df27db01'", "'baseline142'").replaceAll("'/tmp/sleight-hold'", JSON.stringify(join(W, 'hold')))
    .replace(/function engineVersion\(\) \{[\s\S]*?\n\}\n/, `function engineVersion() { return {version:existsSync(join(W,'updated-engine'))?'updated-engine':'fixture-engine',build:'42',plist:'fixture'}; }\n`)
    .replace('async function execute(call, id, planning) {', 'async function originalExecute(call, id, planning) {');
  const fake = `
async function execute(call, id) {
  const taskMonitor = observations.monitor(join(OUT, id + '.receipts'), { step: false, sample: () => ({fixture:true}) });
  if (!process.env.QL1_MISSING_OBSERVATIONS) for (const task of call.tasks) { taskMonitor.startTask(task); taskMonitor.endTask(task); }
  taskMonitor.close();
  if (process.env.QL1_EDIT_OBSERVATION === id) appendFileSync(join(base, process.env.QL1_EDIT_FILE), '\\n// mid-bank drift\\n');
  appendFileSync(join(W,'fake-runs'), id+'\\n');
  if (process.env.AB6_ENGINE_UPDATE_AFTER === id) writeFileSync(join(W,'updated-engine'),'yes');
  if (existsSync(join(W,'stop-before')) && readFileSync(join(W,'stop-before'),'utf8') === id) throw Error('fixture interruption');
  const stepKind = id.startsWith('rerun-') ? id.match(/^rerun-(.+)-[AB]-r[0-9]+$/)[1] : id.startsWith('chrome') ? 'chrome-haiku' : id.startsWith('opus') ? 'chrome-opus' : id.startsWith('race-safari') ? 'safari-haiku' : id.startsWith('race-firefox') ? 'firefox-haiku' : id.startsWith('as3-firefox') ? 'as3-firefox' : id.startsWith('as3') ? 'as3-safari' : id.startsWith('native-') ? 'native-haiku' : 'cc-haiku';
  appendFileSync(join(W,'fake-trials'), JSON.stringify({id,side:call.root===roots.B?'B':'A',kind:stepKind,tasks:call.tasks})+'\\n');
  if (process.env.QL2_FAIL_TASK && call.tasks.includes(process.env.QL2_FAIL_TASK) && (!process.env.QL2_FAIL_ID || process.env.QL2_FAIL_ID === id)) { writeFileSync(join(OUT,id+'.log'), 'FAIL sleight ' + process.env.QL2_FAIL_TASK + ' #1 0s (Fixture setup failed: unavailable)\\n'); return {code:1,signal:null}; }
  const seconds = call.root === roots.B && process.env.AB2_SLOW === stepKind ? 180 : 100;
  if (call.native) {
    const p = join(call.root, 'bench/results', id+'.json'); mkdirSync(dirname(p),{recursive:true});
    writeFileSync(p,JSON.stringify({auth:'login',results:call.tasks.map(task=>({task,arm:'sleight',run:1,groupClean:true,seconds,passed:true}))}));
    writeFileSync(join(OUT,id+'.log'),'results: '+p+'\\n');
  } else {
    const p=join(OUT,id); mkdirSync(p,{recursive:true});
    writeFileSync(join(p,'results.json'),JSON.stringify(call.tasks.map(name=>({task:{name},seconds,passed:true,run:{groupClean:true}}))));
    writeFileSync(join(p,'cleanup.json'),JSON.stringify({browserClosed:true,profileDeleted:true}));
    writeFileSync(join(p,'report.md'),'fixture'); writeFileSync(join(OUT,id+'.log'),'fixture');
  }
  return {code:0,signal:null};
}
`;
  code = code.replace('try { await run(); }', fake + '\ntry { await run(); }'); write(qp, code);
  // Full checkpoint remains a separate fixture subprocess with no production imports.
  write(join(base, 'v150/checkpoint.mjs'), 'process.exitCode=0;');
  const run = (file, args = [], env = {}) => spawnSync('/bin/zsh', [join(base, file), ...args], { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL', env: { ...process.env, SLEIGHT_RELEASE_WORKTREE_ROOT: W, ...env } });
  return { W, base, source, A, old, current, qp, run, out: join(W, 'race-1017/validation-150b'), full: join(W, 'race-1017/validation-150b'), commit };
}
test('main.steps retains the pinned schedule', () => {
  assert.equal(sha(readFileSync(join(p160,'v150/main.steps'))),'77562d2b896957f47e8959223de993fd076a96fba62e19f705ff4e7f7ad74ca2');
});
test('fixed gate has 22 steps, 82 trials, AB and BA in every group', () => {
  const steps = readSmokeSteps(); validatePlan(steps);
  assert.equal(estimate(steps,true).toFixed(1),'55.9');
  assert.equal(steps.length, 22); assert.equal(steps.filter(s => s.side === 'A').length, 11);
  assert.equal(steps.reduce((n, s) => n + s.tasks.split(',').length, 0), 82);
  for (const kind of Object.keys(groups)) {
    const pairs = steps.filter(s => s.kind === kind);
    const orders = [];
    for (let i = 0; i < pairs.length; i += 2) {
      assert.equal(pairs[i].tasks, pairs[i+1].tasks);
      orders.push(pairs[i].side + pairs[i+1].side);
    }
    assert.ok(orders.includes('AB') && orders.includes('BA'), kind);
  }
});
test('group limits are inclusive; each group can stop the gate', () => {
  for (const [kind, g] of Object.entries(groups)) {
    const rows = sampleRows(); for (const r of rows) if (r.side === 'B' && r.kind === kind) r.seconds *= 1 + g.limit;
    assert.equal(judge(rows).pass, true);
    for (const r of rows) if (r.side === 'B' && r.kind === kind) r.seconds += 0.01;
    assert.match(judge(rows).verdicts.find(v => v.kind === kind).reasons.join(), /group total/);
  }
});
test('task 25% rule is advisory, traced or untraced', () => {
  const rows = sampleRows(), target = rows.find(r => r.kind === 'cc-haiku' && r.side === 'B');
  target.seconds = 126;
  assert.equal(judge(rows).pass, true);
  assert.match(judge(rows).verdicts.find(v => v.kind === target.kind).tasks.find(t => t.task === target.task).advisory, /26.0%/);
  assert.equal(judge(rows, new Set([`${target.kind}/${target.task}`])).pass, true);
  target.seconds = 400; assert.equal(judge(rows).pass, false);
});
test('native tolerates one missing passing task, needs four comparable tasks, reports drop by two', () => {
  const rows = sampleRows(), native = rows.filter(r => r.kind === 'native-haiku' && r.side === 'B');
  native[0].passed = false; native[0].seconds = 900;
  let v = judge(rows); assert.equal(v.pass, true); assert.equal(v.verdicts.find(v => v.kind === 'native-haiku').comparableTasks, 4);
  native[1].passed = false;
  v = judge(rows); assert.equal(v.pass, false); assert.match(v.errors.join(), /only 3 of 5/);
  assert.match(v.verdicts.find(v => v.kind === 'native-haiku').reasons.join(), /group passes 5 -> 3/);
  const cc = sampleRows(); cc.find(r => r.kind === 'cc-haiku' && r.side === 'B').passed = false;
  assert.equal(judge(cc).pass, true);
});
test('missing, duplicate, unknown, zero, negative and nonfinite timings fail closed', () => {
  for (const change of [r => r.pop(), r => r.push({...r[0]}), r => r[0].seconds = NaN, r => r[0].seconds = 0, r => r[0].seconds = -1, r => r[0].kind = 'unknown']) {
    const r = sampleRows(); change(r); assert.equal(judge(r).pass, false);
  }
});
test('20,000 empirical null trials pass >=85%; uniform 15% slowdown fails >=90% of Chrome trials', () => {
  const pool=JSON.parse(readFileSync(new URL('./baseline-140.json',import.meta.url)));
  assert.equal(pool.source,'race-1017/validation-140-final'); assert.equal(pool.files.length,26);
  assert.equal(Object.values(pool.cells).flatMap(Object.values).flat().length,110);
  const result = simulate(); console.log('Bootstrap rates: ' + JSON.stringify(result));
  assert.ok(result.nullPassRate >= 0.85, JSON.stringify(result));
  assert.ok(result.chromeDetectionRate >= 0.90, JSON.stringify(result));
});
test('trace evidence keeps identity, hash and path checks for advisory attribution', () => {
  const out = mkdtempSync(join(bank, 'traces-')), identity = { builds: { A: 'a', B: 'b' } };
  const entry = { kind: 'cc-haiku', task: 'cc-list-firefox', cause: 'Recorded delayed turn', evidence: 'trace.txt', sha256: sha('trace') };
  write(join(out, 'trace.txt'), 'trace'); const causes = join(out, 'traced-causes.json');
  write(causes, JSON.stringify({identity,entries:[entry]})); assert.equal(traceExceptions(out, identity).size, 1);
  assert.throws(() => traceExceptions(out, {}), /identity/);
  write(join(out, 'trace.txt'), 'changed'); assert.throws(() => traceExceptions(out, identity), /changed/);
  const outside = join(bank, 'outside'); write(outside, 'trace');
  write(causes, JSON.stringify({identity,entries:[{...entry,evidence:outside}]})); assert.throws(() => traceExceptions(out, identity), /outside/);
});
test('real wrappers dry-run one gate/full queue with no launch artifacts', () => {
  const before = readdirSync(join(p160, 'night'));
  for (const [file, count] of [['smoke.command',22],['after-live.command',138],['ab.command',138]]) {
    const r = spawnSync('/bin/zsh',[join(p160,'night',file),'--dry-run'],{encoding:'utf8', timeout: 30000, killSignal: 'SIGKILL',
      env: { ...process.env, SLEIGHT_RELEASE_WORKTREE_ROOT: bank }});
    assert.equal(r.status,0,r.stderr); assert.equal((r.stdout.match(/^# .* side=/gm)||[]).length,count);
    assert.match(r.stdout, count===22 ? /55\.9 min/ : /356\.0 min/);
    assert.match(r.stdout,/Gate after 22 steps/); assert.match(r.stdout,/Info.plist/);
  }
  assert.deepEqual(readdirSync(join(p160,'night')), before);
});
test('gate-only completion then source advance and dirt: full launcher reuses 22 receipts, 510 unique trials', () => {
  const f = fixture(); const r = f.run('night/smoke.command'); assert.equal(r.status,0,r.stdout+r.stderr);
  const builds = json(join(f.out,'queue-identity.json')).builds;
  assert.equal(readdirSync(f.out).filter(x=>x.endsWith('.receipt.json')).length,22);
  write(join(f.source,'harness.txt'),'later'); f.commit('source advances');
  write(join(f.source,'untracked'),'dirty'); write(join(f.source,'harness.txt'),'dirty too');
  const full = f.run('night/ab.command'); assert.equal(full.status,0,full.stdout+full.stderr);
  assert.deepEqual(json(join(f.out,'queue-identity.json')).builds,builds);
  assert.equal(readdirSync(f.out).filter(x=>x.endsWith('.receipt.json')).length,138);
  const trials = readFileSync(join(f.W,'fake-trials'),'utf8').trim().split('\n').flatMap(line => {
    const s=JSON.parse(line); return s.tasks.map(t=>`${s.kind}/${s.side}/${s.id.match(/-r(\d+)/)[1]}/${t}`);
  });
  assert.equal(trials.length,510); assert.equal(new Set(trials).size,510);
  const again = f.run('night/after-live.command'); assert.equal(again.status,0,again.stdout+again.stderr);
  assert.equal(readFileSync(join(f.W,'fake-runs'),'utf8').trim().split('\n').length,138);
  assert.equal(json(join(f.out,'verdict.json')).pass,true);
  const starts=readFileSync(join(f.out,'engine-starts.jsonl'),'utf8').trim().split('\n').map(JSON.parse).filter(s=>s.phase==='start');
  assert.equal(starts.length,138); assert.equal(new Set(starts.map(s=>s.step)).size,138); assert.equal(starts[0].version,'fixture-engine');
});
test('passing after-live uses one queue; failing gate stops at 22 and names group on resume', () => {
  const f = fixture(); const r = f.run('night/after-live.command',[],{AB2_SLOW:'cc-haiku'});
  assert.equal(r.status,3,r.stdout+r.stderr); assert.match(r.stdout,/SMOKE FAIL: cc-haiku/);
  assert.equal(readdirSync(f.out).filter(x=>x.endsWith('.receipt.json')).length,22);
  const again = f.run('night/after-live.command'); assert.equal(again.status,3,again.stdout+again.stderr);
  assert.equal(readFileSync(join(f.W,'fake-runs'),'utf8').trim().split('\n').length,22);
});
test('existing clean detached B wins with no identity and dirty advanced p160', () => {
  const f = fixture(); git(f.source,'worktree','add','--detach',join(f.W,'b160'),f.current);
  write(join(f.source,'harness.txt'),'later'); f.commit('later source'); write(join(f.source,'untracked'),'dirty');
  const r = f.run('night/smoke.command'); assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(json(join(f.out,'queue-identity.json')).builds.B,f.current);
});
test('partial gate resumes pinned B after source moves; policy hash change refuses', () => {
  const f = fixture(); write(join(f.W,'stop-before'),'native-A-r1-ab');
  assert.notEqual(f.run('night/smoke.command').status,0);
  const original = json(join(f.out,'queue-identity.json')).builds.B;
  write(join(f.W,'stop-before'),''); write(join(f.source,'harness.txt'),'later'); f.commit('later source');
  const again = f.run('night/smoke.command'); assert.equal(again.status,0,again.stdout+again.stderr);
  assert.equal(json(join(f.out,'queue-identity.json')).builds.B,original);
  write(join(f.base,'smoke/policy.mjs'),readFileSync(join(f.base,'smoke/policy.mjs'),'utf8')+'\n');
  assert.equal(f.run('night/smoke.command').status,2);
});
test('altered gate receipt or cleanup blocks full continuation with exit 2', () => {
  const f = fixture(); assert.equal(f.run('night/smoke.command').status,0);
  const p = join(f.out,'chrome-A-r1/cleanup.json'), before = readFileSync(p);
  write(p, JSON.stringify({browserClosed:false,profileDeleted:true})); assert.equal(f.run('night/ab.command').status,2); write(p,before);
  const rp = join(f.out,'native-A-r1-ab.receipt.json'), receipt = readFileSync(rp);
  write(rp, JSON.stringify({...JSON.parse(receipt),build:'0'.repeat(40)})); assert.equal(f.run('night/ab.command').status,2);
});
test('builder refuses local/private p160 disagreement before changing A', () => {
  const f = fixture(); git(f.source,'update-ref','refs/heads/claude/p160',f.current);
  git(f.source,'remote','add','private',f.source);
  write(join(f.source,'harness.txt'),'unpublished'); f.commit('unpublished local');
  const before=git(f.A,'rev-parse','HEAD');
  const builder=join(f.W,'mk-a160h.sh');
  write(builder,readFileSync(join(p160,'mk-a160h.sh'),'utf8'));
  const r=spawnSync('/bin/zsh',[builder],{encoding:'utf8', timeout: 30000, killSignal: 'SIGKILL',
    env: { ...process.env, SLEIGHT_RELEASE_REPO_ROOT: f.source, SLEIGHT_RELEASE_WORKTREE_ROOT: f.W }});
  assert.equal(r.status,2,r.stdout+r.stderr); assert.match(r.stderr,/local p160 and private\/claude\/p160 differ/);
  assert.equal(git(f.A,'rev-parse','HEAD'),before);
});
test('p160 must be clean for a new pin; existing attached or dirty B is refused', () => {
  const f = fixture(); write(join(f.source,'untracked'),'dirt');
  assert.equal(f.run('night/smoke.command').status,2);
  git(f.source,'worktree','add','--detach',join(f.W,'b160'),f.current);
  git(join(f.W,'b160'),'switch','-c','attached');
  assert.equal(f.run('night/smoke.command').status,2);
  git(join(f.W,'b160'),'checkout','--detach'); write(join(f.W,'b160','untracked'),'dirt');
  assert.equal(f.run('night/smoke.command').status,2);
});
test('night commands keep caffeinate tied to their pid and have no tee pipeline', () => {
  for (const f of ['ab','smoke','after-live']) {
    const code=readFileSync(join(p160,`night/${f}.command`),'utf8');
    assert.equal(code.split('\n')[1], "trap '' HUP");
    assert.match(code,/\/usr\/bin\/caffeinate -dims -w \$\$ &/);
    assert.doesNotMatch(code,/\btee\b/);
  }
});
test('fresh after-live passes its gate and continues through one 138-step queue', () => {
  const f=fixture();
  const rule = json(join(p160, 'v150/scoring-policy.json'));
  const r=f.run('night/after-live.command');
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(json(join(f.out,'queue-identity.json')).scoringPolicyHash,sha(JSON.stringify(rule)));
  assert.deepEqual(json(join(f.out,'scoring-policy.json')),rule);
  assert.equal(json(join(f.out,'final-verdict.json')).exitCode,0);
  assert.deepEqual(json(join(f.out,'final-verdict.json')).engines,[{version:'fixture-engine',build:'42'}]);
  assert.deepEqual(json(join(f.out,'final-verdict.json')).aborted['chrome-haiku'],{A:0,B:0});
  mkdirSync(join(f.base,'reruns'));
  prepareRerun('from-first','validation-150b',selection(),{base:join(f.base,'v150'),W:f.W});
  const rerun=f.run('v150/queue.sh',['--rerun','from-first']);
  assert.equal(rerun.status,0,rerun.stdout+rerun.stderr);
  assert.equal(readFileSync(join(f.W,'fake-runs'),'utf8').trim().split('\n').length,148);
  assert.equal(json(join(f.out,'verdict.json')).pass,true);
  assert.equal(readFileSync(join(f.out,'engine-starts.jsonl'),'utf8').trim().split('\n').length,276);
});
console.log(`Offline fixture bank: ${bank}`);

test('all groups allow one lost pass and exclude unpaired tasks; two lost passes regress', () => {
  for (const [kind, group] of Object.entries(groups)) {
    const rows = sampleRows(), B = rows.filter(r => r.kind === kind && r.side === 'B');
    B[0].passed = false; B[0].seconds = 10000;
    if (group.runs === 1) assert.equal(judge(rows).pass, true, kind);
    else { B[0].seconds = 100; assert.equal(judge(rows).pass, true, kind); }
    B[1].passed = false;
    assert.match(judge(rows).verdicts.find(v => v.kind === kind).reasons.join(), /group passes/);
  }
});
test('no passing B group blocks scoring with exit 2 and names its floor', () => {
  for (const kind of Object.keys(groups)) {
    const rows = sampleRows(); rows.filter(r => r.kind === kind && r.side === 'B').forEach(r => r.passed = false);
    const result = judge(rows); assert.equal(result.pass, false); assert.match(result.errors.join(), new RegExp(kind));
    assert.equal(result.verdicts.find(v => v.kind === kind).bTotal, 0);
  }
});
test('flake-injected empirical null: 20,000 trials at 0.5, 1 and 2 percent', () => {
  for (const rate of [0.005, 0.01, 0.02]) {
    const result = simulate(20000, 0x1026140, rate); console.log('Flake rates: ' + JSON.stringify(result));
    assert.ok(result.nullPassRate > (rate === 0.02 ? 0.75 : 0.80), JSON.stringify(result));
    assert.ok(result.chromeDetectionRate > 0.90, JSON.stringify(result));
  }
});
const exampleRule = () => ({ version: 1, statistic: 'passing-median', passDrop: 2, missingTaskAllowance: 1,
  limits: { 'chrome-haiku': 0.08 }, aggregate: { mode: 'any', minimumGroups: 1 } });
const firstChrome = () => Array.from({length: 5}, (_, i) => (i%2 ? ['B','A'] : ['A','B']).map(side =>
  ({id:`chrome-${side}-r${i+1}`,side,kind:'chrome-haiku',tasks:'form-travel,form-settings,demoid'}))).flat();
const selection = () => ({tasks:{'chrome-haiku':['form-travel','form-settings']},groups:[],counts:{'chrome-haiku':5}});
function firstBank(f) {
  const out = join(f.W,'race-1017','first-fixture'), steps = firstChrome(), rule = exampleRule();
  write(join(out,'schedule.json'), JSON.stringify(steps)); write(join(out,'scoring-policy.json'), JSON.stringify(rule));
  const engine = {version:'fixture-engine',build:'42',plist:'fixture'}, records = [];
  const startedAt = new Date(Date.now() - 60000).toISOString();
  for (const step of steps) {
    const receipt = {...step, attempt:1, startedAt, endedAt:startedAt, engine, engineEnd:engine, rc:0, runnerRc:0, result:join(out,'schedule.json')};
    write(join(out,step.id+'.receipt.json'),JSON.stringify(receipt)); write(join(out,step.id+'.rc'),'0\n');
    records.push(...['start','end'].map(phase=>engineRecord(receipt,phase,{})));
  }
  write(join(out,'engine-starts.jsonl'),records.map(JSON.stringify).join('\n')+'\n');
  write(join(out,'queue-identity.json'), JSON.stringify({observation:{trace:true},startedAt,stepsHash:sha(JSON.stringify(steps)),scoringPolicyHash:sha(JSON.stringify(rule))}));
  prepareRerun('two-chrome','first-fixture',selection(),{base:join(f.base,'v150'),W:f.W});
  return {out,config:join(f.base,'reruns/two-chrome/rerun.json')};
}
test('partial ABBA preserves first counts and affected groups expand fully', () => {
  const s = schedule(selection(),firstChrome());
  assert.equal(s.length,10); assert.equal(s.reduce((n,s)=>n+s.tasks.split(',').length,0),20);
  assert.equal(s.map(s=>s.side).join(''),'ABBAABBAAB');
  assert.ok(s.every(s=>s.tasks==='form-travel,form-settings'));
  const affected = schedule({...selection(),groups:['chrome-haiku']},firstChrome());
  assert.ok(affected.every(s=>s.tasks==='form-travel,form-settings,demoid'));
  assert.throws(()=>schedule({...selection(),counts:{'chrome-haiku':3}},firstChrome()),/first A\/B counts/);
  assert.throws(()=>schedule({...selection(),tasks:{'chrome-haiku':['unknown']}},firstChrome()),/Unknown/);
});
test('frozen scorer: timing, pass loss, floor, extra samples and majority remain exact', () => {
  const steps=schedule(selection(),firstChrome()), rule=exampleRule();
  const rows=steps.flatMap(s=>s.tasks.split(',').map(task=>({kind:s.kind,task,side:s.side,seconds:100,passed:true})));
  assert.equal(judgeRerun(rows,steps,rule).exitCode,0);
  rows.filter(r=>r.side==='B').forEach(r=>r.seconds=109);
  assert.equal(judgeRerun(rows,steps,rule).exitCode,3);
  rows.forEach(r=>r.seconds=100); rows.filter(r=>r.side==='B').slice(0,2).forEach(r=>r.passed=false);
  assert.equal(judgeRerun(rows,steps,rule).exitCode,3);
  rows.filter(r=>r.side==='B').forEach(r=>r.passed=false);
  assert.equal(judgeRerun(rows,steps,rule).exitCode,2);
  assert.equal(judgeRerun([...rows,{...rows[0]}],steps,rule).exitCode,2);
  assert.equal(judgeRerun(rows,steps,{...rule,aggregate:{mode:'majority',minimumGroups:3}}).exitCode,2);
});
test('selection template dry-run exits 0 and requires a pinned first bank for execution', () => {
  const code=readFileSync(join(p160,'v150/queue.sh'),'utf8'); assert.doesNotMatch(code,/import\(['"]bench\/run/);
  const f = fixture(), sample = json(join(p160, 'reruns/sample-chrome/rerun.json'));
  sample.first.bank = 'absent-preview-bank';
  write(join(f.base, 'reruns/sample-chrome/rerun.json'), JSON.stringify(sample));
  const r=f.run('v150/queue.sh',['--rerun','sample-chrome','--dry-run']);
  assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/10 steps; no runners executed/); assert.match(r.stdout,/20 trials/);
  assert.match(r.stdout,/Selection preview/);
  // Refusal happens during manifest validation, before output ownership or pinB.
  assert.throws(()=>loadRerun('sample-chrome',{base:join(f.base,'v150'),W:f.W}),/First A\/B policy has not been pinned/);
  assert.throws(()=>loadRerun('../sample-chrome',{base:join(p160,'v150'),W:f.W}),/Invalid rerun name/);
});
test('partial queue uses separate bank, scores frozen rule, resumes, refuses tampering', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); const first=firstBank(f);
  const options=['--rerun','two-chrome'];
  const r=f.run('v150/queue.sh',options); assert.equal(r.status,0,r.stdout+r.stderr);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome');
  assert.equal(readdirSync(out).filter(f=>f.endsWith('.receipt.json')).length,10);
  assert.equal(existsSync(f.out),false); assert.equal(json(join(out,'verdict.json')).pass,true);
  assert.equal(f.run('v150/queue.sh',options).status,0);
  assert.equal(readFileSync(join(f.W,'fake-runs'),'utf8').trim().split('\n').length,10);
  const config=json(first.config); config.rule.limits['chrome-haiku']=0.5; write(first.config,JSON.stringify(config));
  assert.equal(f.run('v150/queue.sh',options).status,2);
});
test('partial queue stops for regression, missing cleanup and changed first policy', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); const first=firstBank(f), options=['--rerun','two-chrome'];
  const r=f.run('v150/queue.sh',options,{AB2_SLOW:'chrome-haiku'}); assert.equal(r.status,3,r.stdout+r.stderr);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome');
  write(join(out,'rerun-chrome-haiku-B-r1/cleanup.json'),JSON.stringify({browserClosed:false}));
  assert.equal(f.run('v150/queue.sh',options).status,2);
  write(join(first.out,'scoring-policy.json'),JSON.stringify({...exampleRule(),passDrop:3}));
  assert.equal(f.run('v150/queue.sh',options).status,2);
});

test('named B rebuild preserves first worktree; named A rebuild follows changed harness', () => {
  const f=fixture(), B=join(f.W,'b160');
  git(f.source,'worktree','add','--detach',B,f.current);
  write(join(f.source,'plugins/version'),'fixed candidate'); write(join(f.source,'harness.txt'),'new harness');
  const fixed=f.commit('fix and harness');
  const builder=join(f.W,'mk-b160.sh');
  write(builder,readFileSync(join(p160,'mk-b160.sh'),'utf8'));
  const builderEnv = { ...process.env, SLEIGHT_RELEASE_REPO_ROOT: f.source, SLEIGHT_RELEASE_WORKTREE_ROOT: f.W };
  const r=spawnSync('/bin/zsh',[builder,fixed],{encoding:'utf8', timeout: 30000, killSignal: 'SIGKILL', env: builderEnv }); assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(git(B,'rev-parse','HEAD'),fixed); assert.equal(git(B,'branch','--show-current'),'');
  assert.equal(git(join(f.W,'b160-'+f.current),'rev-parse','HEAD'),f.current);
  const A=join(f.W,'mk-a160h.sh');
  write(A,readFileSync(join(p160,'mk-a160h.sh'),'utf8').replaceAll('df27db01','baseline142'));
  const a=spawnSync('/bin/zsh',[A,'--commit',fixed],{encoding:'utf8', timeout: 30000, killSignal: 'SIGKILL', env: builderEnv }); assert.equal(a.status,0,a.stdout+a.stderr);
  assert.equal(git(f.A,'rev-parse','HEAD~1'),fixed);
  assert.equal(git(f.A,'rev-parse','HEAD:plugins'),git(f.source,'rev-parse','baseline142:plugins'));
  assert.equal(git(f.A,'diff','--name-only','HEAD',fixed,'--','.',':!plugins'),'');
  const before=git(B,'rev-parse','HEAD'); write(join(B,'untracked'),'dirty');
  assert.notEqual(spawnSync('/bin/zsh',[builder,f.current],{encoding:'utf8', timeout: 30000, killSignal: 'SIGKILL', env: builderEnv }).status,0); assert.equal(git(B,'rev-parse','HEAD'),before);
});
test('first rule must be pinned; source identity, count edits and saved rule edits refuse', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); const first=firstBank(f), options=['--rerun','two-chrome'];
  const identity=readFileSync(join(first.out,'queue-identity.json'));
  write(join(first.out,'queue-identity.json'),JSON.stringify({...JSON.parse(identity),scoringPolicyHash:'0'.repeat(64)}));
  assert.equal(f.run('v150/queue.sh',options).status,2); assert.equal(existsSync(join(f.W,'fake-runs')),false);
  write(join(first.out,'queue-identity.json'),identity);
  const config=readFileSync(first.config), modified=JSON.parse(config); modified.counts['chrome-haiku']=3;
  write(first.config,JSON.stringify(modified)); assert.equal(f.run('v150/queue.sh',options).status,2);
  write(first.config,config); assert.equal(f.run('v150/queue.sh',options).status,0);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome');
  write(join(out,'scoring-policy.json'),JSON.stringify({...exampleRule(),passDrop:5}));
  assert.equal(f.run('v150/queue.sh',options).status,2);
});

test('engine update during one uninterrupted queue records each step and exits 2 naming both', () => {
  const f = fixture();
  const r = f.run('night/ab.command', [], { AB6_ENGINE_UPDATE_AFTER: 'chrome-A-r1' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  const records = readFileSync(join(f.out, 'engine-starts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const starts = records.filter(s=>s.phase==='start');
  assert.equal(records.length,276);
  assert.equal(json(join(f.out, 'chrome-A-r1.receipt.json')).engineEnd.version,'updated-engine');
  assert.equal(starts.length, 138); assert.equal(new Set(starts.map(s => s.step)).size, 138);
  assert.equal(starts[0].version, 'fixture-engine'); assert.ok(starts.slice(1).every(s => s.version === 'updated-engine'));
  assert.match(r.stdout + r.stderr, /fixture-engine build 42/); assert.match(r.stdout + r.stderr, /updated-engine build 42/);
  for (const s of starts) assert.equal(json(join(f.out, s.step + '.receipt.json')).engine.version, s.version);
});

test('last-step engine update records engineEnd and makes a finished rerun unscorable', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
  const r=f.run('v150/queue.sh',['--rerun','two-chrome'],{AB6_ENGINE_UPDATE_AFTER:'rerun-chrome-haiku-B-r5'});
  assert.equal(r.status,2,r.stdout+r.stderr);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome');
  const receipt=json(join(out,'rerun-chrome-haiku-B-r5.receipt.json'));
  assert.equal(receipt.engine.version,'fixture-engine'); assert.equal(receipt.engineEnd.version,'updated-engine');
  assert.match(r.stdout+r.stderr,/fixture-engine build 42/); assert.match(r.stdout+r.stderr,/updated-engine build 42/);
});
test('real queue interruption prevents R2 launch across banks, then R1 resumes before R2', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
  const r1=['--rerun','two-chrome'], stop='rerun-chrome-haiku-B-r1';
  write(join(f.W,'stop-before'),stop);
  assert.equal(f.run('v150/queue.sh',r1).status,2);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome'), pin=json(join(out,'queue-identity.json'));
  const original=readFileSync(join(out,'rerun-chrome-haiku-A-r1.receipt.json'),'utf8');
  // Another first bank still shares the group admission boundary.
  const other=join(f.W,'race-1017/other-first'); mkdirSync(other);
  for (const file of readdirSync(join(f.W,'race-1017/first-fixture'))) copyFileSync(join(f.W,'race-1017/first-fixture',file),join(other,file));
  prepareRerun('R2','other-first',selection(),{base:join(f.base,'v150'),W:f.W});
  let r=f.run('v150/queue.sh',['--rerun','R2']); assert.equal(r.status,2,r.stdout+r.stderr); assert.match(r.stderr,/unfinished rerun.*chrome-haiku/);
  assert.equal(existsSync(join(f.W,'race-1017/validation-150b-rerun-R2')),false);
  write(join(f.W,'stop-before'),''); r=f.run('v150/queue.sh',r1); assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(json(join(out,'queue-identity.json')).startedAt,pin.startedAt);
  assert.equal(readFileSync(join(out,'rerun-chrome-haiku-A-r1.receipt.json'),'utf8'),original);
  assert.equal(readFileSync(join(out,'engine-starts.jsonl'),'utf8').trim().split('\n').map(JSON.parse).filter(s=>s.step==='rerun-chrome-haiku-A-r1'&&s.phase==='start').length,1);
  r=f.run('v150/queue.sh',['--rerun','R2']); assert.equal(r.status,0,r.stdout+r.stderr);
});
test('resume refuses another unfinished rerun and a backward clock before execution', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
  const options=['--rerun','two-chrome']; write(join(f.W,'stop-before'),'rerun-chrome-haiku-B-r1');
  assert.equal(f.run('v150/queue.sh',options).status,2);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome');
  prepareRerun('R2','first-fixture',selection(),{base:join(f.base,'v150'),W:f.W});
  const other=join(f.W,'race-1017/validation-150b-rerun-R2'); mkdirSync(other);
  for (const file of ['queue-identity.json','schedule.json','rerun.json']) copyFileSync(join(out,file),join(other,file));
  let r=f.run('v150/queue.sh',options); assert.equal(r.status,2); assert.match(r.stderr,/unfinished rerun/);
  // Remove only this private test fixture so the next refusal tests time alone.
  rmSync(other,{recursive:true});
  const receiptPath=join(out,'rerun-chrome-haiku-A-r1.receipt.json'), receipt=json(receiptPath);
  receipt.endedAt=new Date(Date.now()+30000).toISOString(); write(receiptPath,JSON.stringify(receipt));
  const before=readFileSync(join(f.W,'fake-runs'),'utf8');
  r=f.run('v150/queue.sh',options); assert.equal(r.status,2,r.stdout+r.stderr); assert.match(r.stderr,/backward clock step/);
  assert.equal(readFileSync(join(f.W,'fake-runs'),'utf8'),before);
});
test('dirty B pin leaves no bank and a clean retry of the same rerun succeeds', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
  const B=join(f.W,'b160'), options=['--rerun','two-chrome'];
  git(f.source,'worktree','add','--detach',B,f.current);
  write(join(B,'untracked'),'dirty');
  const failed=f.run('v150/queue.sh',options);
  assert.equal(failed.status,2,failed.stdout+failed.stderr); assert.match(failed.stderr,/clean detached worktree/);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome');
  assert.equal(existsSync(out),false); assert.equal(existsSync(join(f.W,'fake-runs')),false);
  rmSync(join(B,'untracked'));
  const retry=f.run('v150/queue.sh',options); assert.equal(retry.status,0,retry.stdout+retry.stderr);
  assert.equal(readFileSync(join(f.W,'fake-runs'),'utf8').trim().split('\n').length,10);
});
test('manifest-less abandoned bank is named without blocking rerun admission', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
  mkdirSync(join(f.W,'race-1017/validation-150b-rerun-failed-pin'));
  const r=f.run('v150/queue.sh',['--rerun','two-chrome']);
  assert.equal(r.status,0,r.stdout+r.stderr); assert.match(r.stderr,/validation-150b-rerun-failed-pin: no rerun.json; skipped/);
});
test('failure saving the bank schedule leaves its manifest and the same rerun can resume', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
  const original=readFileSync(f.qp,'utf8'), options=['--rerun','two-chrome'];
  write(f.qp,original.replace("else atomic(path, JSON.stringify(value, null, 2) + '\\n');",
    "else { if (file === 'schedule.json') throw Error('fixture schedule write failure'); atomic(path, JSON.stringify(value, null, 2) + '\\n'); }"));
  const failed=f.run('v150/queue.sh',options);
  assert.equal(failed.status,2,failed.stdout+failed.stderr); assert.match(failed.stderr,/fixture schedule write failure/);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome');
  assert.equal(json(join(out,'rerun.json')).version,1); assert.equal(existsSync(join(out,'queue-identity.json')),false);
  assert.equal(existsSync(join(f.W,'fake-runs')),false);
  write(f.qp,original);
  const resumed=f.run('v150/queue.sh',options); assert.equal(resumed.status,0,resumed.stdout+resumed.stderr);
});
test('claims record the holder, name it on refusal and tolerate an already removed claim on release', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
  const plan=loadRerun('two-chrome',{base:join(f.base,'v150'),W:f.W}), release=claimRerunGroups(plan);
  const claim=join(f.W,'race-1017/.rerun-group-chrome-haiku');
  assert.deepEqual(json(join(claim,'holder.json')),{pid:process.pid,bank:plan.out});
  assert.throws(()=>claimRerunGroups(plan),error=>error.message.includes(claim)&&error.message.includes(`holder pid ${process.pid}`));
  rmSync(claim,{recursive:true}); assert.doesNotThrow(release); assert.doesNotThrow(release);
});
test('resume drops an unreceipted torn end line, preserves its start and reruns the step', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f);
  const options=['--rerun','two-chrome'], stop='rerun-chrome-haiku-B-r1';
  write(join(f.W,'stop-before'),stop);
  assert.equal(f.run('v150/queue.sh',options).status,2);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome'), path=join(out,'engine-starts.jsonl');
  const before=readFileSync(path,'utf8'), start=JSON.parse(before.trim().split('\n').at(-1));
  assert.equal(start.step,stop); assert.equal(start.phase,'start');
  const fragment=JSON.stringify({...start,phase:'end',at:new Date().toISOString()}).slice(0,-20);
  write(path,before+fragment); assert.equal(existsSync(join(out,stop+'.receipt.json')),false);
  write(join(f.W,'stop-before'),'');
  const r=f.run('v150/queue.sh',options); assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(readFileSync(path+'.torn','utf8'),fragment+'\n');
  assert.ok(readFileSync(path,'utf8').startsWith(before));
  assert.match(readFileSync(join(out,'queue.log'),'utf8'),/Dropped torn.*without a matching receipt.*step will rerun/);
  assert.equal(readFileSync(join(f.W,'fake-runs'),'utf8').trim().split('\n').filter(id=>id===stop).length,2);
});
test('resume refuses receipt-referenced or interior torn lines and repairs only a missing newline', () => {
  const f=fixture(); mkdirSync(join(f.base,'reruns')); firstBank(f); const options=['--rerun','two-chrome'];
  assert.equal(f.run('v150/queue.sh',options).status,0);
  const out=join(f.W,'race-1017/validation-150b-rerun-two-chrome'), path=join(out,'engine-starts.jsonl');
  const before=readFileSync(path,'utf8'), lines=before.trim().split('\n'); lines[lines.length-1]=lines.at(-1).slice(0,-20);
  write(path,lines.join('\n'));
  const torn=readFileSync(path,'utf8'), r=f.run('v150/queue.sh',options);
  assert.equal(r.status,2,r.stdout+r.stderr); assert.match(r.stderr,/referenced by a receipt/);
  assert.equal(readFileSync(path,'utf8'),torn); assert.equal(existsSync(path+'.torn'),false);
  write(path,before.trimEnd()); assert.equal(f.run('v150/queue.sh',options).status,0); assert.equal(readFileSync(path,'utf8'),before);
  write(path,'{torn\n'+before); const refused=f.run('v150/queue.sh',options); assert.equal(refused.status,2);
  assert.match(refused.stderr,/Malformed.*before last line/); assert.equal(existsSync(path+'.torn'),false);
});
test('engine plutil timeout fails closed without executing a runner', () => {
  const f=fixture();
  // Exercise the production reader with a deterministic timeout error, never host plutil.
  const production=readFileSync(join(p160,'v150/queue.sh'),'utf8').match(/function engineVersion\(\) \{[\s\S]*?\n\}\n/)[0];
  assert.match(production,/timeout: 10000/);
  let code=readFileSync(f.qp,'utf8').replace(/function engineVersion\(\) \{[^\n]*\}\n/,production.replace("execFileSync('/usr/bin/plutil',",'fixtureTimeout('));
  code=code.replace('try { await run(); }',"function fixtureTimeout(args, options) { if(options.timeout!==10000) throw Error('missing timeout'); throw Error('ETIMEDOUT'); }\ntry { await run(); }");
  write(f.qp,code); const r=f.run('night/smoke.command');
  assert.equal(r.status,2,r.stdout+r.stderr); assert.match(r.stdout+r.stderr,/Engine read failed.*10 s timeout.*ETIMEDOUT/);
  assert.equal(existsSync(join(f.W,'fake-runs')),false);
});
test('backward clock during execute saves the receipt and stops before a second runner', () => {
  const f=fixture();
  write(f.qp,readFileSync(f.qp,'utf8').replace('const endedAt = new Date().toISOString()',
    'const endedAt = new Date(Date.parse(startedAt)-1000).toISOString()'));
  const r=f.run('night/smoke.command'); assert.equal(r.status,2,r.stdout+r.stderr);
  assert.match(r.stdout+r.stderr,/backward clock step/);
  assert.equal(readFileSync(join(f.W,'fake-runs'),'utf8').trim().split('\n').length,1);
});


test('QL2 failed task exclusion resumes the same step and skips both sides only', () => {
  const f = fixture(), name = 'validation-150f-ql2', args = ['--bank', name];
  const out = join(f.W, 'race-1017', name), target = 'textedit-two-windows';
  const failed = f.run('v150/queue.sh', args, { QL2_FAIL_TASK: target, QL2_FAIL_ID: 'native-B-r1-ab' });
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  const identity = readFileSync(join(out, 'queue-identity.json'), 'utf8'), scheduleBytes = readFileSync(join(out, 'schedule.json'), 'utf8');
  const goodReceipt = readFileSync(join(out, 'chrome-A-r1.receipt.json'), 'utf8');
  const exclude = f.run('v150/queue.sh', [...args, '--exclude', target, '--kind', 'native-haiku', '--reason', 'Fixture cannot run tonight']);
  assert.equal(exclude.status, 0, exclude.stdout + exclude.stderr);
  const entries = json(join(out, 'exclusions.json')).entries;
  assert.equal(entries[0].fromStep, 'native-B-r1-ab'); assert.deepEqual(entries[0].sides, ['A', 'B']);
  const resumed = f.run('v150/queue.sh', args);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.equal(readFileSync(join(out, 'queue-identity.json'), 'utf8'), identity);
  assert.equal(readFileSync(join(out, 'schedule.json'), 'utf8'), scheduleBytes);
  assert.equal(readFileSync(join(out, 'chrome-A-r1.receipt.json'), 'utf8'), goodReceipt);
  const trials = readFileSync(join(f.W, 'fake-trials'), 'utf8').trim().split('\n').map(JSON.parse);
  const replay = trials.slice(trials.findIndex(s => s.id === 'native-B-r1-ab') + 1);
  assert.ok(replay.every(s => !s.tasks.includes(target)));
  assert.deepEqual(json(join(out, 'native-B-r1-ab.receipt.json')).tasks, 'textedit-replace-save,textedit-insert-line');
  const final = json(join(out, 'final-verdict.json'));
  assert.equal(final.taskExclusions.length, 1);
  assert.ok(final.verdicts.find(v => v.kind === 'native-haiku').tasks.every(t => t.task !== target));
  assert.equal(readdirSync(join(out, 'aborted')).filter(s => s.startsWith('native-B-r1-ab-')).length, 1);
  const status = spawnSync(process.execPath, [join(f.base, 'v150/score.mjs'), '--release-status', out, join(f.W, 'b160')], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(status.status, 3, status.stdout + status.stderr);
  assert.match(status.stdout, /dropped A: 1 samples, 1 passes/);
  assert.match(status.stdout, /RELEASE BLOCKED: native-haiku/);
  assert.match(status.stdout, /EXCLUDED textedit-two-windows.*Fixture cannot run tonight/);
  assert.equal(f.run('v150/queue.sh', args).status, 0);
  assert.ok(json(join(out, 'native-A-r1-ab.receipt.json')).tasks.split(',').includes(target));
  write(join(f.W, 'b160/bench/validation/validation-140.mjs'), `import {readFileSync} from 'node:fs'; import {join} from 'node:path';
export function readRows(path, type) { const raw=JSON.parse(readFileSync(type==='browser'?join(path,'results.json'):path)); return (type==='browser'?raw:raw.results).map(r=>({task:typeof r.task==='string'?r.task:r.task.name,passed:r.passed,seconds:r.seconds})); }`);
  copyFileSync(join(p160, 'v150/checkpoint.mjs'), join(f.base, 'v150/checkpoint.mjs'));
  const checkpoint = spawnSync(process.execPath, [join(f.base, 'v150/checkpoint.mjs'), out, join(f.W, 'b160')], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(checkpoint.status, 0, checkpoint.stdout + checkpoint.stderr);
  const checked = json(join(out, 'checkpoint.json'));
  assert.equal(checked.taskExclusions[0].task, target);
  assert.equal(checked.verdicts.find(v => v.kind === 'native-haiku').tasksScored, 9);
});

test('QL2 single-task skip receipts retain the five-task CC floor', () => {
  const f = fixture(), name = 'validation-150f-ql2-skip', args = ['--bank', name], out = join(f.W, 'race-1017', name);
  assert.equal(f.run('v150/queue.sh', args, { QL2_FAIL_TASK: 'cc-list-firefox' }).status, 1);
  const pin = readFileSync(join(out, 'queue-identity.json'), 'utf8');
  const r = f.run('v150/queue.sh', [...args, '--exclude', 'cc-list-firefox', '--kind', 'cc-haiku', '--reason', 'Fixture failure']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const resumed = f.run('v150/queue.sh', args);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.match(resumed.stdout, /cc-haiku:/);
  for (const side of ['A', 'B']) {
    const receipt = json(join(out, `cc-list-firefox-${side}-r1.receipt.json`));
    assert.equal(receipt.outcome, 'excluded'); assert.equal(receipt.runnerRc, null);
    assert.equal(receipt.result, undefined); assert.equal(receipt.rc, 0);
  }
  assert.equal(readFileSync(join(out, 'queue-identity.json'), 'utf8'), pin);
  const trials = readFileSync(join(f.W, 'fake-trials'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(trials.filter(s => s.tasks.includes('cc-list-firefox')).length, 2); // The original attempt plus one retry.
  assert.ok(trials.some(s => s.tasks.includes('cc-new-tab-safari')));
  assert.equal(json(join(out, 'verdict.json')).pass, true);
});

test('QL2 initialization freezes a bank but exclusion still needs a recorded failure', () => {
  const f = fixture(), name = 'validation-150f-ql2-initialize', args = ['--bank', name], out = join(f.W, 'race-1017', name);
  const init = f.run('v150/queue.sh', [...args, '--initialize']);
  assert.equal(init.status, 0, init.stdout + init.stderr); assert.equal(existsSync(join(f.W, 'fake-runs')), false);
  mkdirSync(join(out, '.queue-owner'));
  assert.equal(f.run('v150/queue.sh', [...args, '--exclude', 'word-memo', '--kind', 'native-haiku', '--reason', 'Cannot run']).status, 2);
  assert.equal(existsSync(join(out, 'exclusions.json')), false); rmSync(join(out, '.queue-owner'), { recursive: true });
  assert.equal(f.run('v150/queue.sh', [...args, '--exclude', 'word-memo', '--kind', 'native-haiku', '--reason', 'No failure']).status, 2);
  assert.equal(f.run('v150/queue.sh', args, {QL2_FAIL_TASK:'word-memo'}).status, 1);
  const excluded = f.run('v150/queue.sh', [...args, '--exclude', 'word-memo', '--kind', 'native-haiku', '--reason', 'Cannot run']);
  assert.equal(excluded.status, 0, excluded.stdout + excluded.stderr);
  assert.equal(json(join(out, 'exclusions.json')).entries[0].fromStep, 'native-B-r1-ba');
  const run = f.run('v150/queue.sh', args);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const receipt = json(join(out, 'native-B-r1-ba.receipt.json'));
  assert.equal(receipt.tasks, 'textedit-notes-table'); assert.equal(receipt.scheduledTasks, 'word-memo,textedit-notes-table');
});

test('QL2 queue requires explicit exact-code migration, then resumes without replay', async () => {
  const f = fixture(), name = 'validation-150f-ql2-migrate', args = ['--bank', name], out = join(f.W, 'race-1017', name);
  write(join(f.W, 'stop-before'), 'native-A-r1-ab');
  assert.equal(f.run('v150/queue.sh', args).status, 2);
  const file = join(out, 'queue-identity.json'), current = json(file), recipe = json(join(f.base, 'v150/ql2-migration.json'));
  recipe.new = Object.fromEntries(Object.keys(recipe.old).map(k => [k, current[k]]));
  write(join(f.base, 'v150/ql2-migration.json'), JSON.stringify(recipe));
  const old = { ...current, ...recipe.old }; write(file, JSON.stringify(old, null, 2) + '\n');
  const oldBytes = readFileSync(file, 'utf8'), doneBytes = readFileSync(join(out, 'chrome-A-r1.receipt.json'), 'utf8');
  assert.equal(f.run('v150/queue.sh', args).status, 2);
  const migrate = f.run('v150/queue.sh', [...args, '--migrate-tooling', '--reason', 'Adopt QL2 exclusions']);
  assert.equal(migrate.status, 0, migrate.stdout + migrate.stderr);
  assert.match(readFileSync(join(out, 'queue.log'), 'utf8'), /tooling migration QL2/);
  assert.equal(readFileSync(file, 'utf8'), oldBytes);
  write(join(f.W, 'stop-before'), '');
  const resumed = f.run('v150/queue.sh', args);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.equal(readFileSync(join(out, 'chrome-A-r1.receipt.json'), 'utf8'), doneBytes);
  assert.equal(readFileSync(join(f.W, 'fake-runs'), 'utf8').trim().split('\n').filter(id => id === 'chrome-A-r1').length, 1);
  const score = spawnSync(process.execPath, [join(f.base, 'v150/score.mjs'), out, join(f.W, 'b160')], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(score.status, 0, score.stdout + score.stderr);
});

test('QL2 original cc-list-native schedule needs only a bank exclusion', () => {
  const f = fixture(), name = 'validation-150f-ql2-full-schedule', args = ['--bank', name], out = join(f.W, 'race-1017', name);
  for (const path of ['v150/main.steps', 'smoke/smoke.steps', 'smoke/policy.mjs'])
    write(join(f.base, path), readFileSync(join(p160, path), 'utf8'));
  const init = f.run('v150/queue.sh', [...args, '--initialize']);
  assert.equal(init.status, 0, init.stdout + init.stderr);
  const schedule = readFileSync(join(out, 'schedule.json'), 'utf8'), identity = readFileSync(join(out, 'queue-identity.json'), 'utf8');
  assert.equal(JSON.parse(schedule).length, 138);
  assert.equal(f.run('v150/queue.sh', args, {QL2_FAIL_TASK:'cc-list-native'}).status,1);
  const excluded = f.run('v150/queue.sh', [...args, '--exclude', 'cc-list-native', '--kind', 'cc-haiku', '--reason', 'Finder fixture failed persistently']);
  assert.equal(excluded.status, 0, excluded.stdout + excluded.stderr);
  const run = f.run('v150/queue.sh', args);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(readFileSync(join(out, 'queue-identity.json'), 'utf8'), identity);
  assert.equal(readFileSync(join(out, 'schedule.json'), 'utf8'), schedule);
  const skipped = readdirSync(out).filter(f => f.endsWith('.receipt.json')).map(f => json(join(out, f))).filter(r => r.outcome === 'excluded');
  assert.equal(skipped.length, 6); assert.deepEqual([...new Set(skipped.map(r => r.side))].sort(), ['A', 'B']);
  const trials = readFileSync(join(f.W, 'fake-trials'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(trials.filter(s=>s.tasks.includes('cc-list-native')).length,2);
  const smoke = json(join(out, 'verdict.json')).verdicts.find(v => v.kind === 'cc-haiku');
  assert.equal(smoke.comparableTasks, 4); assert.equal(smoke.minimum, 4);
  assert.equal(json(join(out, 'final-verdict.json')).pass, true);
});

test('QL2 reruns inherit first-bank exclusions and refuse later manifest drift', () => {
  const f = fixture(); mkdirSync(join(f.base, 'reruns')); const first = firstBank(f);
  for (const step of firstChrome()) {
    const file=join(first.out,step.id+'.receipt.json'), receipt=json(file), result=join(first.out,step.id);
    write(join(result,'results.json'),JSON.stringify(step.tasks.split(',').map(name=>({task:{name},seconds:100,passed:true}))));
    receipt.result=result;
    if (step.id==='chrome-B-r5') {receipt.rc=1;receipt.runnerRc=1;receipt.reason='Runner stopped';write(join(first.out,step.id+'.rc'),'1');write(join(first.out,step.id+'.log'),'FAIL sleight form-travel #1 0s (Fixture setup failed: unavailable)\n');}
    write(file,JSON.stringify(receipt));
  }
  addExclusion(first.out, 'form-travel', 'Fixture cannot run', {kind:'chrome-haiku', who:'offline-lane'});
  const args = ['--rerun', 'two-chrome'];
  const run = f.run('v150/queue.sh', args);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const out = join(f.W, 'race-1017/validation-150b-rerun-two-chrome');
  const manifest = json(join(out, 'exclusions.json'));
  assert.equal(manifest.entries[0].task, 'form-travel'); assert.equal(manifest.entries[0].fromIndex, 0);
  assert.match(readFileSync(join(out, 'queue.log'), 'utf8'), /inherited exclusion form-travel from first-fixture/);
  const trials = readFileSync(join(f.W, 'fake-trials'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(trials.every(s => !s.tasks.includes('form-travel')));
  assert.equal(json(join(out, 'verdict.json')).verdicts[0].comparable, 1);
  const count = trials.length;
  const edited=json(join(first.out,'exclusions.json')); edited.entries[0].reason='Rewritten';write(join(first.out,'exclusions.json'),JSON.stringify(edited));
  const refused = f.run('v150/queue.sh', args);
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.equal(readFileSync(join(f.W, 'fake-trials'), 'utf8').trim().split('\n').length, count);
});

test('QL2R CLI excludes both Finder tasks from one failed fixture without replay', () => {
  const f=fixture(), name='validation-150f-ql2-finder', args=['--bank',name], out=join(f.W,'race-1017',name);
  assert.equal(f.run('v150/queue.sh',args,{QL2_FAIL_TASK:'finder-rename'}).status,1);
  const bytes=readFileSync(join(out,'queue-identity.json'),'utf8');
  const r=f.run('v150/queue.sh',[...args,'--exclude','finder-rename,finder-create-folder','--kind','native-haiku','--reason','Shared Finder fixture']);
  assert.equal(r.status,0,r.stdout+r.stderr);
  const entries=json(join(out,'exclusions.json')).entries;
  assert.equal(entries.length,2);assert.equal(entries[0].failure.receiptSha256,entries[1].failure.receiptSha256);
  assert.equal(entries[1].failure.task,'finder-rename');
  const resumed=f.run('v150/queue.sh',args);assert.equal(resumed.status,0,resumed.stdout+resumed.stderr);
  assert.equal(readFileSync(join(out,'queue-identity.json'),'utf8'),bytes);
  assert.equal(json(join(out,'native-A-r1.receipt.json')).tasks,'textedit-edit,textedit-window-drag,word-brief');
  const final=json(join(out,'final-verdict.json'));assert.equal(final.verdicts.find(v=>v.kind==='native-haiku').minimum,8);
  assert.equal(final.verdicts.find(v=>v.kind==='native-haiku').comparable,8);
  assert.equal(final.exclusionsSha256,sha(readFileSync(join(out,'exclusions.json'))));
  assert.equal(json(join(out,'verdict.json')).exclusionsSha256,final.exclusionsSha256);
});
