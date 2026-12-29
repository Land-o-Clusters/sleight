// Only load in a fake sitting or a dry-run/build-only CLI child. Keep explicit
// hold probes and every other filesystem read (including dangling links) intact.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const { lstatSync } = fs;
fs.lstatSync = (path, ...args) => {
  if (path === '/tmp/sleight-hold') throw Object.assign(Error('offline fixture'), { code: 'ENOENT' });
  return lstatSync(path, ...args);
};
syncBuiltinESMExports();

export const offlineHoldArg = '--import=' + import.meta.url;
export function restoreHold() {
  fs.lstatSync = lstatSync;
  syncBuiltinESMExports();
}
