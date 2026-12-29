import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { cacheIdentity, marker, recorded, recordCreation } from '../../plugins/sleight/lib/cache-entry.mjs';

// The longest case allows 30 minutes and swiftc gets five. A live test keeps
// its claim even after a day (for example, when a laptop has been asleep).
const maxAge = 24 * 3600000;
const entryName = /^glf1a-[a-f0-9]{16}$/;
function owned(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o022 || realpathSync(path) !== path)
    throw Error('Unsafe glf1a cache directory');
  return stat;
}
function alive(pid) {
  try { process.kill(Number(pid), 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

// Both users and sweepers register before looking for competitors. If two
// arrive together at least one backs off. A second user can build privately.
function claim(cache, name) {
  const prefix = '.' + name + '-';
  const mine = mkdtempSync(join(cache, prefix + process.pid + '-'));
  const release = () => { try { rmdirSync(mine); } catch {} };
  try {
    for (const file of readdirSync(cache)) {
      if (!file.startsWith(prefix) || join(cache, file) === mine) continue;
      const pid = /^([1-9]\d*)-[a-zA-Z0-9]{6}$/.exec(file.slice(prefix.length))?.[1];
      if (!pid || alive(pid)) { release(); return; }
      // A dead pid stops protecting the entry. Its unregistered claim
      // directory still belongs to whoever created it.
      const orphan = join(cache, file);
      try {
        owned(orphan);
        if (readdirSync(orphan).length) { release(); return; }
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return release;
  } catch (error) { release(); throw error; }
}

function registered(path) {
  const files = readdirSync(path);
  if (files.length === 1) return recorded(path, 'glf1a-empty');
  return files.length === 2 && files.includes(marker) && files.includes('driver') &&
    recorded(path, 'glf1a', [path, cacheIdentity(join(path, 'driver'))]);
}

function sweep(cache, current) {
  for (const name of readdirSync(cache)) {
    if (name === current || !entryName.test(name)) continue;
    const path = join(cache, name);
    try {
      if (Date.now() - owned(path).mtimeMs <= maxAge || !registered(path)) continue;
      const release = claim(cache, name);
      if (!release) continue;
      try {
        if (Date.now() - owned(path).mtimeMs <= maxAge) continue;
        // Every legacy fixture filename protects the entry, even after exit.
        if (!registered(path)) continue;
        rmSync(path, { recursive: true });
      } finally { release(); }
    } catch { /* Leave unknown entries for a later run. */ }
  }
}

export function glf1aDriver(cache, run, source, compile) {
  const name = 'glf1a-' + createHash('sha256').update(source).digest('hex').slice(0, 16);
  try { mkdirSync(cache, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  owned(cache);
  sweep(cache, name);
  const release = claim(cache, name);
  try {
    let root = release ? join(cache, name) : run, created = false;
    if (release) {
      try { mkdirSync(root, { mode: 0o700 }); created = true; }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      owned(root);
      if (created) recordCreation(root, 'glf1a-empty');
      // An existing driver is still readable. Never fill an old directory.
      else if (!lstatSync(join(root, 'driver'), { throwIfNoEntry: false })) root = run;
    }
    owned(root);
    const binary = join(root, 'driver'), cached = lstatSync(binary, { throwIfNoEntry: false });
    if (cached && (!cached.isFile() || cached.uid !== process.getuid())) throw Error('Unsafe glf1a driver');
    if (!cached) {
      // A killed test can leave a compiler writing its output. Only publish
      // a complete binary and never reuse another run's compiler paths.
      const output = join(run, 'driver.tmp');
      compile(root, output);
      if (created) {
        if (!registered(root)) throw Error('Unsafe glf1a publication');
        unlinkSync(join(root, marker));
        recordCreation(root, 'glf1a', [root, cacheIdentity(output)]);
      }
      renameSync(output, binary);
    }
    const now = new Date();
    if (release && root !== run && registered(root)) utimesSync(root, now, now);
    return { binary, release };
  } catch (error) { release?.(); throw error; }
}
