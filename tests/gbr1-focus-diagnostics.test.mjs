import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import registry from '../plugins/sleight/lib/mac-driver/refusal-sites.json' with { type: 'json' };
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const site = Number(Object.keys(registry.sites)[0]);
const sample = { event: 'ax-compare', version: 1, call: 1, operation: 3, site, compare: 32,
  mismatch: 0, index: 0, relation: 0, expectedRole: 4, sampledRole: 0, expectedSubrole: 0, sampledSubrole: 0,
  focusFailure: 0, focusSource: 3, focusAttribute: 0, focusAX: 1, focusAppState: 1, focusWindowState: 1,
  focusWebState: 1, focusAppRole: 0, focusWindowRole: 0, focusWebRole: 0, focusActive: 0, focusMs: 2 };

test('GBR1 focus detail strips text and bounds every private numeric field', () => {
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...sample, label: 'PRIVATE', value: 'PRIVATE' })), sample);
  for (const patch of [{ focusFailure: 4 }, { focusSource: 4 }, { focusAttribute: 34 }, { focusAX: -99999 },
    { focusAppState: true }, { focusWindowState: 4 }, { focusWebState: -1 }, { focusAppRole: 24 },
    { focusWindowRole: 1.5 }, { focusWebRole: 'PRIVATE' }, { focusActive: 2 }, { focusMs: 'PRIVATE' },
    { focusMs: -1 }, { focusMs: 600001 }])
    assert.equal(refusalDiagnostic(JSON.stringify({ ...sample, ...patch })), undefined);
});

test('GBR1 recorded Safari missing focus stays refused through the real client, with diagnostic mutants',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gbr1-focus-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const fixture = JSON.parse(await readFile(new URL('./fixtures/gbr1-safari-focus.json', import.meta.url)));
    // All roles, child edges and button subroles come from transcript line 74.
    // Native focus, absence and failures below are controls. That recording
    // does not disclose which app/window/web focus relation was absent.
    assert.equal(Object.keys(fixture.nodes).length, 41);
    assert.equal(fixture.nodes[fixture.address].role, 'AXTextField');
    assert.equal(fixture.nodes[fixture.web].role, 'AXWebArea');
    assert.doesNotMatch(JSON.stringify(fixture), /AXWindowNumber|AXValue|AXFocused/);
    const entry = await readFile(new URL('./fixtures/gbr1-focus.swift', import.meta.url), 'utf8');
    const source = macDriverSource().replace('\ndriverMain()\n', '\n' + entry);
    const variants = [
      ['control', s => s],
      ['omit', s => s.replace('site: site, compare: 32,', 'site: 0, compare: 32,')],
      ['drop-raw', s => s.replace('raw = (error as? DriverFault)?.axError ?? 1', 'raw = 1')],
      ['stale-role', s => s.replace('states[source] = 3; sources[source] = nil', 'states[source] = 3')],
    ];
    async function run(binary, mode) {
      const rows = [], logs = []; let wire = '';
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['fixtureFocus'],
        diagnostics: line => logs.push(line), prepare: async () => ({ status: 'ready', spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdout.on('data', bytes => { wire += bytes; });
          child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
        } }) });
      client.onPrivateDiagnostic(row => rows.push(row));
      try {
        let result, error;
        try { result = await client.request('fixtureFocus', { args: [mode] }); } catch (fault) { error = fault; }
        assert.doesNotMatch(wire + JSON.stringify(result) + JSON.stringify(error), /focusApp|focusWindow|focusWeb|focusAX|ax-compare/);
        assert.equal(logs.some(line => line.includes('ax-compare')), false);
        return { result, error, rows: rows.filter(r => r.compare === 32) };
      } finally { await client.close(); }
    }
    const absent = row => {
      assert.equal(row.error?.code, 'KEY_FOCUS_UNAVAILABLE');
      assert.equal(row.rows.length, 1);
      const r = row.rows[0];
      assert.equal(r.focusFailure, 0);
      assert.deepEqual([r.focusAppState, r.focusWindowState, r.focusWebState], [1, 1, 1]);
      assert.deepEqual([r.focusAppRole, r.focusWindowRole, r.focusWebRole], [0, 0, 0]);
      assert.equal(r.focusAttribute, 0); assert.equal(r.focusAX, 1);
      assert.ok(r.focusMs >= 0);
      assert.equal(registry.sites[r.site][0], 'DriverCompoundBackground.swift');
    };
    const ipc = (row, which) => {
      assert.equal(row.error?.code, 'AX_UNAVAILABLE');
      assert.ok(row.rows.length >= 1);
      for (const r of row.rows) {
        assert.equal(r.focusFailure, 1); assert.equal(r.focusSource, which);
        assert.equal(r.focusAttribute, 16); assert.equal(r.focusAX, -25204);
      }
    };
    const freshFailure = row => {
      ipc(row, 3);
      for (const r of row.rows) {
        assert.equal(r.focusWebState, 3);
        assert.equal(r.focusWebRole, 0, 'a failed web focus read cannot reuse an earlier web responder role');
      }
    };
    for (const [name, transform] of variants) {
      const path = join(bank, name + '.swift'), binary = join(bank, name);
      const changed = transform(source);
      if (name !== 'control') assert.notEqual(changed, source);
      await writeFile(path, changed);
      const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), path, '-o', binary],
        { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
      assert.equal(built.status, 0, built.stderr);
      if (name === 'omit') {
        const row = await run(binary, 'absent');
        assert.throws(() => absent(row), assert.AssertionError);
        t.diagnostic('mutant=omit control=PASS mutantOracle=FAIL');
      } else if (name === 'drop-raw') {
        const row = await run(binary, 'app-error');
        assert.throws(() => ipc(row, 1), assert.AssertionError);
        t.diagnostic('mutant=drop-raw control=PASS mutantOracle=FAIL');
      } else if (name === 'stale-role') {
        const row = await run(binary, 'two-web-error');
        assert.throws(() => freshFailure(row), assert.AssertionError);
        t.diagnostic('mutant=stale-role control=PASS mutantOracle=FAIL');
      } else {
        absent(await run(binary, 'absent'));
        freshFailure(await run(binary, 'two-web-error'));
        for (const [mode, which] of [['app-error', 1], ['window-error', 2], ['web-error', 3]]) ipc(await run(binary, mode), which);
        const budget = await run(binary, 'budget');
        assert.equal(budget.error?.code, 'KEY_FOCUS_UNAVAILABLE');
        assert.equal(budget.rows[0].focusFailure, 2);
        const button = await run(binary, 'web-button');
        assert.equal(button.error?.code, 'KEY_FOCUS_UNAVAILABLE');
        assert.equal(button.rows[0].focusWebState, 2); assert.equal(button.rows[0].focusWebRole, 5);
        for (const [mode, role] of [['native', 4], ['native-button', 5]]) {
          const r = await run(binary, mode); assert.equal(r.error, undefined, r.error?.message);
          assert.equal(r.result.role, role); assert.deepEqual(r.rows, []);
        }
      }
    }
  });
