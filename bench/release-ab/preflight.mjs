// Read-only release admission. Never imports a runner or starts a model or app.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { worktreePath } from './paths.mjs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { transform, browserWrapper } from './v150/instrument.mjs';

export function checkRelease({ A, B, release, git, engine, read = readFileSync }) {
  const checks = [], problems = [];
  const check = (name, fn) => {
    try { fn(); checks.push({ name, ok: true }); }
    catch (error) { checks.push({ name, ok: false, reason: error.message }); problems.push(`${name}: ${error.message}`); }
  };
  const require = (condition, reason) => { if (!condition) throw Error(reason); };
  check('B commit and detached worktree', () => require(git(B,'rev-parse','HEAD') === release.B && !git(B,'branch','--show-current'), 'B differs from detached release pin'));
  for (const [side, root] of Object.entries({A,B})) check(`${side} clean`, () => require(!git(root,'status','--porcelain','--untracked-files=normal'), 'worktree changed'));
  check('A plugins are exact v1.5.1', () => require(git(A,'rev-parse','HEAD:plugins') === git(A,'rev-parse',`${release.baselineCommit}:plugins`), 'baseline plugin tree differs'));
  check('A and B share the harness', () => require(!git(A,'diff','--name-only','HEAD',release.B,'--','.',':!plugins'), 'A/B differ outside plugins'));
  check('engine version and build', () => require(engine.version === release.engine.version && engine.build === release.engine.build, `expected ${release.engine.version}/${release.engine.build}, found ${engine.version}/${engine.build}`));
  for (const [side, root] of Object.entries({A,B})) {
    for (const file of ['bench/run.mjs','bench/fowl/real-gate.mjs','bench/fowl/real-gate-setup.mjs']) check(`${side} observation ${file}`, () => transform(file, read(join(root,file),'utf8'), '/private/tmp/ab160-observation-config.json'));
    check(`${side} browser wrapper`, () => browserWrapper(read(join(root,'bench/fowl/rounds.sh'),'utf8'),root,'/private/tmp/ab160-observation-config.json'));
  }
  return { checks, problems, ok: !problems.length };
}

export const gitRead = (root,...args) => execFileSync('/usr/bin/git',['-C',root,...args], {
  encoding:'utf8',timeout:30000,killSignal:'SIGKILL',stdio:['ignore','pipe','pipe'],
}).trim();
export function readEngine() {
  const value = key => execFileSync('/usr/bin/plutil',['-extract',key,'raw','-o','-','/Applications/ChatGPT.app/Contents/Info.plist'], {
    encoding:'utf8',timeout:10000,killSignal:'SIGKILL',stdio:['ignore','pipe','pipe'],
  }).trim();
  return {version:value('CFBundleShortVersionString'),build:value('CFBundleVersion')};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const release = JSON.parse(readFileSync(new URL('./tripwire.json',import.meta.url)));
  const result = checkRelease({ A:worktreePath('a160h'),B:worktreePath('b160'),release,git:gitRead,engine:readEngine() });
  console.log(JSON.stringify(result,null,2)); process.exitCode = result.ok ? 0 : 2;
}
