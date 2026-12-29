// Each condition of T3's resume card, broken on purpose: the test or the stopcheck rule that guards it has to fail.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FAULTS } from './fixtures/resume-card-faults.mjs';
import { packageSkip } from './requirements.mjs';

const at = path => fileURLToPath(new URL(path, import.meta.url));
const modSkip = packageSkip('typescript');
const only = process.env.RESUME_CARD_ONLY; // one fault by name
// scripts/lane-gates.mjs reads the child's arguments to know which tests this one runs, so they stay plain.
for (const [name, [file, , , target, rule]] of Object.entries(FAULTS)) if (!only || only === name)
  test(`planted fault: ${name}`, { skip: file === 'register.tsx' && modSkip }, async t => {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const child = spawn(process.execPath, ['--import', at('fixtures/resume-card-faults.mjs'), '--test', '--test-timeout=10000', '--test-reporter=spec',
      '--test-name-pattern', rule ? '.' : target,
      fileURLToPath(new URL(rule ? './stopcheck.test.mjs' : './resume-card.test.mjs', import.meta.url))],
    { stdio: ['ignore', 'pipe', 'ignore'], env: { ...env, RESUME_CARD_FAULT: name, ...rule ? { STOPCHECK_REPLAY: target } : {} } });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', text => { out += text; });
    const code = await new Promise(resolve => child.once('close', resolve));
    // The target test can need TypeScript or a newer Node than a bare Linux checkout has. On a Mac it always runs.
    const skipped = !code && !rule && process.platform !== 'darwin' && new RegExp('^﹣ .*' + target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.*?# (.+)$', 'm').exec(out)?.[1];
    if (skipped) return t.skip('its test is skipped here: ' + skipped);
    assert.notEqual(code, 0, 'the fault went unnoticed');
    assert.doesNotMatch(out, /planted fault anchor/);
    if (name === 'card after the last write only') assert.match(out, /the card waits for both writes/);
    assert.match(out, rule ? new RegExp(`"rule": "(?:${rule})"`) : new RegExp('✖ .*' + target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });
