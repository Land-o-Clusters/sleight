// Run directly on a Mac or as an explicit node --test file. --prepare warms
// both normal helper builds before a timed sitting. No app names in the log.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const base = '491114cc56f2c9543583d221b3a708dc861d061b';
const root = new URL('../', import.meta.url);

async function prepare(tree) {
  const load = file => import(new URL('plugins/sleight/lib/' + file + '.mjs', tree));
  const { createMacDriverClient } = await load('mac-driver/client');
  const { createCua } = await load('repl/cua');
  const { createPermissionCheck } = await load('permissions');
  const { ownedHelperPid } = await load('owned-helpers');
  const { systemExecutable } = await load('platform/darwin-ancestry');
  const { createMacSafety, loadMacAppPolicy, macHostProcessAncestry, macProcessParents, macOwnHostPid } = await load('mac-safety');
  const client = createMacDriverClient();
  let counts;
  const driver = { supports: client.supports, async request(method, params, options) {
    // Isolate getApp's first policy check. The helper returns no windows in
    // appsOnly mode, so the call ends before a card, lease or AX read.
    const reply = await client.request(method, method === 'resolveApp' ? { ...params, appsOnly: true } : params, options);
    if (method === 'getState') {
      counts.running = reply.apps.length;
      counts.withFacts = reply.apps.filter(app => app.process !== undefined).length;
    }
    if (method === 'resolveApp') counts.withFacts = Number(reply.process !== undefined);
    return reply;
  } };
  const run = (file, ...args) => {
    if (file === '/bin/ps') counts.ps++;
    if (file === '/usr/sbin/lsof') counts.lsof++;
    return execFileSync(file, ...args);
  };
  const safety = createMacSafety({ driver, lease: { close() {} }, permissions: createPermissionCheck(),
    ancestry: options => macHostProcessAncestry({ driver, run, ...options }),
    targetParents: (pid, budgetMs) => macProcessParents({ pid, run, budgetMs }),
    ownHostPid: macOwnHostPid({ owned: ownedHelperPid, run }),
    policy: await loadMacAppPolicy({ executable: (...args) => { counts.lsof++; return systemExecutable(...args); } }) });
  const cua = createCua({ platform: 'darwin', request: safety.request, write() {} });
  try { await client.ping(); }
  catch (error) { await client.close(); throw error; }
  return {
    async sample() {
      counts = { ps: 0, lsof: 0 };
      const start = performance.now();
      const result = await cua.getState();
      return { result, stats: { ...counts, ms: Math.round(performance.now() - start),
        listed: result.apps.length, errors: result.errors.length } };
    },
    async resolve(id) {
      counts = { ps: 0, lsof: 0 };
      const start = performance.now();
      try { await cua.getApp(id, { launch: false }); }
      catch (error) {
        if (error.code === 'NO_WINDOWS_AVAILABLE') return { ...counts, ms: Math.round(performance.now() - start) };
        throw error;
      }
      throw Error('Expected metadata only');
    },
    async close() { try { await safety.close(); } finally { await client.close(); } },
  };
}

async function main() {
  if (process.platform !== 'darwin') throw Error('Mac required');
  const dir = trackTemp(mkdtempSync(join(realpathSync(tmpdir()), 'sleight-get-state-')));
  const arms = {};
  try {
    const archive = join(dir, 'base.tar');
    execFileSync('/usr/bin/git', ['archive', '--output=' + archive, base, '--', 'plugins/sleight'], { cwd: root });
    execFileSync('/usr/bin/tar', ['-xf', archive, '-C', dir]);
    arms.before = await prepare(pathToFileURL(dir + '/'));
    arms.after = await prepare(root);
    if (process.argv.includes('--prepare')) return;
    let target;
    for (let pair = 1; pair <= 5; pair++) {
      const samples = {};
      const order = pair % 2 ? ['before', 'after'] : ['after', 'before'];
      for (const arm of order) samples[arm] = await arms[arm].sample();
      const { before, after } = samples;
      const same = isDeepStrictEqual(before.result, after.result);
      console.log(JSON.stringify({ pair, before: before.stats, after: after.stats, same }));
      if (!same || !before.stats.ps || !after.stats.withFacts || after.stats.ps) process.exitCode = 1;
      target ??= after.result.apps.find(({ id }) => [before, after].every(({ result }) =>
        result.apps.filter(app => app.id === id).length === 1))?.id;
      if (!target) continue;
      const resolution = {};
      for (const arm of order) resolution[arm] = await arms[arm].resolve(target);
      console.log(JSON.stringify({ pair, resolution }));
      if (!resolution.before.ps || !resolution.after.withFacts || resolution.after.ps) process.exitCode = 1;
    }
    if (!target) throw Error('No shared running app for the resolution check');
  } finally {
    try { await Promise.all(Object.values(arms).map(arm => arm.close())); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  }
}

if (import.meta.main) await main();
