// Import this first in a test file that locks its own folders. Root reads and writes files of any mode, and the release runs
// the suite as root in a container, so there this process becomes an ordinary user before it makes anything.
const NOBODY = 65534;
if (process.getuid?.() === 0) {
  process.setgroups([]); process.setgid(NOBODY); process.setuid(NOBODY);
}
