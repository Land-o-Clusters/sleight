import { execFileSync } from 'node:child_process';
import { realpathSync, statSync, lstatSync, openSync, readSync, closeSync, readdirSync } from 'node:fs';
import { isAbsolute, join, dirname, relative } from 'node:path';
import { userInfo } from 'node:os';

export const supportsReplNode = flags => flags.has('--permission') && flags.has('--allow-net');
const probe = "JSON.stringify({version:process.version,permission:process.allowedNodeEnvironmentFlags.has('--permission'),net:process.allowedNodeEnvironmentFlags.has('--allow-net')})";
const machOMagic = new Set(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']);
const identity = file => ({ dev: file.dev, ino: file.ino, mtimeMs: file.mtimeMs, size: file.size });
const sameFile = (before, after) => Object.keys(before).every(key => before[key] === after[key]);
function readMagic(path) {
  const fd = openSync(path, 'r'), bytes = Buffer.alloc(4);
  try { return bytes.subarray(0, readSync(fd, bytes, 0, 4, 0)); }
  finally { closeSync(fd); }
}

// macOS admin group. Its members can already become root through sudo, so its write bit adds no
// trust boundary (Homebrew's Cellar and /usr/local/bin are drwxrwxr-x with group admin).
export const MAC_ADMIN_GID = 80;

// The one owner of the Node file rules. bin/sleight-mcp applies the file, owner, mode and ancestor
// part in sh to its fallback candidates. The worker applies all of them before it forks.
export function checkNodeFile(executable, { uid = process.getuid?.(), stat = statSync, lstat = lstatSync,
  platform = process.platform } = {}) {
  // Write bits another account could use: other always, group unless it is macOS admin.
  const unsafeWrite = entry => entry.mode & (platform === 'darwin' && entry.gid === MAC_ADMIN_GID ? 0o002 : 0o022);
  const file = stat(executable);
  if (!file.isFile()) throw Error('not regular');
  if (file.uid !== 0 && file.uid !== uid) throw Error('owner');
  if ((file.mode & 0o6000) || unsafeWrite(file) || !(file.mode & 0o111)) throw Error('mode');
  for (let parent = dirname(executable);;) {
    const directory = lstat(parent);
    if (!directory.isDirectory()) throw Error('ancestor not directory');
    if (directory.uid !== 0 && directory.uid !== uid) throw Error('ancestor owner');
    // A folder another group or account can write lets it swap the file, unless sticky protects the entries.
    if (unsafeWrite(directory) && !(directory.mode & 0o1000)) throw Error('ancestor mode');
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  return identity(file);
}

// Keep diagnostics bounded and never include exception text or ancestor paths.
export function nodeSelectionRefusals(selector) {
  const refusals = selector.refusals ?? (selector.lastRefusal ? [selector.lastRefusal] : []);
  const ordered = [...refusals.filter(row => row.reason !== 'missing'), ...refusals.filter(row => row.reason === 'missing')];
  return ordered.slice(0, 2).map(({ path, reason }) => `${path.replace(/[\x00-\x1f\x7f]/g, '?').slice(0, 128)}: ${reason}`).join('; ') +
    (refusals.length > 2 ? `; ${refusals.length - 2} more` : '');
}

// A bundled or PATH relay can be too old even when a version manager installed a suitable worker.
// Match the launcher's OS-home locations. All candidates still pass the file checks and bounded probe.
function* managedNodes(home) {
  for (const folder of ['.nvm/versions/node', '.local/share/mise/installs/node', '.volta/tools/image/node',
    'Library/Application Support/fnm/node-versions', '.local/share/fnm/node-versions', '.fnm/node-versions']) {
    const root = join(home, folder);
    let versions;
    try { versions = readdirSync(root); } catch { continue; }
    for (const version of versions) {
      const major = /^v?(\d+)(?:\.|$)/.exec(version)?.[1];
      if (Number(major) >= 25) yield join(root, version, folder.endsWith('node-versions') ? 'installation/bin/node' : 'bin/node');
    }
  }
}

// Negative results stay cached. Positive fallback results are checked on each
// selection (including every fork), with one new scan if the pinned file changes.
export function createReplNodeSelector({ node = process, platform = process.platform, env = process.env,
  home = () => userInfo().homedir, uid = process.getuid?.(), realpath = realpathSync, stat = statSync,
  lstat = lstatSync, magic = readMagic, cwd = () => process.cwd(), now = () => performance.now(), exec = execFileSync } = {}) {
  let checked = false, selected;
  const refusals = [];
  const refuse = (path, reason) => { refusals.push({ path, reason }); };
  const checkFile = executable => checkNodeFile(executable, { uid, stat, lstat, platform });
  const reasons = new Set(['not regular', 'owner', 'mode', 'ancestor not directory', 'ancestor owner', 'ancestor mode']);
  const reasonFor = error => error?.code === 'ENOENT' ? 'missing' : reasons.has(error?.message) ? error.message : 'unreadable';
  const valid = () => {
    try { return sameFile(selected.identity, checkFile(selected.checkedPath ?? selected.execPath)); }
    catch { return false; }
  };
  const select = () => {
    if (checked) {
      if (!selected?.identity || valid()) return selected;
      refuse(selected.execPath, 'changed');
      selected = undefined;
    }
    checked = true;
    const flags = node.allowedNodeEnvironmentFlags;
    if (supportsReplNode(flags)) {
      if (platform !== 'darwin') return selected = { execPath: node.execPath, version: node.version, flags, fallback: false };
      // The launcher's pick becomes the worker's Node, so it passes the same file rules first.
      try {
        const checkedPath = realpath(node.execPath);
        if (!isAbsolute(checkedPath)) throw Error('relative target');
        const pinned = checkFile(checkedPath);
        if (!machOMagic.has(magic(checkedPath).toString('hex'))) throw Error('not Mach-O');
        return selected = { execPath: node.execPath, version: node.version, flags, fallback: false, identity: pinned, checkedPath };
      } catch (error) {
        refuse(node.execPath, ['relative target', 'not Mach-O'].includes(error?.message) ? error.message : reasonFor(error));
      }
    }
    if (platform !== 'darwin') return undefined;
    try {
      const deadline = now() + 6000, current = cwd();
      const inCwd = path => { const child = relative(current, path); return child === '' || child !== '..' && !child.startsWith('../') && !isAbsolute(child); };
      const paths = (env.PATH ?? '').split(':').filter(path => isAbsolute(path) && !inCwd(path)).map(directory => join(directory, 'node'));
      const account = home();
      paths.push('/opt/homebrew/bin/node', '/usr/local/bin/node', join(account, '.local/bin/node'));
      function* candidates() { yield* paths; yield* managedNodes(account); }
      const seen = new Set();
      for (const path of candidates()) {
        if (now() >= deadline) { refuse(path, 'selection timeout'); break; }
        let stage = 'file';
        try {
          const executable = realpath(path);
          if (!isAbsolute(executable)) { refuse(path, 'relative target'); continue; }
          if (seen.has(executable)) continue;
          seen.add(executable);
          if (inCwd(executable)) { refuse(path, 'inside cwd'); continue; }
          const pinned = checkFile(executable);
          if (!machOMagic.has(magic(executable).toString('hex'))) { refuse(path, 'not Mach-O'); continue; }
          const remaining = Math.floor(deadline - now());
          if (remaining < 1) { refuse(path, 'selection timeout'); break; }
          stage = 'probe';
          const result = JSON.parse(exec(executable, ['-p', probe], {
            timeout: Math.max(1, Math.min(2000, remaining)), killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 4096, env: {}, shell: false,
            stdio: ['ignore', 'pipe', 'ignore'],
          }));
          if (now() >= deadline) { refuse(path, 'probe timeout'); break; }
          const major = /^v(\d+)\./.exec(result?.version)?.[1];
          if (!major || Number(major) < 25) { refuse(path, 'version'); continue; }
          if (result.permission !== true || result.net !== true) { refuse(path, 'flags'); continue; }
          stage = 'file';
          if (!sameFile(pinned, checkFile(executable))) { refuse(path, 'changed'); continue; }
          return selected = { execPath: executable, version: result.version, identity: pinned,
            flags: new Set(['--permission', '--allow-net']), fallback: true };
        } catch (error) {
          refuse(path, stage === 'probe' ? error?.code === 'ETIMEDOUT' ? 'probe timeout' : 'probe failed' : reasonFor(error));
        }
      }
    } catch { refuse('~/.local/bin/node', 'discovery failed'); }
    return undefined;
  };
  Object.defineProperties(select, {
    lastRefusal: { get: () => refusals[0] },
    refusals: { get: () => refusals.map(refusal => ({ ...refusal })) },
  });
  return select;
}

export const selectReplNode = createReplNodeSelector();
