import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import registry from '../plugins/sleight/lib/mac-driver/refusal-sites.json' with { type: 'json' };
import { REFUSAL_SITE } from '../plugins/sleight/lib/mac-driver/refusal-site-ids.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// The button role is an adversarial case-15 control. The error dictionary uses
// GTE1's recorded TextEdit description error; geometry is inert test transport.
const frame = { x: 0, y: 0, width: 100, height: 100 };
const fixture = { coreMethods: DRIVER_CORE_METHODS,
  apps: [{ id: 'test.fake', name: 'Fixture', pid: 42, processStart: 'start' }],
  windows: [{ windowId: '7', pid: 42, processStart: 'start', app: 'Fixture', title: 'Fixture', bounds: frame, onScreen: true, layer: 0, hidden: false }],
  trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Fixture', AXMinimized: false, AXFullScreen: false, frame,
    children: [{ AXRole: 'AXGroup', frame, children: [{ AXRole: 'AXButton', AXDescription: { axError: -25200 }, AXEnabled: true, frame }] }] } },
};

test('GINT17 a: returned keyboard and pointer refusals retain private origin through registrar and serve',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gint17-origin-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    let source = macDriverSource();
    const start = source.indexOf('#sourceLocation(file: "DriverKeyboard.swift", line: 1)');
    const end = source.indexOf('#sourceLocation', start + 1);
    assert.ok(start > 0 && end > start);
    let keyboard = source.slice(start, end);
    const copy = 'let status = AXUIElementCopyAttributeValue(ax, name as CFString, &value)';
    assert.ok(keyboard.includes(copy));
    keyboard = keyboard.replace(copy, 'let status = AXError.failure');
    keyboard = keyboard.replaceAll('AXUIElementSetMessagingTimeout(ax, Float(min(0.1, remaining)))', '_ = remaining');
    source = source.slice(0, start) + keyboard + source.slice(end);
    const entry = await readFile(new URL('./fixtures/gint17-refusal-origin.swift', import.meta.url), 'utf8');
    assert.ok(source.includes('\ndriverMain()\n'));
    source = source.replace('\ndriverMain()\n', '\n' + entry + '\n');
    async function compile(label, transform = s => s) {
      const path = join(bank, label + '.swift'), binary = join(bank, label);
      await writeFile(path, transform(source));
      const built = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(bank, 'modules'), path, '-o', binary],
        { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
      assert.equal(built.status, 0, built.stderr);
      return binary;
    }
    const focusSite = REFUSAL_SITE.compoundBackgroundWindowReadBudget;
    const configPath = join(bank, 'fixture.json');
    await writeFile(configPath, JSON.stringify(fixture));
    async function attempt(binary, method, compound, checkout) {
      let path = configPath;
      if (compound) {
        const config = structuredClone(fixture);
        config.compound = compound;
        if (compound.startsWith('focus-')) config.focusFixtureSite = focusSite;
        config.trees[7].children[0].children[0].AXDescription = 'Ordinary button';
        path = join(bank, 'compound-' + compound + '.json');
        await writeFile(path, JSON.stringify(config));
      }
      if (checkout) {
        // Safari handoff E5 T142 row 39. The fixture supplies the window,
        // frame, link ancestry and recording sink through the real registrar.
        const config = structuredClone(fixture);
        const target = config.trees[7].children[0].children[0];
        delete target.AXDescription;
        Object.assign(target, { AXRole: 'AXLink', AXTitle: 'Go to checkout', AXURL: checkout.live, AXExpanded: false });
        path = join(bank, 'checkout.json');
        await writeFile(path, JSON.stringify(config));
      }
      let wire = '', stderr = ''; const records = [], focus = [];
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'pressKey', 'click', 'fixtureStats'],
        prepare: async () => ({ status: 'ready', spawn({ nonce }) {
          const child = spawn(binary, [path], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdout.on('data', bytes => { wire += bytes; });
          child.stderr.on('data', bytes => { stderr += bytes; });
          return child;
        } }) });
      client.onPrivateDiagnostic(row => records.push(row));
      client.onInputDiagnostic(row => focus.push(row));
      try {
        const identity = { windowId: '7', processStart: 'start' };
        const tree = await client.request('getAXState', identity);
        const token = (await client.request('personState', identity)).token;
        let error, result;
        try { result = await client.request(method, { ...identity, readId: tree.readId, personToken: token,
          args: method === 'click' ? [2] : ['Return'], ...checkout ? { checkoutURL: checkout.admitted, read: 'full', settleCapMs: 0 } : {} }); }
        catch (fault) { error = fault; }
        const stats = await client.request('fixtureStats');
        return { error, result, records, focus, stats, wire, stderr };
      } finally { await client.close(); }
    }
    const oracle = (row, method) => {
      assert.equal(row.error?.code, 'AX_UNAVAILABLE', JSON.stringify(row));
      assert.equal(row.error.delivery, 'not-sent'); assert.equal(row.stats.posts, 0);
      const refusals = row.records.filter(record => record.event === 'ax-refusal');
      assert.equal(refusals.length, 1, row.stderr);
      const [record] = refusals;
      assert.equal(record.ax, -25200); assert.equal(record.attribute, 4);
      const expected = method === 'pressKey' ? 'DriverKeyboard.swift' : 'DriverTree.swift';
      assert.equal(registry.sites[record.site]?.[0], expected);
      assert.equal(record.operation, method === 'pressKey' ? 3 : 7);
      assert.equal(record.site, method === 'pressKey' ? REFUSAL_SITE.keyboardAxUnavailable : REFUSAL_SITE.treeAxUnavailable2);
      assert.doesNotMatch(row.wire, /ax-refusal|click-phase-a|axError|axAttribute|diagnosticSite|refusalOrigin/);
    };
    const production = await compile('production');
    await t.test('GCL1 checkout proof travels through the real client and compiled registrar', async () => {
      const address = 'http://127.0.0.1:5420/t/handoff/shop/checkout/address';
      for (const admitted of [address, address + '/changed']) {
        const same = admitted === address;
        const evidence = await attempt(production, 'click', undefined, { live: address, admitted });
        assert.equal(evidence.stats.posts, same ? 2 : 0, JSON.stringify(evidence.error));
        assert.equal(evidence.error?.code, same ? undefined : 'TARGET_CHANGED');
        if (same) {
          assert.equal(evidence.result.delivery, 'sent-unverified');
          assert.ok(evidence.result.readId > 1);
        } else assert.equal(evidence.error.delivery, 'not-sent');
        const diagnostics = evidence.records.filter(record => record.event === 'checkout-link');
        assert.ok(diagnostics.length > 0, evidence.stderr);
        assert.ok(diagnostics.every(record => Object.keys(record).sort().join() === 'call,clause,count,event,version' &&
          record.clause === 2 && record.count === Number(same)));
      }
    });
    for (const method of ['pressKey', 'click']) await t.test(method + ' origin', async () => oracle(await attempt(production, method), method));
    const marker = 'fault.inheritRefusal(from: origin)';
    const mutant = await compile('mutant', s => {
      assert.ok(s.includes(marker)); return s.replace(marker, '/* mutant discards private origin */');
    });
    for (const method of ['pressKey', 'click']) await t.test(method + ' missing-origin mutant fails the same oracle', async () => {
      const row = await attempt(mutant, method);
      assert.equal(row.error?.code, 'AX_UNAVAILABLE'); assert.equal(row.stats.posts, 0);
      assert.throws(() => oracle(row, method), assert.AssertionError);
      t.diagnostic('missing-origin mutant: ' + method + ' numeric-origin oracle FAIL, production PASS');
    });
    // Inert focus providers and sinks enter the actual compound catch. Both a
    // plain fault and a pointer-wrapped fault must survive its final rewrap.
    const compoundOracle = row => {
      oracle(row, 'click');
      assert.deepEqual(row.stats.beliefEvents, [true, false], 'the compound interval was entered and cleared');
    };
    for (const kind of ['direct', 'pointer']) await t.test('GINT18 d compound ' + kind + ' origin', async () =>
      compoundOracle(await attempt(production, 'click', kind)));
    const focusOracle = row => {
      assert.equal(row.error?.code, 'KEY_FOCUS_UNAVAILABLE');
      assert.match(row.error.message, /step=target-window/);
      assert.equal(row.error.step, 'window-read-budget');
      assert.equal(row.error.delivery, 'unknown');
      assert.equal(row.error.retry, 'read-first');
      assert.equal(row.stats.posts, 1);
      assert.equal(row.stats.releases, 1);
      const refusal = row.records.find(record => record.event === 'ax-refusal');
      assert.ok(refusal);
      assert.equal(refusal.site, focusSite);
      const phase = row.focus.find(record => record.event === 'click-belief' && record.phase === 'complete');
      assert.equal(phase.failureSite, refusal.site);
      assert.equal(phase.call, refusal.call);
      const critical = row.records.find(record => record.event === 'click-focus-fault');
      assert.equal(critical.failureSite, refusal.site);
      assert.equal(critical.call, refusal.call);
      assert.equal(critical.cleanupSite, 0);
    };
    await t.test('GKB4 a focus failure after a click attempt retains its step, site and release', async () => {
      focusOracle(await attempt(production, 'click', 'focus-after-down'));
      const broken = await attempt(mutant, 'click', 'focus-after-down');
      assert.equal(broken.stats.releases, 1);
      assert.throws(() => focusOracle(broken), assert.AssertionError);
    });
    await t.test('GKB4 kills dropping the focus code and step after a pointer attempt', async () => {
      const noFocusOrigin = await compile('without-focus-origin', source => {
        const origin = 'let focusOrigin = wrapped == "POINTER_DISPATCH_FAILED" && origin?.code == "KEY_FOCUS_UNAVAILABLE" ? origin : nil';
        assert.equal(source.split(origin).length, 2);
        return source.replace(origin, 'let focusOrigin: DriverFault? = nil');
      });
      const kind = 'focus-wrapped-after-down';
      focusOracle(await attempt(production, 'click', kind));
      const broken = await attempt(noFocusOrigin, 'click', kind);
      assert.equal(broken.error.code, 'ACTION_UNCONFIRMED');
      assert.notEqual(broken.error.step, 'window-read-budget');
      assert.equal(broken.error.delivery, 'unknown');
      assert.equal(broken.stats.posts, 1);
      assert.equal(broken.stats.releases, 1);
      assert.throws(() => focusOracle(broken), {
        code: 'ERR_ASSERTION', actual: 'ACTION_UNCONFIRMED', expected: 'KEY_FOCUS_UNAVAILABLE',
      });
    });
    const compoundMutant = await compile('compound-mutant', source => {
      const from = 'fault.inheritRefusal(from: cause)\n            fault.disposition["focusChanged"] = failure.focusChanged\n            fault.disposition["focusRestored"] = failure.focusRestored\n            // Cause health';
      assert.equal(source.split(from).length, 2);
      return source.replace(from, from.replace('fault.inheritRefusal(from: cause)', '/* mutant drops compound origin */'));
    });
    for (const kind of ['direct', 'pointer']) await t.test('GINT18 d compound ' + kind + ' mutant fails the same oracle', async () => {
      const row = await attempt(compoundMutant, 'click', kind);
      assert.equal(row.error?.code, 'AX_UNAVAILABLE'); assert.equal(row.stats.posts, 0);
      assert.deepEqual(row.stats.beliefEvents, [true, false]);
      assert.throws(() => compoundOracle(row), assert.AssertionError);
      t.diagnostic('compound-origin mutant=' + kind + ' oracle=FAIL production=PASS');
    });
  });
