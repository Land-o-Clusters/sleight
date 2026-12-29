import test from 'node:test';
import { clockedCensus, clockedDriver } from './helpers/gate-replay-clock.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from './helpers/native-launch.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
test('GWK2 C and K: recorded-shape cases and guard mutants through the production Swift driver',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gwk2-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    let source = macDriverSource();
    const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    const mutations = [
['var record: DriverObject = ["event": "ax-compare"', 'if gwk2Mutation == "no-k-diagnostic" && compare == 31 { return }; var record: DriverObject = ["event": "ax-compare"'],
      ['for (key, value) in phases.record { record[key] = value }', 'if gwk2Mutation != "no-phase-diagnostic" { for (key, value) in phases.record { record[key] = value } }'],
      ['let elements = map.elements.mapValues', 'let elements = map.elements.filter { gwk2Mutation != "text-map-only" || $0.value.role != "AXLayoutArea" }.mapValues'],
    ];
    for (const [from, to] of mutations) { assert.ok(source.includes(from), from); source = source.replace(from, to); }
    // strip1a deleted the coordinate hit's exact-object reads, so the strict-exact mutants have no seam left. It also
    // deleted the latest-map routing, the token hit, frame walk, intermediate-role, web, mapped-live, hit-frame,
    // repeat-hit, drag-descendant, text-only and post-binding checks, and the coordinate hit's secure refusal, with
    // their mutants (pruned above). strip3 deleted the keyboard ancestor census and the document scope with their mutants.
    // The pointer matcher and clipboard ancestry walk must follow the fixture's
    // explicit AXParent links, which can skip levels in the recorded tree.
    for (const [start, node] of [['return DriverNode(fake: parent', 'node'], ['current = DriverNode(fake: parent', 'current']]) {
      const path = `${node}.path.split(separator: "/").dropLast().joined(separator: "/")`;
      const anchor = `${start}, path: ${path})`;
      assert.equal(source.split(anchor).length, 2, `expected one pointer fixture anchor: ${anchor}`);
      source = source.replace(anchor, `${start}, path: ${node}.fake?["fixtureParentPath"] as? String ?? ${path})`);
    }
    const entry = await readFile(new URL('./fixtures/gwk2-driver.swift', import.meta.url), 'utf8');
    const swift = join(bank, 'gwk2.swift'), binary = join(bank, 'gwk2');
    await writeFile(swift, 'let gwk2Mutation = CommandLine.arguments.dropFirst().first ?? "none"\nlet gkw2Mutation = "none"\n' +
      clockedDriver(source.slice(0, source.lastIndexOf('\ndriverMain()'))) + '\n' + clockedCensus(entry));
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_INERT_REPLAY', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(built.status, 0, built.stderr);
    t.diagnostic(`inertBinaryBytes=${(await stat(binary)).size}`);
    const observed = [];
    async function attempt(o = {}) {
      // Parent edges, roles and flags: gfx3 memo T59 and brief T52, also retained
      // by GWK1. The gwk1-live r1 traces record the same M=2/H=3 descendant shape
      // and R=21/T=3 focus flip. No AXWindowNumber is fabricated.
      const text = o.text ?? await readFile(new URL('./fixtures/' + (o.recording || ('gwk2-live-word-' + (o.brief ? 'brief' : 'memo') + '.txt')), import.meta.url), 'utf8');
      const fixture = recordedFixture(text), nodes = new Map();
      function walk(n, path = '7') { delete n.AXValue; nodes.set(path, n); n.children?.forEach((c, i) => walk(c, path + '/' + i)); }
      walk(fixture.trees['7']);
      const find = f => [...nodes].find(([, n]) => f(n))?.[0];
      const p = { nodes, find, pane: find(n => n.AXIdentifier === 'Document Pane'),
        page: find(n => n.AXRole === 'AXLayoutArea' && /Memo-|Brief-/.test(n.AXDescription)),
        area: find(n => n.AXRole === 'AXTextArea'), sidebar: find(n => n.AXDescription === 'Sidebar'),
        button: find(n => n.AXRole === 'AXButton'), group: find(n => n.AXRole === 'AXGroup') };
      if (o.recording || o.text) { const target = find(n => n.AXRole === o.targetRole); assert.ok(target); Object.assign(p, { pane: target, page: target, area: target }); }
      p.group = [...nodes].find(([path, n]) => path.startsWith(p.page + '/') && n.AXRole === 'AXGroup')?.[0];
      o.shape?.(p);
      // Recorded coordinate frames: gwk1-live, site 260926, memo r1 (1 row),
      // brief r1 (2 rows), both M/H [188,336,1120,548]. Translation/scaling to
      // this 100-point inert geometry preserves equal and contained frames.
      for (const [path, n] of nodes) n.frame = path === '7' || path === p.page || path === p.area
        ? { x: 0, y: 0, width: 100, height: 100 } : { x: 60, y: 60, width: 20, height: 20 };
      // The map initially lists M only at the chosen pixel; H's live child is
      // grown after the read, as gfx3 T8 -> T44 records.
      if (!o.recording && !o.text) nodes.get(p.area).frame = { x: 60, y: 60, width: 20, height: 20 };
      fixture.control = { clicked: p.page, before: p.pane,
        focusAfter: p.area, hit: p.area, postHit: p.area };
      const traces = [], rawDiagnostics = [], beliefTraces = [];
      const client = createMacDriverClient({ platform: 'darwin', diagnostics: line => { if (line.startsWith('sleight: focus belief: ')) beliefTraces.push(JSON.parse(line.slice(line.indexOf('{')))); }, requiredMethods: ['click', 'pressKey', 'fixtureControl'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [o.mutant ?? 'none'], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stderr.on('data', bytes => rawDiagnostics.push(bytes.toString()));
          child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
        } }) });
      client.onPrivateDiagnostic(row => traces.push(row));
      try {
        const read = await client.request('getAXState', binding);
        const personToken = (await client.request('personState', binding)).token;
        await client.request('fixtureMap', { ...binding, readId: read.readId, args: [false] });
        await client.request('fixtureBaselineMap', { args: [o.map ?? {}] });
        const frame = { x: 0, y: 0, width: 100, height: 100 };
        const controls = { reset: true, responder: p.area, patches: { [p.area]: { frame } }, ...(o.click && !o.recorded && !o.recording && !o.text ? { parents: { [p.area]: p.page } } : {}), ...o.before?.(p) };
        controls.patches[p.area] = { frame, ...(nodes.get(p.area).AXRole === "AXTextArea" ? { AXValue: "GWK2_PRIVATE_DOCUMENT_SENTINEL" } : {}), ...controls.patches[p.area] };
        await client.request('fixtureControl', { args: [controls] });
        let click, clickError, result, error;
        if (o.click) {
          try { click = await client.request(o.pointerMethod ?? 'click', { ...binding, readId: read.readId, ...(o.pointerMethod === 'drag' ? {} : { coordinateReadId: read.readId }), personToken, args: o.pointerMethod === 'drag' ? [[10, 10], [80, 80]] : [[10, 10]] }); }
          catch (e) { clickError = e; }
        }
        if (!o.clickOnly && !clickError) {
          await client.request('fixtureControl', { args: [{ reset: true, ...o.after?.(p) }] });
          try { result = await client.request(o.method ?? 'pressKey', { ...binding, readId: read.readId + (o.map?.newRead ? 1 : 0), personToken,
            ...(o.map?.newRead ? { keyboardReadId: read.readId } : {}),
            args: [o.method === 'typeText' ? 'abcdefghijklmnopqrstuvwxyz1234' : 'cmd+Up'] }); }
          catch (e) { error = e; }
        }
        const state = await client.request('fixtureState');
        const row = { click, clickError, result, error, state, traces, rawDiagnostics, beliefTraces };
        const diagnosticRow = { ...row };
        // R2 attaches an ordinary read as data after an input's own effect.
        // Keep checking every result/error/trace envelope; the existing UI
        // read body is the requested observation, not a private diagnostic.
        if (result?.requiresRead === true && Number.isSafeInteger(result.readId)) {
          diagnosticRow.result = { ...result };
          delete diagnosticRow.result.text; delete diagnosticRow.result.document;
        }
        observed.push(JSON.stringify(diagnosticRow, (k, v) => v instanceof Error ? { ...v, message: v.message } : v));
        return row;
      } finally { await client.close(); }
    }
    const sends = r => { assert.equal(r.clickError, undefined, r.clickError?.message); assert.equal(r.error, undefined, r.error?.message); assert.ok(r.state.events.some(e => e.type === 'keyDown'), JSON.stringify(r)); return r; };
    const clicked = r => { assert.equal(r.clickError, undefined, JSON.stringify({ traces: r.traces, raw: r.rawDiagnostics, state: r.state })); assert.ok(r.state.pointerPosts > 0); return r; };
    const refuses = (r, code = 'TARGET_CHANGED', step) => { const e = r.clickError ?? r.error; assert.equal(e?.code, code, JSON.stringify(r)); if (step) assert.match(e.message, new RegExp('step=' + step)); assert.deepEqual(r.state.events, []); assert.equal(r.state.clickRecords, 0); if (r.clickError) assert.equal(r.state.pointerPosts, 0); return r; };
    async function killed(o, oracle, mutant) { oracle(await attempt(o)); const broken = await attempt({ ...o, mutant }); assert.throws(() => oracle(broken), assert.AssertionError, mutant); t.diagnostic(`mutant=${mutant} control=PASS mutantOracle=FAIL`); }
    const kRule = (row, rule) => {
      assert.ok(row.traces.some(x => x.compare === 31 && x.mismatch === rule &&
        Number.isInteger(x.censusNodes) && x.censusMs >= 0), JSON.stringify(row.traces));
    };
    const c = { click: true, clickOnly: true };
    // D157 strip (strip1a): the coordinate descendant matcher (C), the keyboard ancestor census and responder proofs (K),
    // their ax-compare traces, the mid-call window, sheet and responder re-checks and the legacy input-sequence person
    // signal are gone, so cases 01 to 24 and 27 to 30 have nothing left to test. A secure focused field still refuses
    // typing at the policy sample (gfx4) and a password field is never read (gtv1-secure-field); person pauses run
    // through the gate (runtime-parity-rt19b row 32, mac-driver-person-sequence, ggate-person-history).
    await t.test('25 TextEdit Safari and Finder recordings keep exact keys and clicks', async () => {
      const finder = JSON.parse(await readFile(new URL('./fixtures/gsp4-recorded-cells.json', import.meta.url)));
      for (const o of [
        { recording: 'gfx1d-textedit-insert-line.txt', targetRole: 'AXTextArea' },
        { recording: 'glr1e2-safari-form-travel.txt', targetRole: 'AXTextField' },
        { text: finder['finder-move'].tree, targetRole: 'AXCell' },
      ]) for (const click of [false, true]) sends(await attempt({ ...o, click }));
    });
    await t.test('26 results and private comparisons contain no names or values', async () => {
      assert.doesNotMatch(observed.join('\n'), /Page 1 content|Document Pane|Password|replaced|GWK2_PRIVATE_DOCUMENT_SENTINEL/);
      const r = sends(await attempt()); assert.equal(r.state.reads.AXValue ?? 0, 0);
      for (const row of r.traces.filter(r => r.event === 'ax-compare')) for (const [key, value] of Object.entries(row)) if (key !== 'event') assert.equal(typeof value, 'number');
    });
  });
