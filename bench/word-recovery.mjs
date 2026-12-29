import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const autoRecovery = join(homedir(), 'Library/Containers/com.microsoft.Word/Data/Library/Preferences/AutoRecovery');
const fixture = /^(Memo|Brief|Report)-([0-9a-f]{8})\.docx$/;
const stat = path => lstatSync(path, { throwIfNoEntry: false });

function requireProof(ok) {
  if (!ok) throw Error('Word recovery ownership unconfirmed');
}

function ownedFile(path) {
  const info = stat(path);
  if (!info) return;
  requireProof(info.isFile() && info.nlink === 1 && info.uid === process.getuid() && realpathSync(path) === path);
  return info;
}

// Word 16 writes "AutoRecovery save of <name>" here. Never enumerate or
// sweep the folder. Only the last cold launch can leave a claim, and only
// for names which did not exist immediately before opening that fixture.
export function prepareWordRecovery(ctx, folder = autoRecovery) {
  const root = realpathSync(ctx.fixtureRoot), dir = realpathSync(ctx.dir), name = basename(ctx.officePath);
  const marker = join(root, '.word-recovery.json');
  // The runner's temp folder is /var/..., a link to /private/var/... . Prove and record the resolved path.
  const target = join(dir, name);
  requireProof(ctx.nonce && dir.startsWith(root + '/') && realpathSync(ctx.officePath) === target &&
    fixture.exec(name)?.[2] === ctx.nonce && ownedFile(target));
  const parent = stat(root);
  requireProof(parent.uid === process.getuid() && !(parent.mode & 0o022));
  const recovery = stat(folder);
  if (recovery) requireProof(recovery.isDirectory() && realpathSync(folder) === folder && recovery.uid === process.getuid());
  const candidates = file => [file, file.slice(0, -5)].map(part => join(folder, 'AutoRecovery save of ' + part));
  const prior = ownedFile(marker);
  if (prior) {
    requireProof(!(prior.mode & 0o077) && prior.size < 4096);
    const { target } = JSON.parse(readFileSync(marker, 'utf8'));
    requireProof(typeof target === 'string' && target.startsWith(root + '/') && target === join(target) &&
      dirname(target) !== root && fixture.test(basename(target)));
    const files = candidates(basename(target)).flatMap(path => {
      const info = ownedFile(path);
      if (!info) return [];
      requireProof(info.birthtimeMs >= prior.mtimeMs && info.mtimeMs >= prior.mtimeMs);
      return [{ path, info }];
    });
    for (const { path, info } of files) {
      requireProof(ownedFile(path)?.ino === info.ino);
      unlinkSync(path);
    }
    requireProof(ownedFile(marker)?.ino === prior.ino);
    unlinkSync(marker);
  }
  requireProof(candidates(name).every(path => !stat(path)));
  const claim = JSON.stringify({ target });
  writeFileSync(marker, claim, { flag: 'wx', mode: 0o600 });
  const registered = ownedFile(marker);
  return function retireAfterExit() {
    // Once the process is gone and there is no leftover, no future file
    // of the same name can belong to this launch.
    if (candidates(name).some(path => stat(path))) return;
    requireProof(ownedFile(marker)?.ino === registered.ino && readFileSync(marker, 'utf8') === claim);
    unlinkSync(marker);
  };
}
