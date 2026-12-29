import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../../../scripts/temp-leftovers.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const base = fileURLToPath(new URL('.', import.meta.url));
const workspace = t => registerTemp(t, mkdtempSync(join(tmpdir(), 'gvh1-tripwire-workspace-')));
const run = (args, root) => spawnSync('/bin/zsh', [base + 'queue.sh', ...args], {
  encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 4 << 20,
  env: { ...process.env, SLEIGHT_RELEASE_WORKTREE_ROOT: root },
});
test('1.6.0 tripwire plans the original 85 task slots three times per side without artifacts', t => {
  const root = workspace(t);
  const r = run(['--tripwire', '--bank', 'validation-160gvh1-offline', '--dry-run'], root);
  assert.equal(r.status, 0, r.stderr);
  const commands = r.stdout.split('\n').filter(line => line.startsWith('cfg='));
  const cells = new Map();
  for (const line of commands) {
    const tasks = /'(?:--only|--tasks)' '([^']+)'/.exec(line)?.[1];
    assert.ok(tasks, line);
    const side = /\/(a160h|b160)'/.exec(line)[1];
    const group = /--model' 'claude-opus/.test(line) ? 'opus' : /--real-browser' '([^']+)'/.exec(line)?.[1] ?? 'native';
    const as3 = line.includes('browser-open-heldout.json') ? 'as3' : '';
    for (const task of tasks.split(',')) {
      const key = [side, group, as3, task].join('/'); cells.set(key, (cells.get(key) ?? 0) + 1);
    }
    assert.match(line, /'--auth' 'login'/);
    assert.doesNotMatch(line, /ANTHROPIC_API_KEY=/);
  }
  assert.equal(cells.size, 170);
  assert.deepEqual([...new Set(cells.values())], [3]);
  assert.match(r.stdout, /510 trials/);
  assert.match(r.stdout, /356\.8 min/);
  assert.match(r.stdout, /validation-160gvh1-offline/);
  assert.equal(existsSync(join(root, 'race-1017/validation-160gvh1-offline')), false);
});
test('tripwire refuses the legacy bank and cannot change counts or policy', t => {
  const root = workspace(t);
  for (const args of [[], ['--bank','validation-150f-wrong'], ['--bank','validation-160a','--runs','1']]) {
    const r = run(['--tripwire', '--dry-run', ...args], root);
    assert.equal(r.status, 2);
  }
  const source = JSON.parse(readFileSync(new URL('../tripwire.json', import.meta.url)));
  assert.equal(source.runs, 3);
  const policy = JSON.parse(readFileSync(new URL('./scoring-policy.json', import.meta.url)));
  assert.equal(policy.passDrop, 2); assert.equal(policy.statistic, 'passing-median');
  assert.deepEqual(Object.values(policy.limits), [.08,.2,.2,.2,.08,.2,.08,.2]);
});
test('live admission stops before creating a bank for missing away proof or an engine mismatch', t => {
  const root = workspace(t);
  const missing = run(['--tripwire','--bank','validation-160a'], root);
  assert.equal(missing.status,2); assert.match(missing.stderr,/owner-away-file/);
  // Guarantee refusal independently of the installed app or any existing release worktrees.
  const temp = registerTemp(t, mkdtempSync(join(tmpdir(), 'gvh1-tripwire-'))), script = join(temp, 'queue.sh');
  const source = readFileSync(base + 'queue.sh', 'utf8')
    .replace('base = dirname(script);', 'base = ' + JSON.stringify(base) + ';')
    .replace(/function engineVersion\(\) \{[\s\S]*?\n\}\n/, "function engineVersion() { return {version:'fixture-mismatch',build:'0'}; }\n");
  writeFileSync(script, source);
  const mismatch = spawnSync('/bin/sh', [script, '--tripwire', '--bank', 'validation-160gvh1-offline', '--owner-away-file', fileURLToPath(import.meta.url)], {
    encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
    env: { ...process.env, SLEIGHT_RELEASE_WORKTREE_ROOT: root },
  });
  assert.equal(mismatch.status, 2); assert.match(mismatch.stderr, /engine version and build/);
});
