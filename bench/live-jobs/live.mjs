#!/usr/bin/env node
import { homedir } from 'node:os';
import { isAbsolute, normalize, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStartState, startKinds } from './start-state.mjs';

const usage = 'usage: live <kind> --tree PATH --preflight-only [--owner-away-file PATH --slot-dir PATH ' +
  '--watcher-heartbeat PATH | --watcher-log PATH] [--target-bundle ID] [--fixture-root PATH] ' +
  '[--fixture-rect X,Y,W,H] [--last-engine-file PATH] [--ownership-file PATH] [--out PATH] [--temp-dir PATH]';

const onePath = new Map([
  ['--tree', 'tree'], ['--owner-away-file', 'ownerAwayFile'], ['--watcher-heartbeat', 'watcherHeartbeat'],
  ['--watcher-log', 'watcherLog'], ['--last-engine-file', 'lastEngineFile'], ['--out', 'out'],
  ['--temp-dir', 'tempDir'], ['--ownership-file', 'ownershipFile'],
]);
const defaultTargets = ['com.apple.finder', 'com.apple.TextEdit', 'com.apple.calculator', 'com.apple.Chess',
  'com.apple.Preview', 'com.apple.iCal', 'com.apple.Notes', 'com.apple.Safari', 'org.mozilla.firefox',
  'com.google.Chrome', 'net.imput.helium', 'com.microsoft.Word', 'com.microsoft.Excel', 'com.microsoft.VSCode',
  'com.tinyspeck.slackmacgap', 'com.spotify.client'];

export function parseStartStateArgs([kind, ...args], { home = homedir(), inheritedTemp = process.env.TMPDIR } = {}) {
  if (!Object.hasOwn(startKinds, kind)) throw Error(usage);
  const options = { kind, inheritedTemp, targetBundles: [], slotDirs: [], fixtureRoots: [], coverRects: [] };
  let preflightOnly = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--preflight-only' && !preflightOnly) { preflightOnly = true; continue; }
    const value = args[++i];
    if (!value || value.startsWith('--')) throw Error(usage);
    if (flag === '--target-bundle' && /^[\w.-]+$/.test(value)) options.targetBundles.push(value);
    else if (flag === '--fixture-rect') {
      const parts = value.split(',');
      const [x, y, width, height] = parts.map(Number);
      if (parts.length !== 4 || parts.some(part => !part.trim() || !Number.isFinite(Number(part))) ||
        width <= 0 || height <= 0) throw Error(usage);
      options.coverRects.push({ x, y, width, height });
    } else if (isAbsolute(value)) {
      const field = onePath.get(flag);
      if (field && options[field] === undefined) options[field] = value;
      else if (flag === '--slot-dir') options.slotDirs.push(value);
      else if (flag === '--fixture-root') options.fixtureRoots.push(normalize(value).replace(/\/$/, '') || '/');
      else throw Error(usage);
    } else throw Error(usage);
  }
  if (!options.tree || !preflightOnly || (options.watcherHeartbeat && options.watcherLog)) throw Error(usage);
  if (!options.targetBundles.length) options.targetBundles = defaultTargets;
  const armHome = join(home, 'Library', 'Caches', 'sleight-bench');
  options.config = join(armHome, 'sleight-arm', 'claude');
  options.claude = join(armHome, 'world-cli', 'node_modules', '.bin', 'claude');
  return options;
}

export async function liveMain(args, { run = runStartState, write = console.log } = {}) {
  let options;
  try { options = parseStartStateArgs(args); }
  catch { write(usage); return 64; }
  const result = await run(options, { write });
  return result.exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await liveMain(process.argv.slice(2));
