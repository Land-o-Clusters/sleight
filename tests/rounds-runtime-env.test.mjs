import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// rounds.sh starts its runner under `env -i` with an allowlist. The 2.0 bank's G side sets SLEIGHT_RUNTIME=own, and a
// browser slot that drops it runs on the ChatGPT engine instead of Glide (sleight-arch, 2026-11-12: a Glide Safari and
// Firefox form-checkout capture through rounds.sh served the ChatGPT engine). Each env -i command (clean_run since gfw1,
// which adds the switches in bench/fowl/forwarded-flags.txt) is run from the real script text with the runner replaced
// by printenv.
const repo = fileURLToPath(new URL('..', import.meta.url));
const script = readFileSync(new URL('../bench/fowl/rounds.sh', import.meta.url), 'utf8');
const helper = /^clean_run\(\) \{\n[\s\S]*?\n\}\n/m.exec(script)?.[0] ?? '';
const commands = [...script.matchAll(/^\s*\(?((?:env -i|clean_run) [\s\S]*?node tools\/rounds\.mjs)/gm)].map(m => m[1]);

test('rounds.sh has two env -i runner commands (real browser and FowlBrowser)', () => {
  assert.equal(commands.length, 2);
});

for (const [index, command] of commands.entries()) {
  test(`env -i runner command ${index + 1} passes SLEIGHT_RUNTIME through, and omits it when unset`, () => {
    const body = command.replace(/node tools\/rounds\.mjs$/, '/usr/bin/printenv SLEIGHT_RUNTIME');
    const run = env => spawnSync('/bin/sh', ['-c', `REPO=${JSON.stringify(repo)}; MODEL=m; KEY=\n${helper}\n${body}`], {
      encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/tmp', ...env }, timeout: 8000, killSignal: 'SIGKILL' });
    const set = run({ SLEIGHT_RUNTIME: 'own' });
    assert.equal(set.stdout.trim(), 'own');
    const unset = run({});
    assert.equal(unset.stdout.trim(), '');
    assert.notEqual(unset.status, 0, 'printenv exits nonzero when the variable is absent');
  });
}

test('the real-browser arm passes SLEIGHT_RUNTIME own or engine to the sleight MCP server, nothing else', async () => {
  const { traceEnv } = await import('../bench/fowl/real-gate-setup.mjs');
  assert.equal(traceEnv({ SLEIGHT_RUNTIME: 'own' }).SLEIGHT_RUNTIME, 'own');
  assert.equal(traceEnv({ SLEIGHT_RUNTIME: 'engine' }).SLEIGHT_RUNTIME, 'engine');
  assert.equal('SLEIGHT_RUNTIME' in traceEnv({ SLEIGHT_RUNTIME: 'other' }), false);
  assert.equal('SLEIGHT_RUNTIME' in traceEnv({}), false);
});
