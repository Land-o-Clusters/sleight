import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nightlyFiles, tierFiles, testSchedule } from './test-tiers.mjs';
import { mergeScope } from './lib/merge-plan.mjs';
import { checkLaneHygiene } from './lib/lane-hygiene.mjs';
import { auditResults, reconcile } from './lib/merge-report.mjs';
import { refusals } from '../tests/tiers/refusals.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function run(command, args, env) {
  const child = spawn(command, args, { cwd: root, stdio: 'inherit', env });
  const interrupt = () => child.kill('SIGINT'), terminate = () => child.kill('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    return await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => signal ? reject(Error(command + ' interrupted by ' + signal)) : resolve(code));
    });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
}

export async function nightlyJobs(runJob) {
  const check = await runJob('check');
  if (check === 130 || check === 143) return check;
  const bench = await runJob('test:bench');
  return check || bench;
}

export async function qualify([mode, against, ...extra]) {
  const nightly = mode === 'nightly';
  if (!['merge', 'plan', 'nightly'].includes(mode) || (!nightly && against) || extra.length)
    throw Error('Expected plan, merge or nightly [merge-results.json]');
  const scope = nightly ? { changed: [] } : mergeScope(root);
  const required = tierFiles('merge', root, scope);
  if (mode === 'plan') {
    console.log(JSON.stringify({ ...testSchedule('merge', required), refusals }, null, 2));
    return 0;
  }
  if (!nightly) {
    const issues = checkLaneHygiene(root, scope.added);
    if (issues.length) throw Error(issues.join('\n'));
  }
  const files = nightly ? [...nightlyFiles('check'), ...nightlyFiles('bench')] : required;
  const flags = { node: process.version, platform: process.platform, SLEIGHT_POLICY_TITLE_COMPARISON: '1' };
  // The default invariant shard must not inherit experimental flags.
  for (const name of ['DIRECT', 'BIND', 'ABSORB'])
    if (process.env['SLEIGHT_GLIDE_' + name] !== undefined) throw Error('unset SLEIGHT_GLIDE_' + name + ' for qualification');
  mkdirSync(join(root, '.dev'), { recursive: true });
  const directory = mkdtempSync(join(root, '.dev', mode + '-'));
  const env = { ...process.env, SLEIGHT_TIER_REPORT: directory, SLEIGHT_POLICY_TITLE_COMPARISON: flags.SLEIGHT_POLICY_TITLE_COMPARISON };
  console.log('Test evidence:', directory);
  const status = nightly ? await nightlyJobs(script => run('npm', ['run', script], env))
    : await run(process.execPath, ['scripts/test-tiers.mjs', 'merge'], env);
  const parts = readdirSync(directory).filter(name => /^\d+\.json$/.test(name));
  const rows = parts.flatMap(name => JSON.parse(readFileSync(join(directory, name), 'utf8')));
  const result = { mode, flags, files, rows, status };
  try {
    if (status) return status;
    auditResults(files, rows, required);
    if (against) {
      const merge = JSON.parse(readFileSync(against, 'utf8'));
      if (merge.mode !== 'merge' || merge.status !== 0) throw Error('expected successful merge test results');
      auditResults(merge.files, merge.rows);
      reconcile(merge, result);
    }
  } catch (error) {
    result.status = 1;
    throw error;
  } finally {
    writeFileSync(join(directory, 'results.json'), JSON.stringify(result), { flag: 'wx', mode: 0o600 });
    for (const name of parts) unlinkSync(join(directory, name));
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await qualify(process.argv.slice(2));
