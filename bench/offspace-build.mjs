// Non-drawing tool build. The caller owns its ordinary terminal control channel.
import { mkdirSync, rmSync, lstatSync, readFileSync, accessSync, constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const pointer = 'plugins/sleight/lib/mac-driver/native/DriverPointer.swift';
const pointerSources = ['bench/offspace-probe.swift', pointer, 'plugins/sleight/lib/mac-driver/native/DriverRefusalSites.swift'];
export function offspaceBuildPlan(tools, { root = fileURLToPath(new URL('../', import.meta.url)) } = {}) {
  if (!tools || resolve(tools) !== tools) throw Error('ABSOLUTE_TOOLS_REQUIRED');
  const plan = { tools, drawing: false, input: 0, capture: 0, sources: ['bench/runtime-probe-host.swift', 'bench/sitting-guard.swift',
    'bench/fowl/host-monitor.swift', ...pointerSources, 'bench/rt31-probe.swift'],
  flags: ['SLEIGHT_POINTER_STANDALONE'] };
  for (const source of plan.sources) {
    try {
      const path = join(root, source), stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw Error('unsafe source');
      accessSync(path, constants.R_OK);
    } catch { throw Error('BUILD_INPUT_UNAVAILABLE: ' + source); }
  }
  if (!readFileSync(join(root, pointer), 'utf8').includes('SLEIGHT_POINTER_STANDALONE')) throw Error('BUILD_INPUT_STANDALONE_FLAG_MISSING');
  try { accessSync('/usr/bin/xcrun', constants.X_OK); } catch { throw Error('BUILD_INPUT_XCRUN_UNAVAILABLE'); }
  return plan;
}
export async function buildOffspaceTools(tools) {
  offspaceBuildPlan(tools);
  const { buildSittingTools } = await import('./runtime-owner-away.mjs');
  const { runOwned } = await import('./preapproved-process.mjs');
  await buildSittingTools(tools);
  const cache = join(tools, 'offspace-modules'); mkdirSync(cache, { mode: 0o700 });
  try {
    for (const [name, args] of [
      ['desktop-monitor', ['bench/fowl/host-monitor.swift']],
      ['offspace-probe', ['-D', 'SLEIGHT_POINTER_STANDALONE', '-parse-as-library', ...pointerSources]],
    ]) {
      const r = await runOwned('/usr/bin/xcrun', ['swiftc', '-module-cache-path', cache, ...args, '-o', join(tools, name)], { timeoutMs: 180000 });
      if (r.exit?.code !== 0 || !r.groupClean) throw Error('OFFSPACE_BUILD_FAILED');
    }
  } finally { rmSync(cache, { recursive: true, force: true }); }
  return offspaceBuildPlan(tools);
}
export async function main(args = process.argv.slice(2)) {
  const dry = args.includes('--dry-run'), rest = args.filter(a => a !== '--dry-run');
  if (rest.length !== 2 || rest[0] !== '--tools' || args.filter(a => a === '--dry-run').length > 1) throw Error('INVALID_OPTION');
  const plan = offspaceBuildPlan(rest[1]);
  if (!dry) await buildOffspaceTools(plan.tools);
  console.log(JSON.stringify({ ...plan, dryRun: dry })); return 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
