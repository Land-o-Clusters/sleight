import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import registry from '../plugins/sleight/lib/mac-driver/refusal-sites.json' with { type: 'json' };

test('GWK4 K and walk detail accepts only bounded numbers', () => {
  const row = { event: 'ax-compare', version: 1, call: 1, operation: 3,
    site: Number(Object.keys(registry.sites)[0]), compare: 31, mismatch: 6, index: 0,
    relation: 0, expectedRole: 21, sampledRole: 3, expectedSubrole: 0, sampledSubrole: 0,
    censusNodes: 12, censusMs: 20.5, walkStage: 3, walkFailure: 0, walkLink: 8 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...row, value: 'PRIVATE' })), row);
  for (const patch of [{ censusNodes: 65 }, { censusNodes: true }, { censusMs: -1 },
    { censusMs: 'PRIVATE' }, { walkStage: 5 }, { walkFailure: 6 }, { walkLink: 67 }])
    assert.equal(refusalDiagnostic(JSON.stringify({ ...row, ...patch })), undefined);
});

test('GWK4 phase numbers pass through the real client and reject text and invalid counts', async () => {
  const child = new EventEmitter(), records = [];
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
  child.stdin = new Writable({ write(bytes, _, done) {
    const r = JSON.parse(bytes); done();
    queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: r.protocol, platform: r.platform,
      nonce: r.nonce, id: r.id, ok: true, result: { protocol: r.protocol, apiVersion: 2,
        build: 'b'.repeat(64), methods: ['health'] } }) + '\n'));
  } });
  const client = createMacDriverClient({ platform: 'darwin', requiredMethods: [],
    diagnostics: line => records.push(JSON.parse(line.slice(line.indexOf('{')))),
    prepare: async () => ({ status: 'ready', spawn: () => child }) });
  const row = { event: 'keyboard-belief', beliefCleared: true, fakeActiveMs: 200,
    elapsedMs: 300, guardMs: 250, snapshotMs: 0, beliefMs: 10, restoreMs: 1, phaseAMs: 300, witnessAgeMs: 325 };
  for (const name of ['person', 'boundWindow', 'securePreflight', 'responder'])
    Object.assign(row, { [name + 'Ms']: 30, [name + 'ActiveMs']: 20,
      [name + 'AXCalls']: 4, [name + 'ActiveAXCalls']: 2 });
  row.boundWindowActiveSites = [[180628, 2]];
  try {
    await client.request('health');
    const emit = r => child.stderr.write(JSON.stringify(r) + '\n');
    emit({ ...row, title: 'PRIVATE', value: 'PRIVATE' });
    for (const patch of [{ personMs: 'PRIVATE' }, { boundWindowActiveMs: -1 },
      { responderAXCalls: 0.5 }, { securePreflightAXCalls: true },
      { boundWindowActiveSites: [[180628, 3]] }, { boundWindowActiveSites: [[180628, 1], [180628, 1]] },
      { boundWindowActiveSites: [["PRIVATE", 1]] }, { boundWindowActiveSites: [[180628, "PRIVATE"]] }, { phaseAMs: "PRIVATE" }, { witnessAgeMs: -1 }]) emit({ ...row, ...patch });
    assert.deepEqual(records, [row]);
  } finally { await client.close(); }
});

test('GWK4 exclusive phase times and copy counts unwind on throws, with mutants',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gwk4-phases-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const values = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverValues.swift', import.meta.url), 'utf8');
    const helper = values.slice(values.indexOf('final class DriverGuardPhases {'));
    const entry = await readFile(new URL('./fixtures/gwk4-phases.swift', import.meta.url), 'utf8');
    const source = 'import Foundation\ntypealias DriverObject = [String: Any]\nenum DriverRefusalDiagnostics { static func boundWindowTimingSite(_ file: String, _ line: Int) -> Int { 180000 + line } }\n' + helper
      .replace('let own = max(0, elapsed - children)', 'let own = max(0, elapsed - (CommandLine.arguments.contains("inclusive") ? 0 : children))')
      .replace('if current.active { current.calls', 'if !CommandLine.arguments.contains("no-active") && current.active { current.calls');
    const path = join(bank, 'phases.swift'), binary = join(bank, 'phases');
    await writeFile(path, source + '\n' + entry);
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(built.status, 0, built.stderr);
    const oracle = mutant => {
      const out = spawnSync(binary, mutant ? [mutant] : [],
        { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
      assert.equal(out.status, 0, out.stderr);
      const r = JSON.parse(out.stdout);
      assert.deepEqual(r.boundWindowActiveSites, [[180628, 1]]);
      for (const [name, ms, calls, active] of [['person', 10, 1, 0], ['boundWindow', 20, 1, 1],
        ['responder', 30, 1, 1], ['securePreflight', 4, 0, 0]]) {
        assert.ok(Math.abs(r[name + 'Ms'] - ms) < 0.00001, JSON.stringify(r));
        assert.equal(r[name + 'AXCalls'], calls);
        assert.equal(r[name + 'ActiveAXCalls'], active);
      }
    };
    oracle();
    for (const mutant of ['inclusive', 'no-active']) {
      assert.throws(() => oracle(mutant), assert.AssertionError);
      t.diagnostic(`mutant=${mutant} control=PASS mutantOracle=FAIL`);
    }
  });
