import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRelease } from './preflight.mjs';
const native = 'mkdirSync(dir, { recursive: true, mode: 0o700 });\n        chmodSync(dir, 0o700);\n        const ctx = {};' +
  'finishRun(results.at(-1));'.repeat(3) + '{ SLEIGHT_TRACE: evidenceDir }; traceTiming(evidenceDir); { SLEIGHT_TRACE: dir }; traceTiming(dir);';
const sources = {
  'bench/run.mjs':native,
  'bench/fowl/real-gate.mjs':'export async function runGateAgent(plan, options) {}',
  'bench/fowl/real-gate-setup.mjs':'export function realAgentSetup({task}) {}',
  'bench/fowl/rounds.sh':'REPO=$(cd "$(dirname "$0")/../.." && pwd)\nnode tools/rounds.mjs "$@" --model "$MODEL" &',
};
function fixture() {
  const release = {B:'b'.repeat(40),baseline:'v1.5.1',baselineCommit:'a'.repeat(40),engine:{version:'fixture',build:'42'}};
  const git = (_root,...args) => args.join(' ') === 'rev-parse HEAD' ? release.B : args[1]?.endsWith(':plugins') ? 'baseline-tree' : '';
  return {A:'/A',B:'/B',release,git,engine:release.engine,read:file=>sources[file.slice(3)]};
}
test('offline admission verifies source, engine and all eight instrumentation boundaries', () => {
  const result = checkRelease(fixture());
  assert.equal(result.ok,true,JSON.stringify(result.problems)); assert.equal(result.checks.length,14);
});
test('a source boundary change or engine update refuses admission', () => {
  const drift = fixture(), read = drift.read;
  drift.read = file=>file === '/B/bench/run.mjs' ? 'changed' : read(file);
  assert.match(checkRelease(drift).problems.join(';'),/B observation bench\/run.mjs/);
  const engine = fixture(); engine.engine = {version:'updated',build:'42'};
  assert.match(checkRelease(engine).problems.join(';'),/expected fixture\/42/);
});
test('dirty sources and a changed baseline refuse before any runner', () => {
  const dirty = fixture(), git = dirty.git;
  dirty.git = (root,...args)=>args[0] === 'status' ? ' M changed' : git(root,...args);
  assert.equal(checkRelease(dirty).checks.filter(row=>!row.ok).length,2);
  const baseline = fixture(), original = baseline.git;
  baseline.git = (root,...args)=>args[1] === 'HEAD:plugins' ? 'wrong-tree' : original(root,...args);
  assert.match(checkRelease(baseline).problems.join(';'),/baseline plugin tree differs/);
});
