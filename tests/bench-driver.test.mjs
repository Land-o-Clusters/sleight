// Constructed macOS paths are synthetic validation and redaction data, never allocation roots.
const MAC_TMP = ['', 'private', 'tmp'].join('/');
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packageSkip } from './requirements.mjs';

test('the opt-in world drag audit uses matched tool results and stays absent from other runs', { skip: packageSkip('typescript') }, async () => {
  const { runDriver } = await import('../bench/driver.mjs');
  const events = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'drag', name: 'js', input: { code: 'let app = await cua.getApp("Fixture"); await app.drag({})' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'drag', is_error: false }] } },
    { type: 'result', result: 'done' },
  ];
  const args = ['-e', `for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event))`];
  const audited = await runDriver(process.execPath, args, { format: 'stream-json', auditDrag: true });
  assert.deepEqual(audited.methodAudit, { drag: true, replacement: false, complete: true });
  const ordinary = await runDriver(process.execPath, args, { format: 'stream-json' });
  assert.equal(ordinary.methodAudit, undefined);
  const privateRun = await runDriver(process.execPath, args, { format: 'stream-json', auditDrag: true, privateMail: true });
  assert.equal(privateRun.methodAudit, undefined);
});

test('private driver suppresses transcripts and inherited trace destinations', async t => {
  const { runDriver } = await import('../bench/driver.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'bench-private-driver-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const response = await runDriver(process.execPath, ['-e', `
    console.log(JSON.stringify({result:process.env.SLEIGHT_TRACE || 'no trace', hookLog:process.env.BENCH_HOOK_LOG || null}));
  `], { privateMail: true, evidenceDir: dir, env: { ...process.env, SLEIGHT_TRACE: dir, BENCH_HOOK_LOG: join(dir, 'hooks.jsonl') } });
  assert.equal(response.out.result, 'no trace');
  assert.equal(response.out.hookLog, null);
  assert.equal(existsSync(join(dir, 'transcript.jsonl')), false);
});

test('private driver closes inherited telemetry and diagnostic destinations while preserving required runtime keys', async () => {
  const { runDriver } = await import('../bench/driver.mjs');
  const response = await runDriver(process.execPath, ['-e', `
    console.log(JSON.stringify({result:'okay', env:Object.fromEntries([
      'OTEL_LOG_RAW_API_BODIES','OTEL_LOG_USER_PROMPTS','OTEL_LOG_ASSISTANT_RESPONSES',
      'OTEL_LOG_TOOL_CONTENT','OTEL_LOG_TOOL_DETAILS','OTEL_LOGS_EXPORTER','OTEL_METRICS_EXPORTER',
      'OTEL_TRACES_EXPORTER','ENABLE_BETA_TRACING_DETAILED','CLAUDE_CODE_ENABLE_TELEMETRY','DISABLE_TELEMETRY',
      'CLAUDE_DEBUG_PATH','BENCH_ROOT','BENCH_SUITE','SLEIGHT_SURFACES','ENABLE_CLAUDEAI_MCP_SERVERS','PATH','HOME'
    ].map(key=>[key,process.env[key] ?? null]))}));
  `], { privateMail: true, env: { ...process.env, OTEL_LOG_RAW_API_BODIES: `file:${MAC_TMP}/private-debug`,
    OTEL_LOGS_EXPORTER: 'otlp', CLAUDE_DEBUG_PATH: `${MAC_TMP}/private-debug`, BENCH_ROOT: '/fixture', BENCH_SUITE: 'real', SLEIGHT_SURFACES: 'computer', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } });
  for (const key of ['OTEL_LOG_RAW_API_BODIES','OTEL_LOG_USER_PROMPTS','OTEL_LOG_ASSISTANT_RESPONSES',
    'OTEL_LOG_TOOL_CONTENT','OTEL_LOG_TOOL_DETAILS','ENABLE_BETA_TRACING_DETAILED','CLAUDE_CODE_ENABLE_TELEMETRY']) assert.equal(response.out.env[key], '0', key);
  for (const key of ['OTEL_LOGS_EXPORTER','OTEL_METRICS_EXPORTER','OTEL_TRACES_EXPORTER']) assert.equal(response.out.env[key], 'none', key);
  assert.equal(response.out.env.DISABLE_TELEMETRY, '1');
  assert.equal(response.out.env.CLAUDE_DEBUG_PATH, null);
  assert.equal(response.out.env.BENCH_ROOT, '/fixture');
  assert.equal(response.out.env.BENCH_SUITE, 'real');
  assert.equal(response.out.env.SLEIGHT_SURFACES, 'computer');
  assert.equal(response.out.env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
  assert.equal(response.out.env.PATH, process.env.PATH);
  assert.equal(response.out.env.HOME, process.env.HOME);
});

test('default driver cancellation collects the driver while the pass lock remains held', async t => {
  const { runDriver } = await import('../bench/driver.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'bench-driver-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, 'lock'), receipt = join(dir, 'receipt');
  writeFileSync(lock, 'held');
  const controller = new AbortController();
  const response = await runDriver(process.execPath, ['-e', `
    const fs = require('node:fs');
    process.on('SIGTERM', () => setTimeout(() => {
      fs.writeFileSync(${JSON.stringify(receipt)}, String(fs.existsSync(${JSON.stringify(lock)})));
      process.exit(0);
    }, 150));
    setInterval(() => {}, 1000);
    console.log(JSON.stringify({result:'ready'}));
  `], { format: 'json', signal: controller.signal, graceMs: 2000,
    onStdout: () => controller.abort() });
  assert.equal(response.groupClean, true);
  assert.equal(response.cancelled, true);
  assert.equal(readFileSync(receipt, 'utf8'), 'true');
  assert.equal(existsSync(lock), true);
});

test('a streamed browser permission refusal stops before another driver action', async t => {
  const { runDriver } = await import('../bench/driver.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'bench-permission-stop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, 'another-action'), controller = new AbortController();
  let refusals = 0;
  const event = { type: 'user', message: { content: [{ type: 'tool_result', is_error: true,
    content: 'Browser Use could not complete this action because a browser security check was unavailable. Reason: The permission request was dismissed before a decision was made.' }] } };
  const response = await runDriver(process.execPath, ['-e', `
    console.log(JSON.stringify({message:{content:{unexpected:'frame'}}}));
    console.log(JSON.stringify({message:{content:[{type:'tool_result',content:'Browser Use could not complete this action: permission request dismissed',is_error:false}]}}));
    console.log(${JSON.stringify(JSON.stringify(event))});
    setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'wrong'), 200);
    setInterval(() => {}, 1000);
  `], { format: 'stream-json', signal: controller.signal, timeoutMs: 1500, graceMs: 500,
    onPermissionRefusal: () => { refusals++; controller.abort(); } });
  assert.equal(refusals, 1);
  assert.equal(response.cancelled, true);
  assert.equal(response.groupClean, true);
  assert.equal(existsSync(marker), false);
});

test('private driver rechecks policy at initialization and collects before any later action', async t => {
  const { runDriver } = await import('../bench/driver.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'bench-private-policy-stop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, 'another-action'), controller = new AbortController();
  let checks = 0;
  const response = await runDriver(process.execPath, ['-e', `
    console.log(JSON.stringify({type:'system',subtype:'init'}));
    setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(marker)},'wrong'),200);
    setInterval(()=>{},1000);
  `], { privateMail: true, format: 'stream-json', signal: controller.signal, timeoutMs: 1000,
    privatePolicyCheck: () => { checks++; throw new Error('private policy text'); }, onPermissionRefusal: () => controller.abort() });
  assert.equal(checks, 1);
  assert.equal(response.cancelled, true);
  assert.equal(response.groupClean, true);
  assert.equal(existsSync(marker), false);
});

test('explicit native and local approval refusals stop, while ordinary tool errors continue', async () => {
  const { runDriver } = await import('../bench/driver.mjs');
  const { declinedNotice } = await import('../plugins/sleight/lib/remote-approvals.mjs');
  for (const content of ["Computer Use is not allowed to use the app 'Terminal' for safety reasons.",
    'Computer Use was not approved to use Safari', declinedNotice('Safari'),
    "The user didn't allow dragging in Safari. Stop and tell them; don't work around it.",
    'The user did not approve this document', 'approval declined', 'permission denied',
    'AX fixture read failed: -25204']) {
    const controller = new AbortController();
    let refusals = 0;
    const frame = { message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: content }] }] } };
    const response = await runDriver(process.execPath, ['-e', `
      console.log(${JSON.stringify(JSON.stringify(frame))});
      setTimeout(() => console.log(JSON.stringify({type:'result', result:'continued'})), 150);
    `], { format: 'stream-json', signal: controller.signal, timeoutMs: 2000, graceMs: 500,
      onPermissionRefusal: () => { refusals++; controller.abort(); } });
    const ordinary = content.startsWith('AX fixture');
    assert.equal(refusals, ordinary ? 0 : 1, content);
    assert.equal(response.cancelled, !ordinary, content);
    assert.equal(response.groupClean, true);
    if (ordinary) assert.equal(response.out.result, 'continued');
  }
});

