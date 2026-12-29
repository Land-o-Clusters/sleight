// Regenerate after reviewing built-in art. Never register fixtures or imported packs.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_CHARACTER_IDS, builtinCharactersDirectory } from '../plugins/sleight/lib/hand/character.mjs';

export function rigManifest(root = builtinCharactersDirectory()) {
  const folder = join(root, 'rigs'), pins = {};
  if (realpathSync(folder) !== folder) throw Error('Noncanonical rig directory');
  for (const id of [...BUILTIN_CHARACTER_IDS].sort()) {
    const path = join(folder, id + '.json'), stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 524288) throw Error('Invalid rig file for ' + id);
    const data = readFileSync(path), rig = JSON.parse(data);
    if (rig.id !== id || rig.version !== 1) throw Error('Unexpected rig identity for ' + id);
    pins[id] = createHash('sha256').update(data).digest('hex');
  }
  return { version: 1, pins };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const manifest = rigManifest(), path = join(builtinCharactersDirectory(), 'rigs', 'pins.json');
  const temp = path + '.' + process.pid;
  writeFileSync(temp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o644 });
  renameSync(temp, path);
  console.log('Pinned ' + Object.keys(manifest.pins).length + ' built-in rigs');
}
