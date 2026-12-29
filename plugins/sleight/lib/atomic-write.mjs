import * as atomicFS from 'node:fs';

// The writers publish synchronously, so calls in the same process cannot overlap at the temp path.
export function writeFileAtomic(path, data, { mode = 0o666, exactMode = false, sync = false, beforeRename, io = atomicFS } = {}) {
  const temporary = `${path}.${process.pid}.tmp`;
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = atomicFS.constants;
  const flags = O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW;
  let fd;
  try { fd = io.openSync(temporary, flags, mode); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stale = io.lstatSync(temporary), uid = process.getuid?.();
    if (!stale.isFile() || uid === undefined || stale.uid !== uid)
      throw Object.assign(new Error('ATOMIC_WRITE_TEMP_UNSAFE'), { code: 'ATOMIC_WRITE_TEMP_UNSAFE' });
    io.unlinkSync(temporary);
    fd = io.openSync(temporary, flags, mode);
  }
  try {
    try {
      if (exactMode) io.fchmodSync(fd, mode);
      io.writeFileSync(fd, data);
      if (sync) io.fsyncSync(fd);
    } finally { io.closeSync(fd); }
    beforeRename?.();
    io.renameSync(temporary, path);
  } catch (error) {
    try { io.unlinkSync(temporary); } catch { /* Preserve the write error. */ }
    throw error;
  }
}
