// node scripts/review-pins.mjs > pins.patch
// Review the annotated proposal before applying either pin.
// This command never writes files. CI keeps checking the pins independently.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { macTargetDiagnostics } from '../plugins/sleight/lib/repl/target-steps.mjs';

const gate = 'plugins/sleight/lib/mac-driver/native/DriverGate.swift';
const vocabulary = 'plugins/sleight/lib/repl/target-steps.mjs';
const build = 'plugins/sleight/lib/mac-driver/build.mjs';
const prompt = 'tests/fixtures/prompt-default.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = entries => hash(JSON.stringify(entries));

// Compare one captured input with the physical file. Keep Git's context and
// newline markers, replacing the stdin filename with the actual patch path.
function diff(root, path, input, before = false) {
  const sides = before ? ['-', path] : [path, '-'];
  const result = spawnSync('/usr/bin/git', ['diff', '--no-index', '--no-ext-diff', '--no-textconv',
    '--no-color', '--text', '--', ...sides], {
    cwd: root, input, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 16 << 20,
  });
  if (result.status === 0) return '';
  const start = result.stdout?.search(/^@@ /m);
  if (result.status !== 1 || !(start >= 0)) throw result.error ?? Error(result.stderr || 'missing diff for ' + path);
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n` + result.stdout.slice(start);
}

export function proposePins(root, previousGate, previousSteps, steps) {
  const bytes = readFileSync(join(root, gate));
  const gateDiff = diff(root, gate, previousGate, true);
  const review = ['Review both pins and these exact inputs together before applying the patch.',
    'HEAD gate ' + hash(previousGate) + ', ordered vocabulary ' + digest(previousSteps)];
  const patches = [];
  for (const [path, pattern, next] of [
    [build, /^const reviewedGateHash = '([a-f0-9]{64})';$/gm, hash(bytes)],
    [prompt, /^\s*"macTargetDiagnostics":\s*"([a-f0-9]{64})",?$/gm, digest(steps)],
  ]) {
    const source = readFileSync(join(root, path), 'utf8');
    const matches = [...source.matchAll(pattern)];
    if (matches.length !== 1) throw Error('Expected one pin in ' + path);
    const old = matches[0][1];
    review.push(`${path} ${old} -> ${next}`);
    if (old !== next) patches.push(diff(root, path, source.replace(pattern, line => line.replace(old, next))));
  }
  if (!bytes.equals(readFileSync(join(root, gate)))) throw Error('Gate changed during review');
  review.push(gateDiff || 'Gate unchanged from HEAD', 'Ordered vocabulary changes from HEAD (zero-based)');
  for (let i = 0; i < Math.max(previousSteps.length, steps.length); i++) {
    if (previousSteps[i] === steps[i]) continue;
    if (i < previousSteps.length) review.push(`- [${i}] ${JSON.stringify(previousSteps[i])}`);
    if (i < steps.length) review.push(`+ [${i}] ${JSON.stringify(steps[i])}`);
  }
  if (!patches.length) review.push('Both pins match.');
  // Keep the evidence with the proposal. Quote the source diff so git apply
  // can only update the pins, never the source under review.
  const evidence = review.join('\n');
  const patch = patches.length ? evidence.replace(/^/gm, '# ') + '\n\n' + patches.join('') : '';
  return { review: evidence, patch };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const head = path => execFileSync('/usr/bin/git', ['show', 'HEAD:' + path], {
    cwd: root, timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 16 << 20,
  });
  // The diagnostics module is self-contained. Use its actual ordered export
  // on both sides, including values spread from other sets.
  const previous = await import('data:text/javascript;base64,' + head(vocabulary).toString('base64'));
  const { review, patch } = proposePins(root, head(gate), previous.macTargetDiagnostics(), macTargetDiagnostics());
  if (patch) process.stdout.write(patch);
  else console.error(review);
}
