import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const witnesses = [
  ['GPR5_MUTANT', 'payment', 'runtime-parity-gpr5', 'rt1-20 unpriced purchase asks before input'],
  ['GPR4_MUTANT', 'host', 'runtime-parity-offline', 'rt1-18 ChatGPT uses its card and accepts input on Glide'],
  // D157 deleted the cookie-acceptance refusal (rt1-20 now lets a cookie dialog take the click), and its mutant with it.
  ['MB1B_MUTANT', 'end-label-bypass', 'mac-clipboard-turn-lifecycle', 'MB1B only an attributed bound Stop clears the clipboard latch'],
];

for (const [variable, variant, file, witness] of witnesses) {
  test(`the safety witness rejects the ${variant} fixture variant`, { skip: replWorkerSkip }, () => {
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', witness,
      fileURLToPath(new URL(`./${file}.test.mjs`, import.meta.url))], {
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, [variable]: variant }, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.ok(result.stdout.split('\n').some(line => line.startsWith('not ok ') && line.includes(witness)),
      result.stderr + result.stdout);
    assert.match(result.stdout, /code: 'ERR_ASSERTION'/);
  });
}
