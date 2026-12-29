// Benchmark authority is code-supplied. Production has no environment path override.
import * as fs from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { benchmarkApps } from './approve.mjs';
import { plainChromiumApps, raceApps } from './fowl/support.mjs';
import { APPS as raceNames } from './fowl/origin-hook.mjs';
import { PreapprovedApps } from '../plugins/sleight/lib/preapproved.mjs';

export function benchmarkApprovalApps({ race, fixtureOnly = false, browserOnly = false, suite = 'world', taskIds = [], ownerPresent = false } = {}) {
  if (race) {
    // Keep the race's existing name allowlist and the selected browser's existing aliases.
    const apps = raceApps(race);
    if (apps.some(app => !app.includes('.') && !raceNames.includes(app))) throw Error('BENCH_APPROVAL_RACE_APP');
    if (fixtureOnly) {
      if (!['firefox', 'safari'].includes(race)) throw Error('BENCH_APPROVAL_FIXTURE_BROWSER');
      return apps.filter(app => !['Preview', 'com.apple.Preview', 'TextEdit', 'com.apple.TextEdit'].includes(app));
    }
    // A plain Chrome or Helium round gets its browser alone, not the hand-off tasks' Preview and TextEdit.
    if (browserOnly) {
      if (!['chrome', 'helium'].includes(race)) throw Error('BENCH_APPROVAL_PLAIN_BROWSER');
      return apps.filter(app => plainChromiumApps(race).includes(app));
    }
    return apps;
  }
  if (!['world', 'default', 'real'].includes(suite) || !Array.isArray(taskIds) || taskIds.some(id => typeof id !== 'string'))
    throw Error('BENCH_APPROVAL_SUITE');
  return benchmarkApps({ BENCH_SUITE: suite, BENCH_WORLD_TASKS: JSON.stringify(taskIds), BENCH_OWNER_PRESENT: ownerPresent ? '1' : '0' });
}

export function benchmarkApprovalStorage(file, { home = userInfo().homedir, io = fs } = {}) {
  // Reject the real settings root before even statting a supplied path, including case aliases.
  const root = join(home, 'Library/Application Support/sleight').toLowerCase();
  const refused = path => path.toLowerCase() === root || path.toLowerCase().startsWith(root + '/');
  if (typeof file !== 'string' || !isAbsolute(file) || normalize(file) !== file || refused(file))
    throw Error('BENCH_APPROVAL_REAL_SETTINGS_REFUSED');
  const temporary = fs.realpathSync(tmpdir());
  if (!file.startsWith(temporary + '/')) throw Error('BENCH_APPROVAL_TEMP_REQUIRED');
  let fd;
  const validate = stat => {
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== userInfo().uid ||
        (stat.mode & 0o777) !== 0o600 || stat.size > 1024 * 1024) throw Error('BENCH_APPROVAL_UNSAFE_FILE');
  };
  let snapshot;
  try {
    const before = io.lstatSync(file); validate(before);
    if (io.realpathSync(file) !== file || refused(io.realpathSync(file))) throw Error('BENCH_APPROVAL_UNSAFE_PATH');
    fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = io.fstatSync(fd); validate(opened);
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw Error('BENCH_APPROVAL_FILE_CHANGED');
    snapshot = new PreapprovedApps(JSON.parse(io.readFileSync(fd, 'utf8')));
  } finally { if (fd !== undefined) io.closeSync(fd); }
  return Object.freeze({
    load: () => snapshot, live: initial => initial,
    // mac-safety has already admitted the target and applied app policy. No Always allow write or signer enrollment.
    approveSession: card => !card.warning && snapshot.allows(card.app, 'low'),
    add() { throw Error('BENCH_APPROVAL_PERSIST_REFUSED'); },
  });
}

export function prepareBenchmarkApprovals(selection, { home, io } = {}) {
  const apps = benchmarkApprovalApps(selection);
  const directory = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'sleight-arm-approvals-'));
  const file = join(directory, 'preapproved.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ version: 1, apps: apps.map(app => ({ app, riskLevel: 'low' })) }) + '\n', { mode: 0o600, flag: 'wx' });
    const storage = benchmarkApprovalStorage(file, { home, io });
    let closed = false;
    return { file, storage, close() { if (!closed) { closed = true; fs.rmSync(dirname(file), { recursive: true, force: true }); } } };
  } catch (error) { fs.rmSync(directory, { recursive: true, force: true }); throw error; }
}
