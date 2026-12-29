import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import sites from '../plugins/sleight/lib/mac-driver/refusal-sites.json' with { type: 'json' };
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { approvalLogging } from '../plugins/sleight/lib/launch.mjs';
import { DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// Timings and PIDs are inert controls for the recorded GAI2KW failure shape,
// not measured AX samples. Role 1 is AXWindow, subrole 1 is AXStandardWindow.
const belief = { event: 'click-belief', phase: 'complete', elapsedMs: 1050, budgetLeftMs: 750, bodyBudgetLeftMs: 150, budgetCause: 0,
  frontmostBeforePID: 90, frontmostAfterPID: 90, targetPID: 42, belief: 0, timeToTrueMs: 12, timeToClearMs: 9, call: 21, failureSite: 120355, cleanupSite: 120575 };
const coordinate = { event: 'coordinate-object', equal: 0, expectedRole: 1, expectedSubrole: 1,
  expectedFrame: [188, 192, 1120, 720], hitRole: 1, hitSubrole: 1, hitFrame: [188, 192, 1120, 720] };

async function observe(root, clientFactory = createMacDriverClient, runtimeFactory = createOwnRuntime) {
  const directory = join(root, 'observations', 'tasks', 'word-memo');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const { trace } = approvalLogging(new Map(), { SLEIGHT_TRACE: directory, SLEIGHT_TRACE_CUT: '10000' }), logs = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
  child.stdin = new Writable({ write(bytes, _, done) {
    const request = JSON.parse(bytes); done();
    queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin',
      nonce: request.nonce, id: request.id, ok: true, result: { protocol: 'sleight.driver/1', apiVersion: 2,
        build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS] } }) + '\n'));
  } });
  const driver = clientFactory({ platform: 'darwin', diagnostics: line => logs.push(line),
    prepare: async () => ({ status: 'ready', build: 'b'.repeat(64), spawn: () => child }) });
  const runtime = runtimeFactory({ driver, inputTrace: trace,
    lease: { close() {}, release() {}, renew() {} },
    policy: () => ({ allow: true }), permissions: { app() {}, page() {}, sitesLimited: () => false } });
  let result;
  try {
    result = await driver.request('health');
    const emit = row => {
      const line = JSON.stringify({ ...row, title: 'PRIVATE TITLE', value: 'PRIVATE DOCUMENT', label: 'PRIVATE LABEL' }) + '\n';
      child.stderr.write(line.slice(0, 17)); child.stderr.write(line.slice(17));
    };
    emit(belief); emit(coordinate);
    for (const bad of [ { ...belief, phase: 'PRIVATE' }, { ...belief, targetPID: 'PRIVATE' },
      { ...belief, call: -1 }, { ...belief, failureSite: "PRIVATE" }, { ...belief, cleanupSite: 1000000 },
      { ...belief, elapsedMs: -2 }, { ...belief, timeToTrueMs: Infinity }, { ...coordinate, hitRole: 'PRIVATE' },
      { ...coordinate, hitFrame: [0, 0, -1, 2] }, { ...coordinate, equal: 7 } ]) emit(bad);
    for (let i = 0; i < 70; i++) emit(belief);
    // Exhaust both independent legacy diagnostic allowances before click samples.
    for (let i = 0; i < 64; i++) child.stderr.write(JSON.stringify({ event: 'menu-path', phase: 'cleanup', state: 'end', elapsedMs: i }) + '\n');
    for (let i = 0; i < 64; i++) child.stderr.write(JSON.stringify({ event: 'keyboard-belief', beliefCleared: true,
      fakeActiveMs: i, elapsedMs: i, guardMs: 0, snapshotMs: 0, beliefMs: 0, restoreMs: 0 }) + '\n');

    child.stderr.write('PRIVATE RAW STDERR\n');
  } finally { await runtime.close(); }
  const rows = (await readFile(join(directory, `trace-${process.pid}.jsonl`), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  const clicks = rows.filter(row => row.msg.event === 'click-belief');
  assert.equal(clicks.length, 63, 'click records share the session cap with coordinate and legacy records');
  assert.equal(rows.length, 64, 'one 64-record cap for all diagnostics');
  assert.equal(logs.length, 64);
  assert.deepEqual(clicks[0].msg, belief);
  assert.deepEqual(rows.filter(row => row.msg.event === 'coordinate-object').map(row => row.msg), [coordinate]);
  assert.ok(rows.every(row => row.direction === 'native-input'));
  assert.doesNotMatch(JSON.stringify({ rows, logs, result }), /PRIVATE/);
  assert.equal(result.event, undefined, 'model response excludes private diagnostics');
}

test('GAI3 real driver client writes filtered samples to the live runner observations trace', async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gai3-trace-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await observe(join(root, 'control'));
  const variants = [
    ['../plugins/sleight/lib/driver-client.mjs', "['cleanupSite', 999999]", "['unusedSite', 999999]", 'missing-cleanup-site'],
    ['../plugins/sleight/lib/driver-client.mjs', 'if (focus) for (const listener', 'if (false) for (const listener', 'client-trace'],
    ['../plugins/sleight/lib/driver-client.mjs', 'if (diagnosticCount >= 64) return;', 'if (false) return;', 'sample-cap'],
    ['../plugins/sleight/lib/driver-client.mjs', "const safe = { event: record.event, phase: record.phase };", "const safe = { event: record.event, phase: record.phase, title: record.title };", 'privacy'],
    ['../plugins/sleight/lib/runtime-select.mjs', "inputTrace?.('native-input', record)", "undefined", 'runtime-trace'],
  ];
  for (const [module, from, to, name] of variants) await t.test('kills ' + name, async () => {
    const url = new URL(module, import.meta.url), source = await readFile(url, 'utf8');
    assert.equal(source.split(from).length, 2, 'unique mutation anchor');
    const file = join(root, name + '.mjs');
    await writeFile(file, source.replace(from, to).replace(/from (['"])(\.[^'"]+)\1/g,
      (_, q, path) => 'from ' + q + new URL(path, url).href + q));
    const imported = await import(pathToFileURL(file));
    await assert.rejects(observe(join(root, name), imported.createMacDriverClient ?? createMacDriverClient,
      imported.createOwnRuntime ?? createOwnRuntime), error => error.code === 'ERR_ASSERTION');
  });
  const runtime = await readFile(new URL('../plugins/sleight/lib/runtime-select.mjs', import.meta.url), 'utf8');
  const wiring = 'inputTrace: trace,';
  assert.ok(runtime.includes(wiring));
  assert.throws(() => assert.ok(runtime.replace(wiring, '').includes(wiring)), { code: 'ERR_ASSERTION' });
});

test('GKB4 critical click fault timing is numeric and uses the refusal registry', () => {
  const site = Number(Object.keys(sites.sites)[0]);
  const row = { event: 'click-focus-fault', version: 1, call: 21, failureSite: site, cleanupSite: 0, elapsedMs: 601.7 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...row, value: 'PRIVATE' })), row);
  for (const patch of [{ elapsedMs: -1 }, { elapsedMs: 'PRIVATE' }, { call: 0 }, { failureSite: 1 },
    { failureSite: 0 }, { cleanupSite: 'PRIVATE' }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...row, ...patch })), undefined);
  }
});
