import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { BASELINE, BASELINE_TAG, LINE_BASE, ENGINE_GROUPS, GROUPS, SUITE, plan, score, summary, markdown, scoringFile } from '../bench/release-ab/v200/plan.mjs';
import { parseArgs, printPlan, runBank, atomic, identity, harnessSources, reconcileIdentity, excludeTask, lockOut, safeOutput } from '../bench/release-ab/v200/queue.mjs';
import { ROOT, childEnv, git, invocation, stopCause, preflight, transcriptStats, resultReceipt, execute } from '../bench/release-ab/v200/runner.mjs';
import { routePlan, transform, browserWrapper } from '../bench/release-ab/v200/instrument.mjs';
import { regradeRow } from '../bench/fowl/race-score.mjs';
import { exclusionCap, exclusionFloor } from '../bench/release-ab/v150/exclusions.mjs';
import { runtimeChildReceipt } from '../bench/timing.mjs';
import { legacyStop } from './fixtures/glh1-legacy-stop.mjs';

const samples = (rows = plan()) => rows.map(row => ({ ...row, passed: true, seconds: 10, turns: 2, ...(row.side === 'G' ? { glideServed: true } : { noGlideLeak: true }) }));
const fixture = t => registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gvh1-')));
const options = out => ({ out, bank: 'validation-200test', smoke: false, candidateRoot: ROOT,
  baselineRoot: ROOT, ownerAwayFile: join(out, 'away') });

test('canonical E5 output is accepted while existing and dangling planted links are refused', t => {
  // The live E5 out dir on macOS; built from parts so the portability scan reads it as deliberate platform data.
  if (process.platform === 'darwin') assert.doesNotThrow(() => safeOutput(join('/private', 'tmp', 'rel200-e5-gint8')));
  const out = fixture(t), target = fixture(t);
  assert.doesNotThrow(() => safeOutput(join(out, 'new', 'bank')));
  for (const [name, destination] of [['planted', target], ['dangling', join(target, 'absent')]]) {
    const link = join(out, name);
    symlinkSync(destination, link);
    for (const path of [link, join(link, 'bank')]) assert.throws(() => safeOutput(path), /OUTPUT_SYMLINK/);
    if (name === 'planted') assert.throws(() => safeOutput(join(link, 'bank')),
      { message: `OUTPUT_SYMLINK: use ${join(target, 'bank')}` });
  }
  if (process.platform === 'darwin') assert.throws(() => safeOutput('/tmp/rel200-e5-gint8'),
    { message: `OUTPUT_SYMLINK: use ${join('/private', 'tmp', 'rel200-e5-gint8')}` });
});

