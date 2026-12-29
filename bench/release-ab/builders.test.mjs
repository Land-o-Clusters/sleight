import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { registerTemp } from '../../scripts/temp-leftovers.mjs';
const options = {encoding:'utf8',timeout:30000,killSignal:'SIGKILL',stdio:['ignore','pipe','pipe']};
const git = (root,...args)=>execFileSync('/usr/bin/git',['-C',root,...args],options).trim();
function fixture(t) {
  const bank = registerTemp(t,mkdtempSync(join(realpathSync(tmpdir()),'ab160-builders-'))), root = join(bank,'source'), W = join(bank,'worktrees');
  mkdirSync(join(root,'plugins'),{recursive:true}); mkdirSync(join(root,'node_modules')); mkdirSync(W);
  git(root,'init','-q'); git(root,'config','user.name','Offline Fixture'); git(root,'config','user.email','fixture@example.invalid');
  writeFileSync(join(root,'.gitignore'),'node_modules\n'); writeFileSync(join(root,'plugins/version'),'1.5.1'); writeFileSync(join(root,'harness'),'same');
  git(root,'add','--','.gitignore','plugins/version','harness'); git(root,'commit','-qm','baseline','--','.gitignore','plugins/version','harness');
  const baseline = git(root,'rev-parse','HEAD'); git(root,'tag','v1.5.1');
  writeFileSync(join(root,'plugins/version'),'1.6.0'); git(root,'commit','-qm','candidate','--','plugins/version');
  const B = git(root,'rev-parse','HEAD');
  const run = (name,args) => {
    const file = join(bank,name), source = readFileSync(new URL(name,import.meta.url),'utf8')
      .replace('baseline=d51f2a52', 'baseline='+baseline)
      .replace('baseline=538dce74183107ab718a9f17bf3895a4b0785485', 'baseline='+baseline);
    writeFileSync(file,source);
    return spawnSync('/bin/zsh',[file,...args],{...options, env: { ...process.env,
      SLEIGHT_RELEASE_REPO_ROOT: root, SLEIGHT_RELEASE_WORKTREE_ROOT: W }});
  };
  return {root,W,baseline,B,run};
}
test('named builders pin detached B and graft the exact 1.5.1 plugins onto its harness', t=>{
  const f = fixture(t);
  const B = f.run('mk-b160.sh',[f.B]); assert.equal(B.status,0,B.stdout+B.stderr);
  const A = f.run('mk-a160h.sh',['--commit',f.B,'--baseline','v1.5.1']); assert.equal(A.status,0,A.stdout+A.stderr);
  assert.equal(git(join(f.W,'b160'),'branch','--show-current'),'');
  assert.equal(git(join(f.W,'a160h'),'rev-parse','HEAD~1'),f.B);
  assert.equal(git(join(f.W,'a160h'),'rev-parse','HEAD:plugins'),git(f.root,'rev-parse',`${f.baseline}:plugins`));
  assert.equal(git(join(f.W,'a160h'),'diff','--name-only',f.B,'HEAD','--','.',':!plugins'),'');
});
test('both builders refuse outstanding queue ownership without replacing builds', t=>{
  const f = fixture(t); mkdirSync(join(f.W,'race-1017/validation-160a/.queue-owner'),{recursive:true});
  for (const [file,args] of [['mk-b160.sh',[f.B]],['mk-a160h.sh',['--commit',f.B,'--baseline','v1.5.1']]]) {
    const r = f.run(file,args); assert.equal(r.status,2); assert.match(r.stderr,/queue ownership remains/);
  }
  assert.equal(existsSync(join(f.W,'b160')),false); assert.equal(existsSync(join(f.W,'a160h')),false);
});
test('v1.6.8 selects the fixed release commit rather than a movable tag, and the script pins that commit', t => {
  const source = readFileSync(new URL('mk-a160h.sh', import.meta.url), 'utf8');
  assert.match(source, /\$4 = v1\.6\.8 \]\]; then baseline=538dce74183107ab718a9f17bf3895a4b0785485;/);
  const f = fixture(t); git(f.root, 'tag', 'v1.6.8');
  const result = f.run('mk-a160h.sh', ['--commit', f.B, '--baseline', 'v1.6.8']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git(join(f.W, 'a160h'), 'rev-parse', 'HEAD~1'), f.B);
  assert.equal(git(join(f.W, 'a160h'), 'rev-parse', 'HEAD:plugins'), git(f.root, 'rev-parse', `${f.baseline}:plugins`));
  assert.notEqual(git(join(f.W, 'a160h'), 'rev-parse', 'HEAD:plugins'), git(f.root, 'rev-parse', 'v1.6.8:plugins'));
  assert.equal(git(join(f.W, 'a160h'), 'diff', '--name-only', f.B, 'HEAD', '--', '.', ':!plugins'), '');
});
test('v1.6.0 selects the fixed FINAL plugin tree rather than a moving version tag', t => {
  const f = fixture(t); git(f.root, 'tag', 'v1.6.0');
  const result = f.run('mk-a160h.sh', ['--commit', f.B, '--baseline', 'v1.6.0']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // fixture() substitutes its baseline SHA for FINAL's SHA in the script, leaving the tag on another tree.
  assert.equal(git(join(f.W, 'a160h'), 'rev-parse', 'HEAD:plugins'), git(f.root, 'rev-parse', `${f.baseline}:plugins`));
  assert.notEqual(git(join(f.W, 'a160h'), 'rev-parse', 'HEAD:plugins'), git(f.root, 'rev-parse', 'v1.6.0:plugins'));
});
