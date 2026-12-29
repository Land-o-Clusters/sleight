// The launcher's commands run after launch.mjs finishes evaluating (GTLA1, 2026-11-22). With `await doctor()` at the
// top level, runtime-select.mjs (which imports launch.mjs through mac-driver/runtime-tools.mjs) could never load while
// launch.mjs was the main module, so the Glide doctor and setup stopped there and Node exited 13.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtimeBuildState } from '../plugins/sleight/lib/runtime-doctor.mjs';
import { readSetupRuntime } from '../plugins/sleight/lib/runtime-setup-state.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const launch = fileURLToPath(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url));
const probe = `import vm from 'node:vm'; import { readFileSync } from 'node:fs';
const m = new vm.SourceTextModule(readFileSync(process.argv[1], 'utf8'), { identifier: process.argv[1] });
process.stdout.write(typeof m.hasTopLevelAwait === 'function' ? String(m.hasTopLevelAwait()) : 'unsupported');`;

test('launch.mjs has no top-level await, so modules that import it can load while it runs as the main module', t => {
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', '--input-type=module', '-e', probe, launch],
    { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr);
  if (result.stdout === 'unsupported') return t.skip(`${process.version} has no SourceTextModule.hasTopLevelAwait`);
  assert.equal(result.stdout, 'false');
});

// The real doctor with Glide selected: it imports runtime-select.mjs for the grant preflight. It runs only where the
// helper is already compiled for this source, so the test never starts a Swift build.
const compiled = process.platform === 'darwin' && (() => { try { return runtimeBuildState().status.startsWith('compiled'); } catch { return false; } })();
// The spawned doctor reads this Mac's own setup record, which no environment variable redirects. A record of the ChatGPT
// engine (or an unreadable one) makes it stop before the Glide lines, so the test runs only with no record or an own one.
const record = (() => { try { return readSetupRuntime() ?? 'none'; } catch { return 'unreadable'; } })();
const skip = !compiled ? 'needs macOS and a helper compiled for this source'
  : !['none', 'own'].includes(record) && `this Mac's setup record says ${record}, and the spawned doctor would stop on it`;
test('the Glide doctor finishes when launch.mjs is the main module', { skip }, t => {
  const home = trackTemp(realpathSync(mkdtempSync(join(tmpdir(), 'sleight-gtla1-'))));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'codex'));
  const env = { ...process.env, SLEIGHT_RUNTIME: 'own', SLEIGHT_CHATGPT_APP: join(home, 'absent', 'ChatGPT.app'), CODEX_HOME: join(home, 'codex') };
  const result = spawnSync(process.execPath, [launch, '--doctor'], { encoding: 'utf8', env, timeout: 90000, killSignal: 'SIGKILL' });
  const output = result.stdout + result.stderr;
  assert.doesNotMatch(output, /unsettled top-level await/);
  assert.notEqual(result.status, 13, output);
  assert.ok([0, 1].includes(result.status), output);
  assert.match(output, /^selected {2}own/m);
  assert.match(output, /^grants {4}/m);
});
