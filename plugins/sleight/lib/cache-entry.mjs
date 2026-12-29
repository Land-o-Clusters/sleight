import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Retention only. Never use a creation record to validate a binary or grant access.
// Bind the record to the actual filesystem object, even across a staging rename.
export function cacheIdentity(path, directory = false) {
  const stat = lstatSync(path, { bigint: true });
  if (stat.uid !== BigInt(process.getuid()) || stat.mode & 0o022n ||
      (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n))
    throw Error('Unsafe cache entry');
  // Darwin can move a directory's birth time back when setting its last-use
  // mtime. Its device and inode remain stable across both touches and rename.
  return (directory ? [stat.dev, stat.ino] : [stat.dev, stat.ino, stat.birthtimeNs]).join(':');
}

export const marker = '.sleight-created-v1';
function fingerprint(path, kind, binding) {
  if (typeof binding === 'function') binding = binding();
  return createHash('sha256').update(JSON.stringify([marker, kind, cacheIdentity(path, true), binding])).digest('hex');
}

// Call only for an exclusively created directory. A missing/partial record
// strands the entry safely. Neither lookup nor maintenance may backfill one.
export function recordCreation(path, kind, binding = path) {
  writeFileSync(join(path, marker), fingerprint(path, kind, binding), { flag: 'wx', mode: 0o600 });
}

export function recorded(path, kind, binding = path) {
  try {
    if (!lstatSync(path).isDirectory()) return false;
    const file = join(path, marker), stat = lstatSync(file);
    return stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o600 &&
      stat.size === 64 && realpathSync(file) === file && readFileSync(file, 'utf8') === fingerprint(path, kind, binding);
  } catch { return false; }
}