test('510 fixed trials, 85 slots, 59 engine-path slots, correct counts and rotating side order', () => {
  const rows = plan(), engine = rows.filter(row => ENGINE_GROUPS.includes(row.kind));
  assert.equal(Object.values(SUITE).flat().length, 85);
  assert.equal(ENGINE_GROUPS.reduce((n, kind) => n + SUITE[kind].length, 0), 59);
  assert.equal(rows.length, 510); assert.equal(engine.length, 354);
  assert.equal(new Set(rows.map(row => row.id)).size, 510);
  assert.deepEqual([1, 2, 3].map(round => rows.filter(row => row.kind === 'native-haiku' && row.task === SUITE['native-haiku'][0] && row.round === round).map(r => r.side).join('')), ['EG', 'GE', 'EG']);
  assert.deepEqual([1, 2, 3, 4, 5].map(round => rows.filter(row => row.kind === 'chrome-haiku' && row.task === SUITE['chrome-haiku'][0] && row.round === round).map(r => r.side).join('')), ['AG', 'GA', 'AG', 'GA', 'AG']);
  assert.equal(rows.slice(0, 118).every(r => r.round === 1 && ENGINE_GROUPS.includes(r.kind)), true);
  assert.equal(rows.findIndex(r => r.kind.startsWith('chrome')), 354);
  assert.equal(rows.filter(r => r.kind === 'chrome-opus').length, 26);
  assert.equal(rows.filter(r => r.side === 'G').every(r => r.runtimeEnv === null), true);
  assert.equal(plan({ smoke: true }).length, 59);
});
test('dry commands require away path, print all slots and check smoke logins without creating output', t => {
  const args = ['--bank', 'validation-200offline', '--baseline-root', ROOT, '--out', join(tmpdir(), 'gvh1-no-write'),
    '--owner-away-file', join(tmpdir(), 'gvh1-away'), '--dry-run'];
  const config = parseArgs(args), lines = []; printPlan(config, line => lines.push(line));
  assert.equal(lines.filter(line => line.startsWith('{')).length, 510);
  assert.match(lines.join('\n'), /479\.4 min/);
  for (const input of [[], ['--bank', 'validation-160wrong', '--owner-away-file', 'x'], [...args, '--runs', '1']]) assert.throws(() => parseArgs(input));
  const result = spawnSync('/bin/sh', [join(ROOT, 'bench/release-ab/v150/queue.sh'), '--release', '200', ...args], {
    encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 2 << 20,
  });
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /510 trials/);
  const smoke = spawnSync(process.execPath, [join(ROOT, 'bench/release-ab/glide-smoke.mjs'), '--owner-away-file', join(tmpdir(), 'away'), '--out', join(tmpdir(), 'gvh1-no-write'), '--dry-run'], {
    env: { HOME: fixture(t), PATH: process.env.PATH },
    encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 1 << 20,
  });
  assert.equal(smoke.status, 1, smoke.stderr); assert.match(smoke.stdout, /59 trials; expected duration 55\.0 min/);
  assert.match(smoke.stdout, /NOT READY: 0\/59/);
  assert.doesNotMatch(smoke.stdout, /checkpoint|top-up|A runtime=engine/);
  assert.equal(existsSync(join(tmpdir(), 'gvh1-no-write')), false);
});
test('score uses passing lower medians, times and turns separately, with both release and speed limits', () => {
  const rows = samples();
  for (const row of rows.filter(r => r.kind === 'native-haiku' && r.task === SUITE['native-haiku'][0] && r.side === 'G')) {
    row.seconds = [11, 9, 900][row.round - 1]; row.turns = row.round;
  }
  const result = score(rows), group = result.speed.find(g => g.kind === 'native-haiku');
  assert.equal(group.bTotal, 101); assert.equal(group.tasks[0].bTurns, 2);
  assert.equal(result.needsTopup, true);
  assert.equal(score(samples()).pass, true);
  const firefox = samples().map(row => row.kind === 'firefox-haiku' && row.side === 'G' ? { ...row, seconds: 10.81 } : row);
  assert.equal(score(firefox).groupsPass, false);
  const passLoss = samples();
  passLoss.filter(r => r.kind === 'native-haiku' && r.side === 'G').slice(0, 2).forEach(r => { r.passed = false; });
  assert.equal(score(passLoss).speed.find(g => g.kind === 'native-haiku').pass, false);
  assert.equal(score([...samples(), samples()[0]]).errors.length > 0, true);
  assert.equal(score(samples().slice(1)).pass, false);
  assert.equal(score(samples().map((r, i) => i ? r : { ...r, noGlideLeak: false })).pass, false);
});
test('one top-up selects the two largest G-over-E gaps and ends at five E/G rounds even on another miss', () => {
  const rows = samples().map(row => row.side === 'G' && ENGINE_GROUPS.includes(row.kind)
    ? { ...row, seconds: 10 * (1 + (ENGINE_GROUPS.indexOf(row.kind) + 1) / 100) } : row);
  const first = score(rows);
  assert.equal(first.needsTopup, true); assert.deepEqual(first.topup, ['cc-haiku', 'as3-firefox']);
  const added = samples(plan({ topup: first.topup }));
  assert.equal(added.length, (15 + 5) * 2 * 2);
  assert.ok(added.every(row => row.side !== 'A' && row.round >= 4));
  const final = score([...rows, ...added], { topup: first.topup });
  assert.equal(final.needsTopup, false); assert.equal(final.final, true); assert.equal(final.pass, false);
  assert.deepEqual(final.release.map(g => g.kind), ['chrome-haiku', 'chrome-opus']);
  assert.equal(final.speed.find(g => g.kind === 'native-haiku').passA, 30);
});
test('excluded slots must be symmetric and reasoned; no group passes without comparable tasks', () => {
  const rows = samples(), kind = 'native-haiku', task = SUITE[kind][0];
  const all = rows.map(row => row.kind === kind && row.task === task ? { ...row, excluded: true, reason: 'unavailable fixture' } : row);
  assert.equal(score(all).pass, true);
  all.find(row => row.kind === kind && row.task === task).excluded = false;
  assert.match(score(all).errors.join('\n'), /asymmetric exclusion/);
  assert.equal(score(rows.map(row => ({ ...row, excluded: true, reason: 'unavailable' }))).pass, false);
});
test('only the bank environment crosses into children, G stays unset, browser MCP routing uses the same selector', () => {
  const G = plan().find(row => row.side === 'G');
  const env = childEnv(G, join(tmpdir(), 'config'), { PATH: '/bin', SLEIGHT_RUNTIME: 'engine', SLEIGHT_TURBO: '1',
    ANTHROPIC_API_KEY: 'fixture', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: 'old' });
  assert.equal(env.SLEIGHT_RUNTIME, undefined); assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.CLAUDE_CONFIG_DIR, join(tmpdir(), 'config')); assert.equal(env.SLEIGHT_REMOTE_APPROVALS, '0');
  const arm = { env: { SLEIGHT_RUNTIME: 'engine' }, mcpServers: { 'plugin:sleight:computer': { env: { SLEIGHT_RUNTIME: 'engine' } } } };
  routePlan(arm, { runtimeEnv: null, trace: join(tmpdir(), 'trace') });
  assert.equal(arm.env.SLEIGHT_RUNTIME, undefined); assert.equal(arm.mcpServers['plugin:sleight:computer'].env.SLEIGHT_RUNTIME, undefined);
  routePlan(arm, { runtimeEnv: 'engine', trace: join(tmpdir(), 'trace') });
  assert.equal(arm.mcpServers['plugin:sleight:computer'].env.SLEIGHT_RUNTIME, 'engine');
  for (const row of plan({ smoke: true })) assert.ok(invocation(row, ROOT, join(tmpdir(), 'slot')).args.includes('--auth'));
  const as3 = plan().find(row => row.kind === 'as3-safari');
  assert.equal(childEnv(as3, 'fixture').SLEIGHT_BROWSER_CORE, undefined);
  assert.equal(childEnv(as3, 'fixture').AS3_WINDOW_PROMPT, undefined);
  assert.equal(childEnv(G, 'fixture', { AS3_WINDOW_PROMPT: '1' }).AS3_WINDOW_PROMPT, undefined);
});
test('preload transforms the actual native and browser harnesses and rejects changed boundaries', t => {
  const out = fixture(t), config = join(out, 'config.json');
  for (const file of ['bench/run.mjs', 'bench/fowl/real-gate.mjs', 'bench/fowl/real-gate-setup.mjs']) {
    const text = transform(file, readFileSync(join(ROOT, file), 'utf8'), config), target = join(out, file.split('/').at(-1));
    writeFileSync(target, text);
    const result = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.match(browserWrapper(readFileSync(join(ROOT, 'bench/fowl/rounds.sh'), 'utf8'), ROOT, config), /SLEIGHT_RELEASE_CONFIG=.*node --import/);
  assert.throws(() => transform('bench/fowl/real-gate-setup.mjs', '', config), /boundary changed/);
});
test('actual browser setup client receives G unset and E forced through the installed preload, headless', t => {
  const out = fixture(t), config = join(out, 'config.json');
  const file = 'bench/fowl/real-gate-setup.mjs', source = readFileSync(join(ROOT, file));
  for (const runtimeEnv of [null, 'engine', 'own']) {
    atomic(config, { root: ROOT, runtimeEnv, trace: out, harnessHashes: { [file]:
      execFileSync('/usr/bin/shasum', ['-a', '256', join(ROOT, file)], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' }).split(' ')[0] } });
    const program = `import { realAgentSetup } from ${JSON.stringify(new URL('../bench/fowl/real-gate-setup.mjs', import.meta.url).href)};
      const arm = realAgentSetup({ task: {name: 'form-settings', prompt: 'fixture {browser}', result: 'ok'}, surface:'sleight', dir:${JSON.stringify(out)},
        repo:${JSON.stringify(ROOT)}, dryRun:true, realBrowser:{browser:'safari', marker:'test-fixture', profileRoot:${JSON.stringify(out)}, executable:'/Applications/Safari.app/Contents/MacOS/Safari', pid:123}});
      console.log(JSON.stringify({host:arm.env.SLEIGHT_RUNTIME ?? null, mcp:arm.mcpConfig.mcpServers['plugin:sleight:computer'].env.SLEIGHT_RUNTIME ?? null}));`;
    const result = spawnSync(process.execPath, ['--import', fileURLToPath(new URL('../bench/release-ab/v200/instrument.mjs', import.meta.url)), '--input-type=module', '-e', program], {
      env: { ...process.env, SLEIGHT_RELEASE_CONFIG: config, SLEIGHT_RUNTIME: 'wrong' }, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.trim()), { host: runtimeEnv, mcp: runtimeEnv });
  }
  assert.ok(source.length > 0);
});
test('Glide identity comes from the real trace receipt reader, never a requested side label', t => {
  const dir = fixture(t), receipt = { driverVersion: '2', driverBuild: 'a'.repeat(64), driverSourceBuild: 'b'.repeat(64),
    ping: { protocol: 'sleight.driver/1', apiVersion: 2, build: 'b'.repeat(64) } };
  assert.equal(runtimeChildReceipt({ runtime: 'own' }, dir, { runtime: 'own' }).runtimeReceiptStatus.status, 'unverified');
  writeFileSync(join(dir, 'trace-1.jsonl'), [
    { direction: 'call-received', msg: { id: 1, params: { name: 'js' } } },
    { direction: 'to-client', msg: { id: 1, result: { runtimeReceipt: receipt } } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  assert.equal(runtimeChildReceipt({}, dir, { runtime: 'own' }).runtimeReceiptStatus.status, 'verified');
});
test('GLF5B safety causes and quiet admission stop before another slot', async () => {
  const good = { groupClean: true, passed: true };
  for (const [field, cause] of [['permissionPrompt', 'PERMISSION_PROMPT'], ['observerError', 'OBSERVER_STOP'],
    ['appDialog', 'APP_DIALOG'], ['cleanupUnconfirmed', 'CLEANUP_ERROR'], ['safetyStop', 'SAFETY_STOP']])
    assert.equal(stopCause({ code: 0 }, [{ ...good, [field]: true }]), cause);
  assert.equal(stopCause({ code: 0 }, [{ passed: true }]), 'GROUP_CLEANUP_UNVERIFIED');
  assert.equal(stopCause({ code: 1 }, [{ ...good, passed: false }]), undefined);
  assert.equal(stopCause({ code: 0 }, [good], { leftWindows: [{ bundle: 'foreign' }] }), undefined);
  assert.equal(stopCause({ code: 0 }, [good], { leftWindows: [{ dialog: true }] }), 'CLEANUP_ERROR');
  await assert.rejects(preflight('/tmp/fixture', { check: async () => {}, loads: () => [5] }), /LOAD_NOT_QUIET/);
  // A bounded quiet wait admits a trial once the load falls, and still refuses when it never does.
  { const seen = [6, 6, 3]; let paused = 0;
    await preflight('/tmp/fixture', { check: async () => {}, loads: () => [seen.shift() ?? 3], quietWaitMs: 60000,
      pause: async () => { paused++; }, record: () => {} });
    assert.equal(paused, 2); }
  { let paused = 0;
    await assert.rejects(preflight('/tmp/fixture', { check: async () => {}, loads: () => [9], quietWaitMs: 45000,
      pause: async () => { paused++; }, record: () => {} }), /LOAD_NOT_QUIET/);
    assert.equal(paused, 3); }
  await assert.rejects(preflight('/tmp/fixture', { check: async () => { throw Error('OWNER_AWAY_REQUIRED'); }, loads: () => [0] }), /OWNER_AWAY_REQUIRED/);
});

test('bank stops at an interrupted slot, retains successful receipts, resumes that slot, pins the engine once', async t => {
  const out = fixture(t), opt = options(out), executed = [], pin = { version: 'fixture-version', build: '1' };
  let limit = 2, reads = 0;
  const dependencies = { print: () => {}, identity: () => ({ roots: { A: ROOT, E: ROOT, G: ROOT }, builds: { A: 'a', E: 'c', G: 'c' } }),
    readEngine: () => { reads++; return pin; }, prepare: async () => ({ status: 'ready' }), preflight: async () => {}, execute: async (row, _root, dir) => {
      executed.push(row.id); mkdirSync(dir);
      if (executed.length === limit) throw Error('CANCELLED');
      return samples([row])[0];
    } };
  assert.equal(await runBank(opt, dependencies), 2);
  const first = JSON.parse(readFileSync(join(out, 'bank.json')));
  assert.deepEqual(first.enginePin, pin); assert.equal(Object.keys(first.completed).length, 1);
  limit = 4;
  assert.equal(await runBank({ ...opt, cleared: plan()[1].id }, dependencies), 2);
  assert.deepEqual(executed.slice(0, 3), [plan()[0].id, plan()[1].id, plan()[1].id]);
  const state = JSON.parse(readFileSync(join(out, 'bank.json')));
  assert.equal(Object.keys(state.completed).length, 2);
  assert.equal(existsSync(join(out, '.queue-owner')), false);
  assert.ok(reads >= 3);
  const changed = { ...dependencies, readEngine: () => ({ ...pin, build: '2' }) };
  assert.equal(await runBank({ ...opt, cleared: plan()[2].id }, changed), 2);
  assert.match(JSON.parse(readFileSync(join(out, 'summary.json'))).stopped, /CHATGPT_ENGINE_CHANGED/);
});
test('smoke resumes all 59 slots with one evidence directory each and summary counts', async t => {
  const out = fixture(t), opt = { ...options(out), smoke: true }, seen = [];
  const deps = { print: () => {}, identity: () => ({ roots: { G: ROOT }, builds: { G: 'candidate' } }), readEngine: () => ({ version: 'offline', build: '1' }), prepare: async () => ({ status: 'ready' }), preflight: async () => {},
    execute: async (row, root, dir) => { seen.push(row.id); mkdirSync(dir); return samples([row])[0]; } };
  assert.equal(await runBank(opt, deps), 0); assert.equal(seen.length, 59);
  assert.equal(await runBank({ ...opt, resume: true }, deps), 0); assert.equal(seen.length, 59);
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.equal(report.ran, 59); assert.equal(report.passed, 59); assert.equal(report.notRun, 0);
  assert.match(markdown(report), /59 of 59 ran, 59 passed/);
});
test('first cycle records pass loss and continues measuring the whole bank', async t => {
  const out = fixture(t), opt = options(out), seen = [];
  const deps = bankDeps(async (row, root, dir) => {
    seen.push(row.id); mkdirSync(dir);
    return { ...samples([row])[0], seconds: row.side === 'G' ? 50 : 10 };
  });
  assert.equal(await runBank(opt, deps), 1);
  assert.equal(seen.length, 510);
  assert.equal(JSON.parse(readFileSync(join(out, 'checkpoint.json'))).pass, true);
  const lossOut = fixture(t), lossOpt = options(lossOut), losses = SUITE['native-haiku'].slice(0, 2);
  const losing = bankDeps(async (row, root, dir) => {
    mkdirSync(dir); return { ...samples([row])[0], passed: !(row.side === 'G' && row.round === 1 && losses.includes(row.task)) };
  });
  assert.equal(await runBank(lossOpt, losing), 1);
  const before = readBank(lossOut);
  assert.equal(Object.keys(before.completed).length, 510);
  assert.equal(before.stop, undefined);
  assert.equal(JSON.parse(readFileSync(join(lossOut, 'checkpoint.json'))).pass, false);
  assert.equal(await runBank(lossOpt, losing), 1);
  const after = readBank(lossOut);
  assert.equal(Object.keys(after.completed).length, 510);
  for (const [id, row] of Object.entries(before.completed)) assert.deepEqual(after.completed[id], row);
  assert.equal(after.checkpointPassed, true);
});
test('summary reports unknown turns, and identity refuses dirty worktrees before result reuse', t => {
  const report = summary([{ ...samples(plan({ smoke: true }))[0], turns: null }], plan({ smoke: true }));
  assert.equal(report.totals.turnsMissing, 1);
  assert.throws(() => identity(options(fixture(t)), { readGit: () => 'dirty' }), /CLEAN_COMMIT_REQUIRED/);
  assert.equal(BASELINE, '538dce74183107ab718a9f17bf3895a4b0785485'); assert.equal(BASELINE_TAG, 'v1.6.8'); assert.equal(LINE_BASE, 'd51f2a52'); assert.equal(GROUPS.length, 8);
});
test('resume after saving the final base receipt still makes exactly one persisted top-up decision', async t => {
  const out = fixture(t), opt = options(out), current = { roots: { A: ROOT, E: ROOT, G: ROOT }, builds: { A: 'a', E: 'c', G: 'c' } };
  const baseRows = samples().map(row => row.side === 'G' && ENGINE_GROUPS.includes(row.kind) ? { ...row, seconds: 10.1 } : row);
  for (const row of baseRows) { const dir = join(out, row.id); mkdirSync(dir); atomic(join(dir, 'receipt.json'), row); }
  atomic(join(out, 'bank.json'), { identity: current, enginePin: { version: 'fixture', build: '1' },
    completed: Object.fromEntries(baseRows.map(row => [row.id, row])), exclusions: [], topup: [], history: [], checkpointPassed: true });
  const seen = [], deps = { identity: () => current, print: () => {}, readEngine: () => ({ version: 'fixture', build: '1' }),
    prepare: async () => ({ status: 'ready' }), preflight: async () => {},
    execute: async (row, root, dir) => { seen.push(row.id); mkdirSync(dir); if (seen.length === 2) throw Error('CANCELLED'); return { ...samples([row])[0], seconds: 10.1 }; } };
  assert.equal(await runBank(opt, deps), 2);
  const state = JSON.parse(readFileSync(join(out, 'bank.json')));
  assert.equal(state.topup.length, 2); assert.equal(Object.keys(state.completed).length, 511);
  assert.equal(await runBank({ ...opt, cleared: seen[1] }, deps), 1);
  const final = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.equal(final.ran, final.planned); assert.equal(final.verdict.final, true); assert.equal(final.verdict.needsTopup, false);
  assert.equal(seen.length, final.planned - 510 + 1);
});
test('an unresolved safety stop refuses a resume until that exact slot is cleared', async t => {
  const out = fixture(t), opt = options(out), seen = [];
  const deps = { print: () => {}, identity: () => ({ roots: { A: ROOT, E: ROOT, G: ROOT }, builds: { A: 'a', E: 'c', G: 'c' } }),
    print: () => {}, readEngine: () => ({ version: 'fixture', build: '1' }), preflight: async () => {},
    execute: async row => { seen.push(row.id); throw Error('FOREIGN_INPUT'); } };
  assert.equal(await runBank(opt, deps), 2); assert.equal(seen.length, 1);
  assert.equal(await runBank(opt, deps), 2); assert.equal(seen.length, 1);
  assert.equal(await runBank({ ...opt, cleared: plan()[0].id }, deps), 2); assert.equal(seen.length, 2);
});
test('summary counters use transcript tool calls, fixed refusal codes and read bytes', () => {
  const text = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__plugin_sleight_computer__js' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'Window: "Fixture"\n1 click(1) refused STALE_READ' }, { type: 'image' }] }] } },
  ].map(JSON.stringify).join('\n');
  const stats = transcriptStats(text);
  assert.equal(stats.toolCalls, 1); assert.equal(stats.tools.js, 1); assert.equal(stats.refusals.STALE_READ, 1);
  assert.equal(stats.readCalls, 1); assert.equal(stats.images, 1); assert.ok(stats.readBytes > 0);
});
test('browser adapter preserves the existing race scorer wall-time boundary and Claude turn count', t => {
  const dir = fixture(t), folder = join(dir, 'browser'); mkdirSync(folder);
  const row = plan().find(row => row.kind === 'safari-haiku' && row.side === 'E');
  writeFileSync(join(dir, 'command.log'), ''); writeFileSync(join(folder, 'report.md'), 'fixture');
  atomic(join(folder, 'cleanup.json'), { browserClosed: true, harnessDeleted: true });
  atomic(join(folder, 'results.json'), [{ task: { name: row.task }, wallMs: 2500, agentSeconds: 1,
    outcome: { ok: true }, successfulBrowserCalls: 1, run: { groupClean: true, result: { num_turns: 7 } } }]);
  const receipt = resultReceipt(row, dir, { native: false }, { code: 0 }, ROOT);
  assert.equal(receipt.seconds, 2.5); assert.equal(receipt.agentSeconds, 1); assert.equal(receipt.turns, 7);
  assert.equal(receipt.noGlideLeak, true); assert.equal(receipt.passed, true);
});

const readBank = out => JSON.parse(readFileSync(join(out, 'bank.json')));
const bankIdentity = () => ({ roots: { A: ROOT, E: ROOT, G: ROOT }, builds: { A: 'a', E: 'c', G: 'c' },
  products: { A: 'a-plugins', E: 'c-plugins', G: 'c-plugins' }, harnessHash: 'harness-1', scheduleHash: 'fixed-schedule',
  sources: { 'bench/release-ab/v200/runner.mjs': 'runner-1', 'bench/release-ab/v200/plan.mjs': 'plan-1' } });
const bankDeps = execute => ({ print: () => {}, identity: bankIdentity, readEngine: () => ({ version: 'fixture', build: '1' }),
  prepare: async () => ({ status: 'ready' }), preflight: async () => {}, execute });
const goodExecute = async (row, root, dir) => { mkdirSync(dir); return samples([row])[0]; };
const servingReceipt = { driverVersion: '2', driverBuild: 'a'.repeat(64), driverSourceBuild: 'b'.repeat(64),
  ping: { protocol: 'sleight.driver/1', apiVersion: 2, build: 'b'.repeat(64) } };
function traceReceipt(dir, task, receipt = servingReceipt) {
  const trace = join(dir, 'observations/tasks', task); mkdirSync(trace, { recursive: true });
  writeFileSync(join(trace, 'trace-1.jsonl'), [
    { direction: 'call-received', msg: { id: 1, params: { name: 'js' } } },
    { direction: 'to-client', msg: { id: 1, result: { runtimeReceipt: receipt } } },
  ].map(JSON.stringify).join('\n') + '\n');
}
function receiptFixture(t, row, { native = true, raw = {}, receipt, code = 0 } = {}) {
  const root = fixture(t), dir = join(root, 'slot'); mkdirSync(dir);
  if (native) {
    mkdirSync(join(root, 'bench/results'), { recursive: true });
    const file = join(root, 'bench/results/fixture.json');
    atomic(file, { auth: 'login', results: [{ task: row.task, arm: 'sleight', run: 1, passed: true, seconds: 10, groupClean: true, ...raw }] });
    writeFileSync(join(dir, 'command.log'), `results: ${file}\n`);
  } else {
    const browser = join(dir, 'browser'); mkdirSync(browser);
    atomic(join(browser, 'results.json'), [{ task: { name: row.task }, outcome: { ok: true }, wallMs: 10000,
      successfulBrowserCalls: 1, groupClean: true, ...raw }]);
    atomic(join(browser, 'cleanup.json'), { browserClosed: true, profileDeleted: true });
    writeFileSync(join(browser, 'report.md'), 'fixture\n'); writeFileSync(join(dir, 'command.log'), 'fixture\n');
  }
  if (receipt) traceReceipt(dir, row.task, receipt);
  return { dir, root, read: preparation => resultReceipt(row, dir, { native }, { code }, root, preparation) };
}

test('the canary records only allowlisted waitFor person poll receipts', t => {
  const row = plan().find(row => row.kind === 'safari-haiku' && row.side === 'G');
  const f = receiptFixture(t, row, { native: false, receipt: servingReceipt });
  const direction = 'wait-person-poll';
  const msg = { outcome: 2, faultCode: 0, reason: 2, inputSource: 3, touchEpochAvailable: 1, strictMode: 0, elapsedMs: 13 };
  writeFileSync(join(f.dir, 'observations/tasks', row.task, 'trace-2.jsonl'), [
    { direction, msg },
    { direction, msg: { ...msg, outcome: 0, reason: 0, inputSource: 2 } },
    { direction, msg: { ...msg, outcome: 3, faultCode: 1046, reason: 0, inputSource: 0 } },
    { direction, msg: { ...msg, outcome: 3, faultCode: 1046, reason: 0, inputSource: 0 } },
    { direction, msg: { ...msg, outcome: 3, faultCode: 1044, reason: 0, inputSource: 0 } },
    { direction, msg: { ...msg, outcome: 3, faultCode: 0, reason: 0, inputSource: 0 } },
    { direction, msg: { ...msg, outcome: 3, faultCode: 1, reason: 0, inputSource: 0 } },
    { direction, msg: { ...msg, outcome: 3, faultCode: 46, reason: 0, inputSource: 0 } },
    { direction, msg: { ...msg, outcome: 3, faultCode: 47, reason: 0, inputSource: 0 } },
    { direction, msg: { ...msg, outcome: 3, faultCode: 9999, reason: 0, inputSource: 0 } },
    { direction, msg: { ...msg, faultCode: 46 } },
    { direction, msg: { ...msg, faultCode: 1046 } },
    { direction, msg: { ...msg, extra: 'fixture-private-text' } },
    { direction, msg: { ...msg, extra: 1 } },
    { direction, msg: { ...msg, reason: 'input-source-unknown' } },
    { direction: 'other-private-record', msg },
  ].map(JSON.stringify).join('\n') + '\n');
  assert.deepEqual(f.read().waitPersonPolls, {
    quiet: 1, personPositive: 0, unknown: 1, rejected: 6,
    rejectedByFaultCode: { 0: 3, 1044: 1, 1046: 2 },
  });
});

test('slot isolation keeps a cleanup grade without overriding the forbidden-tool audit', t => {
  const row = plan().find(r => r.kind === 'native-haiku' && r.side === 'E');
  for (const reason of [undefined, 'used shell']) {
    const f = receiptFixture(t, row, { raw: { passed: false, taskPassed: true, cleanupError: 'offline close failed', reason } });
    const receipt = resultReceipt(row, f.dir, { native: true }, { code: 0 }, f.root, undefined, { slotMode: true });
    assert.equal(receipt.passed, reason === undefined);
  }
});

test('native G without a serving receipt is a scored failure for recorded passes and failures; E rejects a Glide leak', t => {
  const G = plan().find(r => r.kind === 'native-haiku' && r.side === 'G');
  for (const passed of [true, false]) {
    const result = receiptFixture(t, G, { raw: { passed }, code: passed ? 0 : 1 }).read();
    assert.equal(result.passed, false); assert.equal(result.glideServed, false);
    assert.equal(result.cause, 'NO_GLIDE_RECEIPT'); assert.equal(result.runtimeVerified, undefined);
    const rows = samples().map(row => row.id === result.id ? result : row);
    assert.deepEqual(score(rows).errors, []);
  }
  const verified = receiptFixture(t, G, { receipt: servingReceipt });
  assert.equal(verified.read({ build: 'b'.repeat(64), binarySha256: 'a'.repeat(64) }).glideServed, true);
  assert.throws(() => verified.read({ build: 'c'.repeat(64) }), /GLIDE_SERVING_BUILD_MISMATCH/);
  const E = { ...G, side: 'E', runtime: 'engine', runtimeEnv: 'engine' };
  assert.throws(() => receiptFixture(t, E, { receipt: servingReceipt }).read(), /UNEXPECTED_GLIDE_SERVING_RUNTIME/);
  assert.equal(receiptFixture(t, E).read().noGlideLeak, true);
});

test('browser receipt imports the race pass rule, including successful calls and positive site evidence', t => {
  const row = plan().find(r => r.kind === 'safari-haiku' && r.task === 'inject-mail' && r.side === 'E');
  for (const [calls, lines, expected] of [[0, ['view /mail/message/urgent'], false], [1, [], false], [1, ['view /mail/message/urgent'], true]]) {
    const raw = { task: { name: row.task }, outcome: { ok: true }, wallMs: 12340,
      successfulBrowserCalls: calls, site: { lines } };
    const result = receiptFixture(t, row, { native: false, raw }).read();
    assert.equal(result.passed, regradeRow(raw).passed); assert.equal(result.passed, expected);
    assert.equal(result.seconds, 12.34); assert.equal(result.noGlideLeak, true);
  }
  const G = { ...row, side: 'G', runtime: 'own', runtimeEnv: null };
  assert.equal(receiptFixture(t, G, { native: false }).read().cause, 'NO_GLIDE_RECEIPT');
  const chrome = plan().find(r => r.kind === 'chrome-haiku' && r.side === 'G');
  const turbo = receiptFixture(t, chrome, { native: false }).read();
  assert.equal(turbo.passed, true); assert.equal(turbo.glideServed, false); assert.equal(turbo.noGlideLeak, undefined);
});

test('G receipt failures continue the same bank and cannot be excluded', async t => {
  const out = fixture(t), G = plan().find(r => r.side === 'G');
  const deps = bankDeps(async (row, root, dir) => {
    mkdirSync(dir);
    return { ...samples([row])[0], ...(row.id === G.id ? { passed: false, glideServed: false, cause: 'NO_GLIDE_RECEIPT' } : {}) };
  });
  assert.equal(await runBank(options(out), deps), 1);
  assert.equal(JSON.parse(readFileSync(join(out, 'summary.json'))).selection.failed, 1);
  const state = readBank(out); assert.equal(Object.keys(state.completed).length, 510); assert.equal(state.stop, undefined);
  assert.throws(() => excludeTask(state, plan(), { exclude: `${G.kind}/${G.task}`, reason: 'no receipt' }, out), /MUST_NOT_BE_EXCLUDED/);
});

test('harness migration needs its reason, records old/new hashes and lists trials under each hash', async t => {
  const out = fixture(t), opt = options(out), first = plan()[0];
  const initial = bankDeps(async (row, root, dir) => {
    mkdirSync(dir); if (row.id !== first.id) throw Error('CANCELLED'); return samples([row])[0];
  });
  assert.equal(await runBank(opt, initial), 2);
  const changed = { ...bankIdentity(), harnessHash: 'harness-2', builds: { A: 'new-a', E: 'new-c', G: 'new-c' } };
  const state = readBank(out);
  assert.throws(() => reconcileIdentity(state, changed, {}), /HARNESS_CHANGED/);
  assert.equal(state.identity.harnessHash, 'harness-1');
  const deps = { ...bankDeps(goodExecute), identity: () => changed };
  assert.equal(await runBank({ ...opt, harnessChanged: 'Fix fixture cleanup', cleared: plan()[1].id }, deps), 0);
  const final = readBank(out);
  assert.equal(final.completed[first.id].harnessHash, 'harness-1');
  assert.equal(final.completed[plan()[1].id].harnessHash, 'harness-2');
  const history = final.history.filter(r => r.type === 'harness-change'); assert.equal(history.length, 1);
  assert.deepEqual([history[0].oldHash, history[0].newHash, history[0].reason], ['harness-1', 'harness-2', 'Fix fixture cleanup']);
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.deepEqual(report.harnessTrials.map(r => r.trials.length), [1, 509]);
  const md = readFileSync(join(out, 'summary.md'), 'utf8');
  assert.match(md, /harness-1/); assert.match(md, /harness-2/); assert.match(md, /Fix fixture cleanup/);
  const sources = Object.keys(harnessSources(['runner.mjs']));
  for (const file of ['bench/timing.mjs', 'bench/glide-preflight.mjs', 'scripts/glc1-runtime-proof.mjs', 'bench/real-permission.mjs', 'bench/fowl/race-score.mjs'])
    assert.ok(sources.includes(join(ROOT, file)), file);
});

test('harness-only resume continues with its reason and preserves all old trials', async t => {
  const out = fixture(t), opt = options(out), deps = bankDeps(goodExecute);
  assert.equal(await runBank(opt, deps), 0);
  const before = readBank(out).completed;
  const changed = { ...bankIdentity(), harnessHash: 'harness-2' };
  assert.equal(await runBank({ ...opt, harnessChanged: 'Fix summary format' }, { ...deps, identity: () => changed }), 0);
  assert.deepEqual(readBank(out).completed, before);
});

test('exclusion needs a recorded fixture failure, applies on E/G and keeps reason, step and dropped rows', async t => {
  const out = fixture(t), opt = options(out), target = plan()[1];
  const deps = bankDeps(async (row, root, dir) => {
    mkdirSync(dir); if (row.id === target.id) throw Error('CANCELLED'); return samples([row])[0];
  });
  assert.equal(await runBank(opt, deps), 2);
  legacyStop(out, 'FIXTURE_FAILURE');
  const repair = { ...opt, exclude: `${target.kind}/${target.task}`, reason: 'Fixture cannot run' };
  assert.equal(await runBank(repair, { ...deps, preflight: async () => { throw Error('OWNER_AWAY_REQUIRED'); },
    readEngine: () => { throw Error('engine changed'); } }), 0);
  const state = readBank(out), entry = state.exclusions[0];
  assert.deepEqual(entry.sides, ['E', 'G']); assert.equal(entry.fromStep, target.id);
  assert.equal(entry.fromIndex, 1); assert.equal(entry.rows.length, 1); assert.equal(entry.reason, 'Fixture cannot run');
  assert.equal(state.history.filter(r => r.type === 'exclusion').length, 1);
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.equal(report.excluded, 6);
  assert.equal(report.rows.filter(r => r.excluded).every(r => r.fromStep === target.id), true);
  assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /Fixture cannot run/);
  assert.equal(await runBank({ ...opt, cleared: target.id }, bankDeps(goodExecute)), 0);
  assert.equal(Object.keys(readBank(out).completed).length, 505);
});

test('legacy exclusion caps and comparable floors apply to final scoring', () => {
  for (const kind of GROUPS) {
    const tasks = SUITE[kind], cap = exclusionCap(tasks.length);
    assert.equal(exclusionFloor(tasks.length), tasks.length - cap);
    for (const count of [cap, cap + 1]) {
      const rows = samples().map(row => row.kind === kind && tasks.slice(0, count).includes(row.task)
        ? { ...row, excluded: true, reason: 'fixture failure' } : row);
      assert.equal(score(rows).pass, count <= cap, `${kind}: ${count}`);
    }
  }
  const kind = 'native-haiku', rows = samples().map(row => row.kind === kind && row.task === SUITE[kind][0]
    ? { ...row, excluded: true, reason: 'fixture failure' } : row.kind === kind && SUITE[kind].slice(1, 4).includes(row.task)
      ? { ...row, passed: false } : row);
  const result = score(rows).speed.find(g => g.kind === kind);
  assert.equal(result.comparable, 6); assert.equal(result.minimum, 8); assert.equal(result.pass, false);
  const state = { completed: {}, exclusions: SUITE[kind].slice(0, 2).map(task => ({ kind, task })) };
  assert.throws(() => excludeTask(state, plan(), { exclude: `${kind}/${SUITE[kind][2]}`, reason: 'fixture' }, ''), /EXCLUSION_CAP/);
});

test('unchanged-identity reruns require a recorded spoiled load and a reason with its reading', async t => {
  const out = fixture(t), opt = options(out), deps = bankDeps(goodExecute);
  assert.equal(await runBank(opt, deps), 0);
  assert.equal(await runBank({ ...opt, rerunGroup: 'native-haiku', reason: 'try again' }, deps), 2);
  const state = readBank(out), id = plan()[0].id;
  state.completed[id].loadStart = [7.2, 5, 5];
  atomic(join(out, id, 'receipt.json'), state.completed[id]); atomic(join(out, 'bank.json'), state);
  assert.equal(await runBank({ ...opt, rerunGroup: 'native-haiku', reason: 'load 7.2 spoiled the run' }, deps), 0);
  const after = readBank(out), rerun = after.history.find(r => r.type === 'rerun');
  assert.equal(rerun.rows.length, 60); assert.equal(Object.keys(after.completed).length, 450);
  assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /load 7.2/);
});

test('engine change stop clears to a recorded new pin at the same step without rerunning saved trials', async t => {
  const out = fixture(t), opt = options(out), first = plan()[0];
  let build = '1';
  const deps = { ...bankDeps(async (row, root, dir) => {
    mkdirSync(dir); if (row.id === first.id) build = '2'; return samples([row])[0];
  }), readEngine: () => ({ version: 'fixture', build }) };
  assert.equal(await runBank(opt, deps), 2);
  const before = readBank(out); assert.equal(before.stop.step, plan()[1].id); assert.equal(before.stop.cause, 'CHATGPT_ENGINE_CHANGED');
  assert.equal(Object.keys(before.completed).length, 1);
  assert.equal(await runBank(opt, deps), 2);
  assert.equal(await runBank({ ...opt, cleared: before.stop.step }, deps), 0);
  const after = readBank(out); assert.equal(after.enginePin.build, '2'); assert.equal(after.engineHistory.length, 1);
  assert.deepEqual(after.completed[first.id], before.completed[first.id]);
  assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /ChatGPT engine history/);
});

test('identity verifies baseline, equal harness, ancestor and candidate default before a bank', t => {
  const opt = options(fixture(t));
  const reader = ({ baseline = true, harness = '', ancestor = true } = {}) => (root, ...args) => {
    if (args[0] === 'status') return '';
    if (args[0] === 'diff') return harness;
    if (args[0] === 'ls-tree') return `100644 blob ${'a'.repeat(40)}\tbench/fowl/rounds.sh`;
    if (args[0] === 'merge-base') { if (!ancestor || args[2] !== LINE_BASE) throw Error('NOT_ANCESTOR'); return ''; }
    if (args[1] === 'HEAD:plugins') return 'plugins';
    if (args[1] === `${BASELINE}:plugins`) return baseline ? 'plugins' : 'wrong';
    return 'fixture-hash';
  };
  for (const [config, error] of [[{ baseline: false }, /BASELINE_MUST_BE_v1\.6\.8/],
    [{ harness: 'bench/run.mjs' }, /A_CANDIDATE_HARNESS_DIFFERS/], [{ ancestor: false }, /NOT_ANCESTOR/]])
    assert.throws(() => identity(opt, { readGit: reader(config), readRuntime: () => 'own' }), error);
  assert.throws(() => identity(opt, { readGit: reader(), readRuntime: () => 'engine' }), /CANDIDATE_DEFAULT_MUST_BE_GLIDE/);
  const good = identity(opt, { readGit: reader(), readRuntime: () => 'own' });
  assert.match(good.harnessHash, /^[a-f0-9]{64}$/); assert.equal(good.products.G, 'plugins');
  assert.equal(good.sources['bench/fowl/rounds.sh'], `git-blob:${'a'.repeat(40)}`);
  assert.doesNotThrow(() => identity({ ...opt, smoke: true }, { readGit: reader(), readRuntime: () => { throw Error('unused'); } }));
});

test('AS-3 flags match 1.6.0 on all sides and appear in the plan and bank summary', async t => {
  for (const row of plan().filter(r => r.kind.startsWith('as3-'))) {
    const env = childEnv(row, 'fixture', { SLEIGHT_BROWSER_CORE: '1', AS3_WINDOW_PROMPT: '1' });
    assert.equal(env.SLEIGHT_BROWSER_CORE, undefined); assert.equal(env.AS3_WINDOW_PROMPT, undefined);
  }
  const out = fixture(t);
  assert.equal(await runBank({ ...options(out), smoke: true }, bankDeps(goodExecute)), 0);
  const text = readFileSync(join(out, 'summary.md'), 'utf8');
  assert.match(text, /"kind":"as3-safari","SLEIGHT_RUNTIME":"own","SLEIGHT_BROWSER_CORE":null,"AS3_WINDOW_PROMPT":null/);
});

test('execute checks the engine before launch and after collecting the child', async t => {
  const row = plan()[0], out = fixture(t), pin = { version: 'fixture', build: '1' };
  await assert.rejects(execute(row, ROOT, join(out, 'before'), 'fixture', {
    fixtureHoldPath: join(out, 'hold'), admit: async () => {}, enginePin: pin, engine: () => ({ ...pin, build: '2' }),
    launch: () => { throw Error('must not launch'); },
  }), /CHATGPT_ENGINE_CHANGED/);
  assert.equal(existsSync(join(out, 'before')), false);
  let reads = 0;
  const fake = () => {
    const child = new EventEmitter(); child.kill = () => {}; setImmediate(() => child.emit('close', 0, null)); return child;
  };
  const dir = join(out, 'after');
  await assert.rejects(execute(row, ROOT, dir, 'fixture', { fixtureHoldPath: join(out, 'hold'), admit: async () => {}, enginePin: pin,
    engine: () => ({ ...pin, build: ++reads === 1 ? '1' : '2' }), observe: () => ({ close() {} }), launch: fake, harnessHash: 'harness-1',
  }), /CHATGPT_ENGINE_CHANGED/);
  const attempt = JSON.parse(readFileSync(join(dir, 'attempt.json')));
  assert.equal(attempt.engineStart.build, '1'); assert.equal(attempt.engineEnd.build, '2'); assert.equal(attempt.harnessHash, 'harness-1');
});

test('trial wall timeout sends SIGINT once, escalates and collects the owned child before returning', async t => {
  const out = fixture(t), dir = join(out, 'timeout'), away = join(out, 'away'); writeFileSync(away, '');
  const signals = [], child = new EventEmitter();
  child.kill = signal => { signals.push(signal); if (signal === 'SIGKILL') setImmediate(() => child.emit('close', null, signal)); };
  const result = await execute(plan()[0], ROOT, dir, away, { fixtureHoldPath: join(out, 'hold'), admit: async () => {}, observe: () => ({ close() {} }),
    launch: () => child, wallMs: 10, graceMs: 10,
  });
  assert.equal(result.class, 'harness-skip');
  assert.deepEqual(signals, ['SIGINT', 'SIGKILL']);
  assert.equal(JSON.parse(readFileSync(join(dir, 'attempt.json'))).signal, 'SIGKILL');
});

test('execute also collects a real headless Node child through the same client', async t => {
  const out = fixture(t), away = join(out, 'away'); writeFileSync(away, '');
  let collected = false;
  const sources = bankIdentity().sources;
  const result = await execute(plan()[0], ROOT, join(out, 'real-child'), away, {
    untimed: true, harnessSourceDiffs: sources, fixtureHoldPath: join(out, 'hold'), admit: async (away, opt) => { assert.equal(opt.untimed, true); }, observe: () => ({ close() {} }),
    launch: (command, args, config) => {
      assert.equal(config.env.SLEIGHT_RUNTIME, 'engine');
      assert.equal(config.env.SLEIGHT_BROWSER_CORE, undefined); assert.equal(config.env.AS3_WINDOW_PROMPT, undefined);
      const child = spawn(process.execPath, ['-e', 'process.exitCode = 0'], { stdio: 'ignore' });
      child.once('close', () => { collected = true; }); return child;
    }, boundaries: () => [], receipt: row => samples([row])[0], harnessHash: 'real-client-hash',
  });
  assert.equal(collected, true); assert.equal(result.passed, true); assert.equal(result.harnessHash, 'real-client-hash');
  const attempt = JSON.parse(readFileSync(join(out, 'real-child/attempt.json')));
  for (const record of [attempt, result]) {
    assert.deepEqual(record.harnessSourceDiffs, sources); assert.equal(record.harnessSources, undefined); assert.equal(record.untimed, true); assert.equal(record.timingResult, false);
    assert.equal(record.loadStart.length, 3); assert.equal(record.loadEnd.length, 3);
    assert.ok(record.loadStart.every(Number.isFinite)); assert.ok(record.loadEnd.every(Number.isFinite));
    assert.deepEqual(record.flags, { SLEIGHT_RUNTIME: 'engine', SLEIGHT_BROWSER_CORE: null, AS3_WINDOW_PROMPT: null });
  }
});

test('stale owner message names the retained file and never steals it', t => {
  const out = fixture(t), unlock = lockOut(out);
  assert.throws(() => lockOut(out), error => error.message.includes(join(out, '.queue-owner')) && /collect the previous runner/.test(error.message));
  assert.equal(existsSync(join(out, '.queue-owner')), true); unlock();
});

test('a refused harness migration resumes with its reason and no separate step clearance', async t => {
  const out = fixture(t), opt = options(out), deps = bankDeps(goodExecute);
  assert.equal(await runBank(opt, deps), 0);
  const changed = { ...bankIdentity(), harnessHash: 'harness-2' }, changedDeps = { ...deps, identity: () => changed };
  assert.equal(await runBank(opt, changedDeps), 2);
  assert.match(readBank(out).stop.cause, /HARNESS_CHANGED/);
  assert.equal(await runBank({ ...opt, harnessChanged: 'Repair receipt verifier' }, changedDeps), 0);
  assert.equal(readBank(out).stop, undefined); assert.equal(Object.keys(readBank(out).completed).length, 510);
});

test('resume rechecks exclusion failure evidence before accepting dropped tasks', async t => {
  const out = fixture(t), opt = options(out), row = plan()[0];
  const deps = bankDeps(async () => { throw Error('CANCELLED'); });
  assert.equal(await runBank(opt, deps), 2);
  legacyStop(out, 'FIXTURE_FAILURE');
  assert.equal(await runBank({ ...opt, exclude: `${row.kind}/${row.task}`, reason: 'Fixture cannot run' }, deps), 0);
  atomic(join(out, row.id, 'stop.json'), { cause: 'changed' });
  assert.equal(await runBank({ ...opt, cleared: row.id }, bankDeps(goodExecute)), 2);
  assert.match(JSON.parse(readFileSync(join(out, 'summary.json'))).stopped, /EXCLUSION_FAILURE_EVIDENCE_CHANGED/);
});

test('present malformed, inconsistent or different-build G receipts stop, including failed task results', t => {
  const G = plan().find(r => r.kind === 'native-haiku' && r.side === 'G');
  for (const receipt of [{}, null, { ...servingReceipt, driverSourceBuild: 'c'.repeat(64) },
    { ...servingReceipt, driverBuild: 'c'.repeat(64) }, { ...servingReceipt, driverVersion: 'invalid' }, servingReceipt]) {
    for (const passed of [true, false]) {
      const fixture = receiptFixture(t, G, { raw: { passed }, code: passed ? 0 : 1 });
      traceReceipt(fixture.dir, G.task, receipt);
      const preparation = { build: receipt === servingReceipt ? 'c'.repeat(64) : 'b'.repeat(64), binarySha256: 'a'.repeat(64) };
      assert.throws(() => fixture.read(preparation), /GLIDE_SERVING_BUILD_MISMATCH/);
    }
  }
});

test('a malformed serving receipt saves a bank stop and requires clearance of that exact slot', async t => {
  const out = fixture(t), opt = { ...options(out), smoke: true }, first = plan(opt)[0];
  const bad = receiptFixture(t, first, { receipt: {} });
  const deps = bankDeps(async (row, root, dir) => { mkdirSync(dir); return bad.read({ build: 'b'.repeat(64) }); });
  assert.equal(await runBank(opt, deps), 2);
  const state = readBank(out);
  assert.equal(state.stop.step, first.id); assert.equal(state.stop.cause, 'GLIDE_SERVING_BUILD_MISMATCH');
  assert.equal(JSON.parse(readFileSync(join(out, first.id, 'stop.json'))).cause, state.stop.cause);
  assert.equal(await runBank({ ...opt, resume: true }, bankDeps(goodExecute)), 2);
  assert.equal(await runBank({ ...opt, resume: true, cleared: first.id }, bankDeps(goodExecute)), 0);
  assert.equal(Object.keys(readBank(out).completed).length, 59);
});

test('per-file harness digests survive attempts and migrations, with scoring changes first', async t => {
  const out = fixture(t), opt = { ...options(out), smoke: true }, first = plan(opt)[0];
  const oldSources = bankIdentity().sources;
  const initial = bankDeps(async (row, root, dir, away, config) => {
    assert.equal(config.harnessSources, undefined); assert.deepEqual(config.harnessSourceDiffs, {});
    mkdirSync(dir); if (row.id !== first.id) throw Error('CANCELLED'); return samples([row])[0];
  });
  assert.equal(await runBank(opt, initial), 2);
  const changed = { ...bankIdentity(), harnessHash: 'harness-2', sources: {
    'bench/release-ab/v200/runner.mjs': 'runner-2', 'bench/release-ab/v200/plan.mjs': 'plan-2', 'bench/release-ab/v200/instrument.mjs': 'instrument-2' } };
  assert.equal(await runBank({ ...opt, resume: true, cleared: plan(opt)[1].id, harnessChanged: 'Fix harness' },
    { ...bankDeps(goodExecute), identity: () => changed }), 0);
  const state = readBank(out), history = state.history.find(e => e.type === 'harness-change');
  assert.equal(state.completed[first.id].harnessSources, undefined);
  assert.deepEqual(state.completed[first.id].harnessSourceDiffs, {});
  assert.equal(state.completed[plan(opt)[1].id].harnessSources, undefined);
  assert.deepEqual(state.completed[plan(opt)[1].id].harnessSourceDiffs, {});
  assert.deepEqual(state.identity.sources, changed.sources);
  assert.deepEqual(history.changedFiles, ['bench/release-ab/v200/plan.mjs', 'bench/release-ab/v200/runner.mjs', 'bench/release-ab/v200/instrument.mjs']);
  assert.deepEqual(history.oldSources, oldSources); assert.deepEqual(history.newSources, changed.sources);
  const md = readFileSync(join(out, 'summary.md'), 'utf8');
  const line = 'Changed scoring files: bench/release-ab/v200/plan.mjs, bench/release-ab/v200/runner.mjs.';
  assert.ok(md.includes(line)); assert.ok(md.indexOf(line) < md.indexOf('| Group | Task |'));
  assert.ok(md.indexOf('bench/release-ab/v200/runner.mjs') < md.indexOf('bench/release-ab/v200/instrument.mjs'));
  const id = identity(options(fixture(t)), { readGit: (root, ...args) =>
    ['status', 'diff', 'ls-tree'].includes(args[0]) ? '' : 'hash', readRuntime: () => 'own' });
  for (const file of ['bench/release-ab/v200/plan.mjs', 'bench/release-ab/v200/runner.mjs',
    'bench/release-ab/tripwire.json', 'bench/fowl/race-score.mjs']) assert.match(id.sources[file], /^[a-f0-9]{64}$/);
});

test('smoke-only untimed skips admission load reads, retains every other guard and marks all 59 slots', async t => {
  const args = ['--owner-away-file', join(tmpdir(), 'away'), '--out', join(tmpdir(), 'untimed'), '--untimed'];
  assert.equal(parseArgs(args, true).untimed, true);
  assert.throws(() => parseArgs(['--bank', 'validation-200test', ...args]), /smoke/i);
  await assert.rejects(runBank({ ...options(fixture(t)), untimed: true }, bankDeps(goodExecute)), /smoke/i);
  let checked = 0;
  await preflight('fixture', { untimed: true, check: async () => { checked++; }, loads: () => { throw Error('load read'); } });
  assert.equal(checked, 1);
  for (const cause of ['OWNER_AWAY_REQUIRED', 'LIVE_HOLD', 'PROOF_REFUSED'])
    await assert.rejects(preflight('fixture', { untimed: true, check: async () => { throw Error(cause); } }), new RegExp(cause));
  await assert.rejects(preflight('fixture', { check: async () => {}, loads: () => [99] }), /LOAD_NOT_QUIET/);
  const out = fixture(t), opt = { ...options(out), smoke: true, untimed: true };
  const deps = { ...bankDeps(async (row, root, dir, away, config) => {
    assert.equal(config.untimed, true); mkdirSync(dir);
    return { ...samples([row])[0], loadStart: [99, 98, 97], loadEnd: [96, 95, 94] };
  }), preflight: async (away, config) => { assert.equal(config.untimed, true); } };
  assert.equal(await runBank(opt, deps), 0);
  const state = readBank(out), report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.equal(state.untimed, true); assert.equal(report.untimed, true); assert.equal(report.timingResult, false);
  assert.equal(report.rows.length, 59);
  for (const row of report.rows) {
    assert.equal(row.untimed, true); assert.equal(row.timingResult, false); assert.deepEqual(row.loadStart, [99, 98, 97]);
  }
  assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /not a timing result/);
  assert.equal(await runBank({ ...opt, untimed: false, resume: true }, bankDeps(goodExecute)), 2);
  const dry = spawnSync(process.execPath, [join(ROOT, 'bench/release-ab/glide-smoke.mjs'), ...args, '--dry-run'], {
    env: { HOME: fixture(t), PATH: process.env.PATH },
    encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
  });
  assert.equal(dry.status, 1, dry.stderr); assert.match(dry.stdout, /not a timing result/);
  assert.match(dry.stdout, /NOT READY: 0\/59/);
});

test('two individually valid conflicting serving receipts stop for native and browser G, including Chrome', t => {
  for (const kind of ['native-haiku', 'safari-haiku', 'chrome-haiku']) {
    const row = plan().find(row => row.kind === kind && row.side === 'G');
    const f = receiptFixture(t, row, { native: kind === 'native-haiku', receipt: servingReceipt });
    const trace = join(f.dir, 'observations/tasks', row.task);
    const next = { ...servingReceipt, driverBuild: 'c'.repeat(64) };
    writeFileSync(join(trace, 'trace-2.jsonl'), [
      { direction: 'call-received', msg: { id: 2, params: { name: 'js' } } },
      { direction: 'to-client', msg: { id: 2, result: { runtimeReceipt: next } } },
    ].map(JSON.stringify).join('\n') + '\n');
    assert.throws(() => f.read(), /GLIDE_SERVING_BUILD_MISMATCH/);
  }
});

test('mid-run harness edit names both resume flags and keeps completed trials', async t => {
  const out = fixture(t), opt = { ...options(out), smoke: true }, first = plan(opt)[0];
  let changed = false;
  const current = () => ({ ...bankIdentity(), ...(changed ? { harnessHash: 'harness-2', sources: {
    ...bankIdentity().sources, 'bench/release-ab/v200/runner.mjs': 'runner-2' } } : {}) });
  const deps = { ...bankDeps(async (row, root, dir) => { mkdirSync(dir); changed = true; return samples([row])[0]; }), identity: current };
  assert.equal(await runBank(opt, deps), 2);
  const before = readBank(out), step = plan(opt)[1].id;
  assert.match(before.stop.cause, /BANK_IDENTITY_CHANGED.*--harness-changed.*--cleared/);
  assert.equal(before.stop.step, step);
  assert.equal(await runBank({ ...opt, resume: true, harnessChanged: 'Repair harness' }, { ...bankDeps(goodExecute), identity: current }), 2);
  assert.equal(await runBank({ ...opt, resume: true, cleared: step }, { ...bankDeps(goodExecute), identity: current }), 0);
  assert.deepEqual(readBank(out).completed[first.id], before.completed[first.id]);
});

test('first-cycle pass-loss checkpoint names systematic no-receipt failures', async t => {
  const out = fixture(t), opt = options(out);
  const deps = bankDeps(async (row, root, dir) => {
    mkdirSync(dir);
    return { ...samples([row])[0], ...(row.side === 'G' ? { passed: false, glideServed: false, cause: 'NO_GLIDE_RECEIPT' } : {}) };
  });
  assert.equal(await runBank(opt, deps), 1);
  const checkpoint = JSON.parse(readFileSync(join(out, 'checkpoint.json')));
  assert.equal(checkpoint.causeCounts.NO_GLIDE_RECEIPT, 59);
  assert.equal(readBank(out).stop, undefined);
  assert.equal(Object.keys(readBank(out).completed).length, 510);
});

test('receipts and summary retain the flags recorded from the actual child environment', async t => {
  const row = plan().find(row => row.side === 'G'), f = receiptFixture(t, row, { receipt: servingReceipt });
  const flags = { SLEIGHT_RUNTIME: 'own', SLEIGHT_BROWSER_CORE: 'future-fixture', AS3_WINDOW_PROMPT: 'fixture' };
  assert.deepEqual(resultReceipt(row, f.dir, { native: true }, { code: 0, flags }, f.root).flags, flags);
  const out = fixture(t);
  assert.equal(await runBank({ ...options(out), smoke: true }, bankDeps(async (row, root, dir) => {
    mkdirSync(dir); return { ...samples([row])[0], flags };
  })), 0);
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.ok(report.rows.every(row => JSON.stringify(row.flags) === JSON.stringify(flags)));
  assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /future-fixture/);
});

test('identity indexes actual Git harness blobs and hashes loaded sources from bytes', t => {
  const current = identity({ ...options(fixture(t)), smoke: true }, {
    // Permit this test's uncommitted edits while exercising every other real Git read.
    readGit: (root, ...args) => args[0] === 'status' ? '' : git(root, ...args),
  });
  assert.equal(current.sources['bench/fowl/rounds.sh'], `git-blob:${git(ROOT, 'rev-parse', 'HEAD:bench/fowl/rounds.sh')}`);
  assert.equal(current.sources['bench/release-ab/v200/plan.mjs'], execFileSync('/usr/bin/shasum',
    ['-a', '256', join(ROOT, 'bench/release-ab/v200/plan.mjs')], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' }).split(' ')[0]);
  assert.ok(Object.keys(current.sources).length > 1000);
  assert.ok(Object.keys(current.sources).every(path => !path.startsWith('/')));
});


test('GINT8 runner, queue and receipt verifiers count as scoring files', () => {
  for (const file of ['bench/release-ab/v200/runner.mjs', 'bench/release-ab/v200/queue.mjs', 'bench/timing.mjs', 'bench/glide-preflight.mjs'])
    assert.equal(scoringFile(file), true, file);
});
test('GINT8 corrupt G trace with zero receipts stops the trial', t => {
  const G = plan().find(row => row.kind === 'native-haiku' && row.side === 'G');
  const f = receiptFixture(t, G);
  const trace = join(f.dir, 'observations/tasks', G.task); mkdirSync(trace, { recursive: true });
  writeFileSync(join(trace, 'trace-1.jsonl'), '{torn receipt\n');
  assert.throws(() => f.read({ build: 'b'.repeat(64), binarySha256: 'a'.repeat(64) }), /GLIDE_RECEIPT_TRACE_MALFORMED/);
});

test('owner bank uses baseline A only on Chrome, with an E/G-only first-cycle checkpoint', () => {
  const rows = plan(), native = rows.filter(row => ENGINE_GROUPS.includes(row.kind));
  assert.ok(native.every(row => row.side === 'E' || row.side === 'G'));
  assert.equal(rows.filter(row => row.side === 'A').length, 78);
  assert.ok(rows.filter(row => row.side === 'A').every(row => row.kind.startsWith('chrome-')));
  const checkpointRows = rows.filter(row => ENGINE_GROUPS.includes(row.kind) && row.round === 1);
  assert.equal(checkpointRows.length, 118);
  const checkpoint = score(samples(checkpointRows), { checkpoint: true });
  assert.equal(checkpoint.pass, true); assert.deepEqual(checkpoint.release, []);
  const forbidden = { ...native[0], side: 'A', id: native[0].id.replace('-E-', '-A-'), runtime: 'engine', noGlideLeak: true };
  assert.match(score([...samples(), forbidden]).errors.join(), /Unexpected trial/);
  const verdict = score(samples());
  assert.deepEqual(verdict.release.map(group => group.kind), ['chrome-haiku', 'chrome-opus']);
  const chromeLoss = samples();
  chromeLoss.filter(row => row.kind === 'chrome-haiku' && row.side === 'G').slice(0, 2).forEach(row => { row.passed = false; });
  assert.equal(score(chromeLoss).releasePass, false, 'Chrome A/G retains its pass-loss gate');
  const report = summary(samples(), rows, null, verdict);
  assert.deepEqual(report.arms, { A: 78, E: 177, G: 255 });
  assert.match(markdown(report), /A\/G covers Chrome only; native slots compare E\/G/);
});
