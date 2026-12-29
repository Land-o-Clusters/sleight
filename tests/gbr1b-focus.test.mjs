import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GBR1B recorded refusal census separates calls from repeated error text', async () => {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/gbr1b-safari-refusals.json', import.meta.url)));
  const refusals = fixture.traces.flatMap(t => t.refusals);
  assert.equal(fixture.traces.length, 12);
  assert.equal(refusals.length, 42);
  const count = field => Object.fromEntries([...new Set(refusals.map(r => r[field]))]
    .map(value => [value, refusals.filter(r => r[field] === value).length]));
  assert.deepEqual(count('site'), { 180498: 15, 70510: 4, 70472: 1, 390038: 18, 390084: 4 });
  const steps = fixture.traces.flatMap(t => t.results.map(r => r.step));
  assert.deepEqual(Object.fromEntries([...new Set(steps)].map(step => [step, steps.filter(s => s === step).length])),
    { 'target-responder': 4, 'coordinate-ancestry': 1, 'coordinate-object': 1, 'target-budget': 1 });
  const baseline = refusals.filter(r => r.site === 180498);
  assert.equal(baseline.filter(r => r.focus.length > 0).length, 10);
  for (const row of baseline.flatMap(r => r.focus)) {
    assert.deepEqual([row.focusAppState, row.focusWindowState, row.focusWebState], [1, 1, 1]);
    assert.deepEqual([row.focusAppRole, row.focusWindowRole, row.focusWebRole], [0, 0, 0]);
    assert.equal(row.focusFailure, 0);
    assert.equal(row.focusAX, 1);
    assert.equal(row.focusAttribute, 0);
    assert.ok(row.focusMs < 100);
  }
  const outcomes = refusals.filter(r => r.site === 70510);
  assert.equal(outcomes.filter(r => r.focus.length > 0).length, 1);
  assert.equal(outcomes.find(r => r.focus.length).focus[0].expectedRole, 4);
  assert.doesNotMatch(JSON.stringify(fixture), /AXValue|AXTitle|AXIdentifier|\/Users\//);
});

test('GBR1B absent Safari focus stays refused and the existing web-only route retains its guards',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gbr1b-focus-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const fixture = JSON.parse(await readFile(new URL('./fixtures/gbr1b-safari-shape.json', import.meta.url)));
    assert.equal(Object.keys(fixture.nodes).length, 111);
    assert.equal(fixture.nodes[fixture.field].role, 'AXTextField');
    assert.equal(fixture.nodes[fixture.web].role, 'AXWebArea');
    assert.doesNotMatch(JSON.stringify(fixture), /AXWindowNumber|AXValue|AXFocused|\/Users\//);
    let source = macDriverSource();
    // Each mutation would admit a recipient without one existing witness.
    // All mutation switches live in this inert test binary, never production.
    for (const [before, after] of [
      ['let result = try resolve()', 'let result = try resolve() ?? (gbr1bMutation == "guess" ? address as CFString : nil)'],
      ['guard driverBoolean(try copy(candidate, kAXFocusedAttribute)) == true',
        'guard try gbr1bMutation == "ignore-focused" || driverBoolean(copy(candidate, kAXFocusedAttribute)) == true'],
      ['if CFEqual(node, window) { reached = true; break }',
        'if CFEqual(node, window) || gbr1bMutation == "ignore-root" { reached = true; break }'],
    ]) {
      assert.equal(source.split(before).length, 2, 'unique mutation: ' + before);
      source = source.replace(before, after);
    }
    const entry = await readFile(new URL('./fixtures/gbr1b-focus.swift', import.meta.url), 'utf8');
    source = 'var gbr1bMutation = "none"\n' + source.replace('\ndriverMain()\n', '\n' + entry);
    const path = join(bank, 'focus.swift'), binary = join(bank, 'focus');
    await writeFile(path, source);
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(built.status, 0, built.stderr);
    const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['fixtureFocus'],
      prepare: async () => ({ status: 'ready', spawn({ nonce }) {
        const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
      } }) });
    t.after(() => client.close());
    async function run(mode, mutant = 'none') {
      try { return { result: await client.request('fixtureFocus', { args: [mode, mutant] }) }; }
      catch (error) { return { error }; }
    }
    const refuses = (row, code) => assert.equal(row.error?.code, code);
    refuses(await run('absent'), 'KEY_FOCUS_UNAVAILABLE');
    const web = await run('web');
    assert.equal(web.error, undefined);
    assert.equal(web.result.responder, fixture.field);
    assert.equal(web.result.role, 4);
    assert.equal(web.result.windowNumberPresent, false);
    assert.equal(web.result.windowNumberChecked, true);
    const native = await run('native');
    assert.equal(native.error, undefined);
    assert.equal(native.result.responder, fixture.address, 'explicit app focus takes priority over page focus');
    for (const [mode, code] of [['not-focused', 'KEY_FOCUS_UNAVAILABLE'], ['foreign-pid', 'IDENTITY_CHANGED'],
      ['foreign-root', 'KEY_FOCUS_UNAVAILABLE'], ['secure', 'SECURE_FIELD']]) refuses(await run(mode), code);
    for (const [mode, mutant] of [['absent', 'guess'], ['not-focused', 'ignore-focused'], ['foreign-root', 'ignore-root']]) {
      const row = await run(mode, mutant);
      assert.throws(() => refuses(row, 'KEY_FOCUS_UNAVAILABLE'), assert.AssertionError);
      assert.equal(row.error, undefined, 'mutant reaches the unsafe recipient');
      t.diagnostic(`mutant=${mutant} control=PASS mutantOracle=FAIL`);
    }
  });
