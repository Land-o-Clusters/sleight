import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Run: GPM2_MUTANT=recovery node --test tests/fixtures/gpm2-controls.mjs
// Other controls: permanent (read-again regression), acquisition (no-window
// inventory guidance), parent (the engine's bare-parent rule) and brace (parser diagnostic).
// Disposable loader variants only. Production has no test switches.
const variants = {
  recovery: ['mac-driver/errors.mjs', "if (readRequest && next === 'none')", 'if (false)', 'gpm2-refusals'],
  permanent: ['mac-driver/errors.mjs', "next = permanent ? 'stop-tell-user'", "next = permanent ? 'read-again'", 'gpm2-refusals'],
  acquisition: ['mac-driver/errors.mjs', 'directive: acquisition ?', "directive: acquisition && code !== 'NO_WINDOWS_AVAILABLE' ?", 'gpm2-refusals'],
  parent: ['mac-driver/diff.mjs', 'if (!parentKnown)', 'if (false)', 'batch-stale'],
  brace: ['code-ast.mjs', 'if (beyondCell) {', 'if (false) {', 'code-ast'],
};
const variant = variants[process.env.GPM2_MUTANT];
assert.ok(variant, 'select a named GPM2_MUTANT');
const [file, before, after, suite] = variant;
const target = new URL('../../plugins/sleight/lib/' + file, import.meta.url).href;
let applied = false;
const hook = registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (url !== target) return loaded;
  assert.ok(String(loaded.source).includes(before), 'GPM2 variant anchor');
  applied = true;
  return { ...loaded, source: String(loaded.source).replace(before, after) };
} });
process.on('exit', () => { hook.deregister(); assert.ok(applied, 'GPM2 variant applied'); });
await import('../' + suite + '.test.mjs');
