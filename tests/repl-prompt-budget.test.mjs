import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { MAC_REPL_DOCS, replDocumentation } from '../plugins/sleight/lib/repl/docs.mjs';
import { MAC_SAFETY_UNAVAILABLE, REPL_NODE_UNSUPPORTED, MAC_CHANGED_LINES_NOTICE, MAC_FIRST_GUIDE, MAC_TIMEOUT_KEPT_NOTICE } from '../plugins/sleight/lib/repl/client.mjs';
import { OWN_CONFIRMATION_POLICY } from '../plugins/sleight/lib/runtime-select.mjs';
import { TRUNCATED_READ_NOTICE, MAC_HANDLE_LINE, MAC_WINDOW_CLOSED_NOTICE, MAC_APP_QUIT_NOTICE } from '../plugins/sleight/lib/repl/cua.mjs';
import { skillRules } from '../plugins/sleight/lib/skill-rules.mjs';

test('Glide keeps the full guide pin and includes the policy in the first-call budget', t => {
  const baseline = JSON.parse(readFileSync(new URL('./fixtures/prompt-default.json', import.meta.url), 'utf8'));
  const rules = skillRules(undefined, { SLEIGHT_RUNTIME: 'own' });
  assert.equal(createHash('sha256').update(rules).digest('hex'), baseline.glideSkill);
  assert.ok(Buffer.byteLength(rules) <= baseline.nativeRuleBudget.nativeBytes);
  const firstCall = [OWN_CONFIRMATION_POLICY, MAC_REPL_DOCS, MAC_FIRST_GUIDE].filter(Boolean).join('\n');
  assert.ok(Buffer.byteLength(firstCall) <= 1800);
  t.diagnostic(`Glide first-call guidance including policy ${Buffer.byteLength(firstCall)} bytes`);
});

test('Mac REPL notices have a separate budget and content pin', t => {
  const baseline = JSON.parse(readFileSync(new URL('./fixtures/prompt-default.json', import.meta.url), 'utf8'));
  const notices = [MAC_SAFETY_UNAVAILABLE, REPL_NODE_UNSUPPORTED, TRUNCATED_READ_NOTICE, 'Mac JavaScript session reset.', MAC_HANDLE_LINE];
  assert.equal(createHash('sha256').update(JSON.stringify(notices)).digest('hex'),
    baseline.macReplNotices);
  assert.equal(Buffer.byteLength(MAC_REPL_DOCS), 574);
  assert.ok(Buffer.byteLength(notices.join('\n')) <= 4500);
  assert.equal(replDocumentation('darwin'), MAC_REPL_DOCS);
  assert.throws(() => replDocumentation('linux'), /PLATFORM/);
  t.diagnostic(`Mac REPL notices ${Buffer.byteLength(notices.join('\n'))} bytes`);
});

test('Glide conditional close, timeout and changed-lines text have their own pin', t => {
  const baseline = JSON.parse(readFileSync(new URL('./fixtures/prompt-default.json', import.meta.url), 'utf8'));
  const notices = [MAC_WINDOW_CLOSED_NOTICE, MAC_APP_QUIT_NOTICE, MAC_TIMEOUT_KEPT_NOTICE, MAC_CHANGED_LINES_NOTICE];
  assert.equal(createHash('sha256').update(JSON.stringify(notices)).digest('hex'), baseline.glideConditionalNotices);
  assert.ok(Buffer.byteLength(notices.join('\n')) <= 300);
  t.diagnostic(`Glide conditional notices ${Buffer.byteLength(notices.join('\n'))} bytes`);
});
