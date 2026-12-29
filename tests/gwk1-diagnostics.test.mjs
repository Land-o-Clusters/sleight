import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { approvalLogging } from '../plugins/sleight/lib/launch.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import registry from '../plugins/sleight/lib/mac-driver/refusal-sites.json' with { type: 'json' };
import { diagnoseGlideAX } from '../scripts/diagnose-glide-ax.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const site = Number(Object.keys(registry.sites).find(key => registry.sites[key][0] === 'DriverKeyboard.swift'));
const record = { event: 'ax-compare', version: 1, call: 1, operation: 3, site, compare: 1, mismatch: 10, index: 0,
  relation: 2, expectedRole: 3, sampledRole: 6, expectedSubrole: 0, sampledSubrole: 0 };

test('GWK1 private comparison schema strips text and rejects unknown codes', () => {
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...record, label: 'PRIVATE', value: 'PRIVATE' })), record);
  for (const patch of [{ site: 0 }, { compare: 999 }, { mismatch: 23 }, { relation: 6 }, { expectedRole: 24 },
    { sampledSubrole: 9 }, { index: 64 }, { call: true }, { operation: -1 }, { version: 2 }, { relation: 'PRIVATE' }])
    assert.equal(refusalDiagnostic(JSON.stringify({ ...record, ...patch })), undefined);
});

test('GWK1 comparisons share GAI3 client session cap with legacy records across retirement', async () => {
  let child;
  const rows = [], legacy = [];
  const client = createMacDriverClient({ platform: 'darwin', requiredMethods: [], diagnostics: row => legacy.push(row),
    prepare: async () => ({ status: 'ready', spawn() {
      child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _, done) {
        const r = JSON.parse(bytes); done();
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: r.protocol, platform: r.platform, nonce: r.nonce,
          id: r.id, ok: true, result: { protocol: r.protocol, apiVersion: 2, build: 'b'.repeat(64), methods: ['health'] } }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; }; return child;
    } }) });
  client.onPrivateDiagnostic(row => rows.push(row));
  const emit = row => { const line = JSON.stringify({ ...row, value: 'PRIVATE' }) + '\n';
    child.stderr.write(line.slice(0, 7)); child.stderr.write(line.slice(7)); };
  try {
    await client.request('health');
    for (let i = 0; i < 10; i++) emit({ event: 'menu-path', phase: 'cleanup', state: 'end', elapsedMs: 1 });
    for (let i = 0; i < 80; i++) emit(record);
    assert.equal(rows.length, 54); assert.equal(legacy.length, 10);
    child.emit('close', 0);
    await client.request('health');
    emit(record);
    assert.equal(rows.length, 54);
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  } finally { await client.close(); }
});

test('GWK1 Word CLI validates its numeric-only mode before building', async () => {
  let builds = 0;
  const options = { prepare: async () => { builds++; return { status: 'ready', binary: 'inert' }; },
    run: async (_, args) => { assert.deepEqual(args, ['--diagnose-word', '42', '7']);
      return { stdout: '[[60,1,1],[3000,40,1,6,6,0,0],[3011,42,3,2,3,0,0]]' }; } };
  assert.equal((await diagnoseGlideAX(['--word', '1', '7'], options)).code, 64);
  assert.equal(builds, 0);
  assert.equal((await diagnoseGlideAX(['--word', '42', '7'], options)).code, 0);
  for (const stdout of ['[[3011,42,6,2,3,0,0]]', '[[3011,42,3,24,3,0,0]]', '[[3011,42,3,2,3,0,"PRIVATE"]]'])
    assert.equal((await diagnoseGlideAX(['--word', '42', '7'], { ...options, run: async () => ({ stdout }) })).code, 70);
});

test('GWK1 compiled no-input Word probe reports recorded page relations and bounded unknowns',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gwk1-probe-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const entry = await readFile(new URL('./fixtures/gwk1-probe.swift', import.meta.url), 'utf8');
    const probe = await readFile(new URL('../scripts/DriverAXSelfTest.swift', import.meta.url), 'utf8');
    const source = macDriverSource().replace('\ndriverMain()\n', '\n#sourceLocation()\n' + probe + '\n' + entry);
    const path = join(root, 'probe.swift'), binary = join(root, 'probe');
    await writeFile(path, source);
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(built.status, 0, built.stderr);
    const text = await readFile(new URL('./fixtures/gkw2-gfx3-live-word-memo-T59.txt', import.meta.url), 'utf8');
    const fixture = recordedFixture(text), nodes = new Map(), parentPaths = new Map();
    function walk(node, path = '7', parent) {
      nodes.set(path, node); if (parent) parentPaths.set(path, parent);
      node.children?.forEach((n, i) => walk(n, path + '/' + i, path));
    }
    walk(fixture.trees['7']);
    const find = predicate => [...nodes].find(([, n]) => predicate(n))?.[0];
    const aliases = new Map([['7', 'window'], [find(n => n.AXIdentifier === 'Document Pane'), 'pane'],
      [find(n => n.AXRole === 'AXLayoutArea' && /Memo-/.test(n.AXDescription)), 'page'],
      [find(n => n.AXRole === 'AXTextArea'), 'text'], [find(n => n.AXRole === 'AXButton'), 'other']]);
    assert.equal(aliases.size, 5); assert.ok([...aliases.keys()].every(Boolean));
    const name = path => aliases.get(path) ?? path;
    const parents = Object.fromEntries([...parentPaths].map(([path, parent]) => [name(path), name(parent)]));
    const roles = Object.fromEntries([...nodes].map(([path, node]) => [name(path), node.AXRole]));
    const children = Object.fromEntries([...nodes].map(([path, node]) =>
      [name(path), (node.children ?? []).map((_, i) => name(path + '/' + i))]));
    // An adversarial extra text sibling tests relation 4. The Word base is intact.
    parents.sibling = parents.text; roles.sibling = 'AXTextArea';
    const out = spawnSync(binary, [], { input: JSON.stringify({ parents, roles, children }) + '\n',
      encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(out.status, 0, out.stderr);
    const result = JSON.parse(out.stdout);
    assert.deepEqual(result.relations, [1, 2, 3, 4, 5, 0]);
    assert.deepEqual(result.bounds, [0, 0, 0, 0]);
    assert.equal(result.valueReads, 0);
    assert.deepEqual(result.identity, [6, 8, 9, 10, 11, 12]);
    assert.ok(result.rows.some(row => row[1] === 42 && row[2] === 3 && row[3] === 2 && row[4] === 3));
    assert.ok(result.rows.some(row => row[1] === 41 && row[2] === 2));
    assert.ok(result.rows.some(row => row[1] === 43 && row[2] === 1));
    assert.doesNotMatch(out.stdout + out.stderr, /PRIVATE|AXDescription|AXValue/);
  });

// D157 (strip1a) deleted the keyboard responder comparison that refused a key after the responder moved, and the
// ax-compare trace rows it wrote.
