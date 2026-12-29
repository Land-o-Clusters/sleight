// Focused Node suite measurement. The caller owns scheduling and supplies explicit repository test files.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconcile } from '../bench/swift-receipt.mjs';
import { testSwiftEnvironment } from './test-tiers.mjs';

const [concurrency, destination, ...files] = process.argv.slice(2);
if (!['4', '6', '8'].includes(concurrency) || !destination || !files.length || files.some(file => !file.endsWith('.test.mjs')))
  throw Error('usage: node scripts/measure-test-plumbing.mjs 4|6|8 OUTPUT_PREFIX TEST_FILES...');
const census = mkdtempSync(join(tmpdir(), 'sleight-measure-census-'));
const preload = fileURLToPath(new URL('../tests/fixtures/swift-compile-metrics.mjs', import.meta.url));
const cache = mkdtempSync(join(tmpdir(), 'sleight-measure-swift-'));
const start = Date.now(), loads = [loadavg()];
const sampler = setInterval(() => loads.push(loadavg()), 1000);
const reporter = fileURLToPath(new URL('../tests/fixtures/file-timing-reporter.mjs', import.meta.url));
const args = ['--test', `--test-concurrency=${concurrency}`, '--test-reporter=tap', `--test-reporter-destination=${destination}.tap`,
  `--test-reporter=${reporter}`, `--test-reporter-destination=${destination}.tsv`, ...files];
const child = spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env,
  ...testSwiftEnvironment(cache, process.env.NODE_TEST_SWIFT_FIXTURE_BANK),
  NODE_TEST_SWIFT_CACHE_METRICS: '1', NODE_TEST_SWIFT_CENSUS_ROOT: census,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}` } });
const forward = signal => child.kill(signal);
process.on('SIGINT', forward); process.on('SIGTERM', forward);
child.once('error', error => { console.error(error); process.exitCode = 1; });
child.once('close', (code, signal) => {
  clearInterval(sampler); process.off('SIGINT', forward); process.off('SIGTERM', forward); loads.push(loadavg());
  const rows = readdirSync(census).flatMap(file => readFileSync(join(census, file), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse));
  const { compilers, requests: events } = reconcile(rows);
  const summary = { compilerLaunches: compilers.length, concurrency: Number(concurrency), files: files.length, wallSeconds: (Date.now() - start) / 1000, exitCode: code, signal,
    loadStart: loads[0], loadEnd: loads.at(-1), loadAverage: [0, 1, 2].map(i => loads.reduce((sum, row) => sum + row[i], 0) / loads.length),
    loadMax: [0, 1, 2].map(i => Math.max(...loads.map(row => row[i]))),
    adapterRequests: events.length, bypasses: events.filter(row => row.event === 'bypass').length,
    interrupted: compilers.filter(row => row.interrupted).length,
    unreconciled: events.filter(row => row.launches !== (row.event === 'hit' || row.injected || row.failed && !row.launches ? 0 : 1)).length,
    cachedCompiles: events.filter(row => row.event === 'compile').length, cacheHits: events.filter(row => row.event === 'hit').length };
  writeFileSync(destination + '.compilers.json', JSON.stringify(compilers, null, 2) + '\n');
  writeFileSync(destination + '.cache.json', JSON.stringify(events, null, 2) + '\n');
  writeFileSync(destination + '.loads.json', JSON.stringify(loads, null, 2) + '\n');
  writeFileSync(destination + '.json', JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary));
  rmSync(cache, { recursive: true, force: true });
  rmSync(census, { recursive: true, force: true });
  process.exitCode = code ?? 1;
});