test('approval wording alone does not stop a tool error without a structured refusal', async () => {
  const { runDriver } = await import('../bench/driver.mjs');
  for (const content of ['Permission denied: enable Accessibility in System Settings',
    'Authorization required. Open the app to grant access.', 'Approval declined by user',
    "The user declined this. Stop and tell them. Don't work around it."]) { // a payment
    let refusals = 0;
    const event = { message: { content: [{ type: 'tool_result', is_error: true, content }] } };
    const response = await runDriver(process.execPath, ['-e', `
      console.log(${JSON.stringify(JSON.stringify(event))});
      console.log(JSON.stringify({type:'result',result:'check decides'}));
    `], { format: 'stream-json', timeoutMs: 2000,
      onPermissionRefusal: () => refusals++ });
    assert.equal(refusals, 0);
    assert.equal(response.code, 0, content);
    assert.equal(response.groupClean, true);
    assert.equal(response.out.result, 'check decides');
  }
});

test('successful tool content and final answers mentioning permission prompts do not stop generic runs', async () => {
  const { runDriver } = await import('../bench/driver.mjs');
  const event = { message: { content: [{ type: 'tool_result', is_error: false, content: 'Document says: permission required; enable Accessibility.' }] } };
  const response = await runDriver(process.execPath, ['-e', `
    console.log(${JSON.stringify(JSON.stringify(event))});
    console.log(JSON.stringify({type:'result',result:'No approval dialog was required. 391.'}));
  `], { format: 'stream-json', timeoutMs: 2000,
    onPermissionRefusal: () => assert.fail('successful content is not an approval refusal') });
  assert.equal(response.code, 0);
  assert.equal(response.groupClean, true);
  assert.match(response.out.result, /391/);
});
