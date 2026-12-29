import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

const statePath = home => join(home, 'Library/Application Support/sleight/runtime-setup.json');
const valid = selected => selected === 'own' || selected === 'engine';

// Diagnostic only: this records setup's branch and never changes runtime selection or grants.
export async function writeSetupRuntime(selected, { home = userInfo().homedir } = {}) {
  if (!valid(selected)) throw Error('RUNTIME_SETUP_INVALID');
  const { writeConfigFile } = await import('./direct-browser/turbo-setup.mjs');
  writeConfigFile(statePath(home), { version: 1, selected });
}

export function readSetupRuntime({ home = userInfo().homedir, uid = process.getuid?.() } = {}) {
  const path = statePath(home);
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o777) !== 0o600 || stat.size > 128 ||
        realpathSync(path) !== path) throw Error('RUNTIME_SETUP_UNSAFE');
    const bytes = Buffer.alloc(129);
    const size = readSync(fd, bytes, 0, bytes.length, 0);
    if (size > 128) throw Error('RUNTIME_SETUP_INVALID');
    const data = JSON.parse(bytes.subarray(0, size).toString('utf8'));
    if (data?.version !== 1 || !valid(data.selected) || Object.keys(data).sort().join() !== 'selected,version') {
      throw Error('RUNTIME_SETUP_INVALID');
    }
    return data.selected;
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw Error('RUNTIME_SETUP_UNREADABLE');
  } finally { if (fd !== undefined) closeSync(fd); }
}
