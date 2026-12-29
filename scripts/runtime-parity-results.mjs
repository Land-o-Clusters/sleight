// Offline evidence inventory. This never writes runtime-proof qualification artifacts.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, relative, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

const hash = value => createHash('sha256').update(value).digest('hex');
const repository = fileURLToPath(new URL('../', import.meta.url));
const sha = value => /^[a-f0-9]{40}$/.test(value);
const testPath = value => /^tests\/[a-z0-9/-]+(?:\.real)?\.test\.mjs$/i.test(value);
const gitCommit = root => execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], {
  cwd: root, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
}).trim();

export function summarizeTap(output) {
  const counts = {};
  for (const [tap, key] of [['tests', 'tests'], ['pass', 'passed'], ['fail', 'failed'],
    ['cancelled', 'cancelled'], ['skipped', 'skipped'], ['todo', 'todo']]) {
    const matches = [...output.matchAll(new RegExp(`^# ${tap} (\\d+)\\r?$`, 'gm'))];
    if (matches.length !== 1) throw Error(`Missing or duplicate TAP total: ${tap}`);
    counts[key] = Number(matches[0][1]);
    if (!Number.isSafeInteger(counts[key])) throw Error('Invalid TAP count');
  }
  if (counts.tests !== counts.passed + counts.failed + counts.cancelled + counts.skipped + counts.todo) {
    throw Error('Contradictory TAP totals');
  }
  return counts;
}

export function regenerateResults(manifest, { root = repository, records, commit } = {}) {
  if (!sha(commit)) throw Error('An exact source commit is required');
  return { ...manifest, rows: manifest.rows.map(row => {
    const proof = row.offlineProof;
    if (!proof || !Array.isArray(proof.testFiles)) throw Error(`Missing offline proof mapping: ${row.id}`);
    const evidence = [], unavailable = [];
    for (const file of proof.testFiles) {
      if (!testPath(file)) throw Error('Invalid test path');
      const name = basename(file);
      try {
        const record = JSON.parse(readFileSync(join(records, name + '.json'), 'utf8'));
        if (record.schema !== 'sleight.runtime-parity-offline-run/1' || record.commit !== commit ||
          record.dirty === true || record.testFile !== file || record.testSha256 !== hash(readFileSync(join(root, file))) ||
          record.output !== name + '.tap' || !Number.isInteger(record.exitCode) || record.exitCode < 0) throw Error('Stale record');
        const output = readFileSync(join(records, record.output), 'utf8');
        if (hash(output) !== record.outputSha256) throw Error('Changed TAP output');
        evidence.push({ testFile: file, record: relative(root, join(records, name + '.json')),
          exitCode: record.exitCode, ...summarizeTap(output) });
      } catch { unavailable.push(file); }
    }
    const counts = Object.fromEntries(['tests', 'passed', 'failed', 'cancelled', 'skipped', 'todo']
      .map(key => [key, evidence.reduce((total, run) => total + run[key], 0)]));
    const failed = evidence.some(run => run.exitCode !== 0 || run.failed || run.cancelled);
    const partial = !evidence.length || unavailable.length || evidence.some(run => !run.passed || run.skipped || run.todo);
    const status = failed ? 'failed' : proof.disposition === 'failed' ? 'failed'
      : proof.disposition === 'live-only' ? 'live-only' : proof.disposition === 'missing' || partial ? 'missing' : 'passed';
    return { ...row, result: { status, scope: 'offline', commit, ...counts, evidence, reason: proof.reason,
      ...(unavailable.length ? { unavailable } : {}) } };
  }) };
}

async function runTest(file, records, root) {
  if (!testPath(file)) throw Error('Select one repository test file');
  const commit = gitCommit(root), testSha256 = hash(readFileSync(join(root, file)));
  const dirty = !!execFileSync('/usr/bin/git', ['status', '--porcelain', '--', 'plugins', 'tests', 'scripts'], {
    cwd: root, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
  }).trim();
  if (dirty) throw Error('Commit source, scripts and tests before recording parity runs');
  const config = mkdtempSync(join(tmpdir(), 'lane-claude-'));
  mkdirSync(records, { recursive: true });
  let output = '', stderr = '';
  try {
    const child = spawn('/usr/bin/nice', ['-n', '20', process.execPath, '--test', '--test-reporter=tap', file], {
      cwd: root, env: { ...process.env, CLAUDE_CONFIG_DIR: config }, stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 900000, killSignal: 'SIGKILL',
    });
    child.stdout.on('data', bytes => { output += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    const exitCode = await new Promise((fulfill, reject) => {
      child.once('error', reject); child.once('close', (code, signal) => fulfill(code ?? (signal ? 128 : 1)));
    });
    // Preserve failures and malformed output too, so an interrupted run replaces an old pass.
    const rawOutputSha256 = hash(output);
    output = output.replaceAll(root.replace(/\/$/, ''), '<repo>').replaceAll(homedir(), '~');
    const name = basename(file), record = { schema: 'sleight.runtime-parity-offline-run/1', commit, dirty, testFile: file,
      testSha256, exitCode, output: name + '.tap', outputSha256: hash(output), rawOutputSha256,
      sanitization: 'repository path becomes <repo>; home becomes ~' };
    writeFileSync(join(records, name + '.tap'), output);
    writeFileSync(join(records, name + '.json'), JSON.stringify(record, null, 2) + '\n');
    if (stderr) process.stderr.write(stderr);
    let counts;
    try { counts = summarizeTap(output); } catch { process.stdout.write(output); }
    console.log(JSON.stringify({ testFile: file, exitCode, ...counts }));
    if (exitCode) process.stdout.write(output);
    return exitCode;
  } finally { rmSync(config, { recursive: true, force: true }); }
}

async function main(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!['--run', '--records', '--commit'].includes(args[index]) || !args[index + 1] || options[args[index]]) throw Error('Invalid arguments');
    options[args[index]] = args[index + 1];
  }
  const records = resolve(options['--records'] ?? join(repository, 'bench/runtime-parity-results'));
  if (options['--run']) return runTest(options['--run'], records, repository);
  const path = join(repository, 'bench/runtime-parity.json');
  const manifest = regenerateResults(JSON.parse(readFileSync(path, 'utf8')), {
    root: repository, records, commit: options['--commit'] ?? gitCommit(repository),
  });
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify(manifest.rows.reduce((totals, row) => {
    totals[row.result.status] = (totals[row.result.status] ?? 0) + 1; return totals;
  }, {})));
  return 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 1; });
}
