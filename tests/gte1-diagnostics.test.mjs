import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { approvalLogging } from '../plugins/sleight/lib/launch.mjs';
import { refusalDiagnostic, createRefusalDiagnosticBudget } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { decodeRefusalSite, REFUSAL_SITE } from '../plugins/sleight/lib/mac-driver/refusal-site-ids.mjs';
import registry from '../plugins/sleight/lib/mac-driver/refusal-sites.json' with { type: 'json' };
import baseRegistry from './fixtures/refusal-sites-6c465ad1e.json' with { type: 'json' };
import { allocateRefusalSite, censusRefusalSites, firstAllocatedId } from '../scripts/allocate-refusal-site.mjs';
import { readSwiftSources, swiftConstants, javascriptConstants } from '../scripts/refusal-sites.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { diagnoseGlideAX } from '../scripts/diagnose-glide-ax.mjs';

const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
const selfTest = new URL('../scripts/DriverAXSelfTest.swift', import.meta.url);
const selfTestMain = new URL('../scripts/DriverAXSelfTestMain.swift', import.meta.url);
const sites = Object.keys(registry.sites).map(Number);
const site = sites.find(n => registry.sites[n][0] === 'DriverTree.swift');
const record = { event: 'ax-refusal', version: 1, call: 7, operation: 2, kind: 1, site, ax: -25204, attribute: 4 };

test('guarded text stop evidence keeps just its numeric decision basis', () => {
  const stop = { event: 'guarded-text-stop', version: 1, call: 148, basis: 5 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...stop, title: 'private', value: 'private', path: 'private' })), stop);
  for (const basis of [0, 8, 'missing', true]) assert.equal(refusalDiagnostic(JSON.stringify({ ...stop, basis })), undefined);
});

test('Safari setter and text baseline diagnostics keep only bounded evidence', () => {
  for (const [record, invalid] of [
    [{ event: 'safari-value-focus', version: 1, call: 59, phase: 1, original: 1, role: 0, probe: 1 }, { probe: 'field title' }],
    [{ event: 'safari-value-census', version: 1, call: 59, phase: 2, clause: 5, source: 1, target: 4, fieldRelations: 0 }, { source: 0 }],
    [{ event: 'safari-value-census', version: 1, call: 59, phase: 1, clause: 0, source: 0, target: 0, fieldRelations: 1 }, { clause: 5 }],
    [{ event: 'safari-value-census', version: 1, call: 59, phase: 1, clause: 0, source: 0, target: 0, fieldRelations: 2 }, { fieldRelations: 10 }],
    [{ event: 'text-epoch-proof', version: 1, call: 138, route: 1, read: 12, admissionRead: 18, result: 1 }, { read: -1 }],
    [{ event: 'text-belief-focus', version: 1, call: 138, sentinel: 1, sample: 2 }, { sample: 4 }],
  ]) {
    assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...record, title: 'private', value: 'private', path: 'private' })), record);
    assert.equal(refusalDiagnostic(JSON.stringify({ ...record, ...invalid })), undefined);
  }
});

test('GTE1 exact site census covers every throwing constructor and responder step', async () => {
  const sources = readSwiftSources(native);
  assert.deepEqual(censusRefusalSites(sources, registry), registry.sites);
  assert.ok(registry.retired.includes('pointerHitAge'));
  assert.throws(() => censusRefusalSites(sources, { ...registry, relocated: { treeAxUnavailable2: 'DriverGate.swift' } }), /wrong source file for treeAxUnavailable2/);
  assert.equal(sources.get('DriverRefusalSites.swift'), swiftConstants(registry));
  assert.equal(await readFile(new URL('../plugins/sleight/lib/mac-driver/refusal-site-ids.mjs', import.meta.url), 'utf8'),
    javascriptConstants);
  const extra = new Map(sources);
  extra.set('DriverTree.swift', extra.get('DriverTree.swift') + '\nfunc missingSite() throws { throw DriverFault("DRIVER_PROTOCOL") }\n');
  assert.throws(() => censusRefusalSites(extra, registry), /missing named site/);
  extra.set('DriverTree.swift', extra.get('DriverTree.swift').replace('DriverFault("DRIVER_PROTOCOL")',
    'DriverFault("DRIVER_PROTOCOL", site: .treeAxUnavailable2)'));
  assert.throws(() => censusRefusalSites(extra, registry), /reused refusal site/);
  const uncensused = new Map(sources);
  uncensused.set('DriverCrossWindow.swift', sources.get('DriverCrossWindow.swift')
    .replace('site: .crossWindowSecureField', 'site: .unregistered'));
  assert.throws(() => censusRefusalSites(uncensused, registry), /unallocated refusal site unregistered/);
  assert.ok(macDriverSource().includes('#sourceLocation(file: "DriverTree.swift", line: 1)'));
});

test('D34 decodes every BASE id to its original site and a unique named constant', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(registry.sites).filter(([id]) => Number(id) < firstAllocatedId)),
    baseRegistry.sites);
  const decoded = Object.entries(baseRegistry.sites).map(([id, source]) => {
    const site = decodeRefusalSite(Number(id));
    assert.ok(site, `missing BASE id ${id}`);
    assert.equal(REFUSAL_SITE[site.name], Number(id));
    assert.deepEqual([site.file, site.line], source);
    return [id, site.name];
  });
  assert.equal(new Set(decoded.map(([, name]) => name)).size, decoded.length);
  const issued = Object.entries(REFUSAL_SITE).filter(([, id]) => id < firstAllocatedId).sort((a, b) => a[1] - b[1]);
  assert.equal(createHash('sha256').update(JSON.stringify(issued)).digest('hex'),
    '6da1104d169f625d29546f64e98e83cd2635cdc34841a177a37e8789aa7a61e3');
  assert.deepEqual(registry.core, baseRegistry.core);
  assert.equal(decodeRefusalSite('20048'), undefined);
  assert.equal(decodeRefusalSite(999999), undefined);
});

test('D34 blank lines above refusal sites leave the entire census unchanged', () => {
  const sources = readSwiftSources(native);
  const shifted = new Map(sources);
  for (const file of ['DriverTree.swift', 'DriverKeyboard.swift', 'DriverRowEditor.swift']) {
    shifted.set(file, '\n\n\n' + shifted.get(file));
  }
  assert.deepEqual(censusRefusalSites(shifted, registry), censusRefusalSites(sources, registry));
});

test('D34 the allocator appends fresh ids and keeps issued ids and sites', () => {
  const first = allocateRefusalSite(registry, 'DriverTree.swift', 'treeFixtureOne');
  const second = allocateRefusalSite(first, 'DriverTree.swift', 'treeFixtureTwo');
  assert.equal(second.names.treeFixtureTwo, first.names.treeFixtureOne + 1);
  assert.deepEqual(first.sites[first.names.treeFixtureOne], ['DriverTree.swift', null]);
  assert.deepEqual(second.sites[second.names.treeFixtureOne], first.sites[first.names.treeFixtureOne]);
  for (const [name, id] of Object.entries(registry.names)) {
    assert.equal(second.names[name], id);
    assert.deepEqual(second.sites[id], registry.sites[id]);
  }
  assert.throws(() => allocateRefusalSite(second, 'DriverTree.swift', 'treeFixtureOne'), /already allocated/);
  const sources = readSwiftSources(native);
  sources.set('DriverTree.swift', sources.get('DriverTree.swift') +
    '\nfunc addedSite() throws { throw DriverFault("DRIVER_PROTOCOL", site: .treeFixtureOne) }\n');
  assert.throws(() => censusRefusalSites(sources, registry), /unallocated refusal site/);
  assert.deepEqual(censusRefusalSites(sources, first), first.sites);
});

test('GIV1H D16: the 982 refusal IDs from 6edbdad86 keep their original coordinates', () => {
  // The highest original ID in each file, in registry order. New sites may follow those ranges.
  const originalEnds = [20670, 30318, 40444, 50041, 70618, 90090, 100324, 110341, 120670, 140532, 150662,
    160332, 170365, 181903, 200039, 210111, 240128, 250568, 262077, 291214, 300052, 310843, 321747,
    330239, 340918, 350289, 360208, 370097, 381027, 391687, 410301, 420115];
  const ends = new Map(originalEnds.map(id => [Math.floor(id / 10000), id]));
  const original = sites.filter(id => id <= (ends.get(Math.floor(id / 10000)) ?? 0));
  assert.equal(original.length, 982);
  assert.equal(createHash('sha256').update(original.join('\n')).digest('hex'),
    'adacf0b4805a05cd0a4ca3c1bde91fefd5f8308941794ed5208deb706471f517');
});

test('GTE1 numeric allowlist strips injected text and refuses malformed fields', () => {
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...record, title: 'PRIVATE', value: 'PRIVATE', step: 'PRIVATE' })), record);
  for (const patch of [{ site: 'PRIVATE' }, { site: 999999 }, { ax: 'PRIVATE' }, { ax: -99999 },
    { attribute: 34 }, { attribute: true }, { operation: 10 }, { kind: 3 }, { call: 0 }, { version: 2 }, { ax: null }])
    assert.equal(refusalDiagnostic(JSON.stringify({ ...record, ...patch })), undefined);
  assert.equal(refusalDiagnostic('PRIVATE'), undefined);
  const admit = createRefusalDiagnosticBudget();
  for (let i = 0; i < 32; i++) assert.equal(admit(record), true);
  assert.equal(admit(record), false);
  for (let call = 8; call < 135; call++) for (let i = 0; i < 32; i++) assert.equal(admit({ ...record, call }), true);
  assert.equal(admit({ ...record, call: 136 }), false);
  const incarnations = createRefusalDiagnosticBudget(), first = {}, second = {};
  for (let i = 0; i < 32; i++) assert.equal(incarnations(record, first), true);
  assert.equal(incarnations(record, first), false);
  assert.equal(incarnations(record, second), true);
});

test('GSEL1 popup read receipts export only stage, read numbers, counts and proof bits', () => {
  const proof = { event: 'safari-popup-read', version: 1, call: 4, stage: 3, read: 3, firstRead: 2,
    complete: 1, expandedMenus: 2, expandedOpeners: 1, liveProved: 1 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...proof, title: 'PRIVATE', value: 'PRIVATE', path: 'PRIVATE' })), proof);
  for (const change of [{ stage: 0 }, { firstRead: 4 }, { complete: true }, { expandedMenus: 'PRIVATE' }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...proof, ...change })), undefined);
  }
});

test('GSEL2 popup proof diagnostics export bounded codes without AX data', () => {
  const candidates = { event: 'safari-popup-candidates', version: 1, call: 320, before: 113, read: 114,
    beforeChild: 0, afterChild: 0, sameChild: 0, menus: 2, openers: 1 };
  const check = { event: 'safari-popup-check', version: 1, call: 143, read: 44, firstRead: 36, step: 14, result: 2 };
  for (const record of [candidates, check]) {
    assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...record, title: 'PRIVATE', value: 'PRIVATE', path: 'PRIVATE' })), record);
  }
  for (const change of [{ before: 115 }, { sameChild: 'PRIVATE' }, { menus: 10001 }, { afterChild: -1 }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...candidates, ...change })), undefined);
  }
  for (const change of [{ step: 0 }, { result: 3 }, { firstRead: 45 }, { read: 0 }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...check, ...change })), undefined);
  }
});

const fillReadback = { event: 'fill-readback', version: 1, call: 7, grant: 1, samples: [1, 1, 2, 2], verdict: 1 };

test('GFL2 fill readback diagnostics preserve bounded codes and discard private text', () => {
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...fillReadback, title: 'PRIVATE', value: 'PRIVATE', path: 'PRIVATE' })), fillReadback);
  for (const change of [{ call: 0 }, { version: 2 }, { grant: true }, { grant: 0 }, { samples: [] },
    { samples: [1, 1, 2, 2, 2] }, { samples: [1, 'PRIVATE'] }, { samples: [1, 5] }, { verdict: 9 }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...fillReadback, ...change })), undefined);
  }
});

test('GSEL3 candidate action receipts require four bounded census codes', () => {
  const record = { event: 'safari-popup-candidates', version: 1, call: 185, before: 57, read: 58,
    beforeChild: 6, afterChild: 6, sameChild: -1, menus: 2, openers: 1,
    beforeRaw: 3, afterRaw: 3, beforeProjected: 3, afterProjected: 3 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...record, title: 'PRIVATE', actions: ['PRIVATE'] })), record);
  for (const change of [{ beforeRaw: undefined }, { afterRaw: 8 }, { beforeProjected: -1 }, { afterProjected: 'PRIVATE' }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...record, ...change })), undefined);
  }
});

test('GSEL3 retained-map detail belongs only to a failed retained-map check', () => {
  const record = { event: 'safari-popup-check', version: 1, call: 30, read: 6, firstRead: 5, step: 6, result: 1, detail: 3 };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...record, value: 'PRIVATE' })), record);
  for (const change of [{ detail: 0 }, { detail: 10 }, { detail: 'PRIVATE' }, { step: 7 }, { result: 0 }]) {
    assert.equal(refusalDiagnostic(JSON.stringify({ ...record, ...change })), undefined);
  }
});

test('GSEL6 popup links trace admits bounded numeric samples and strips untrusted text', () => {
  const row = { event: 'safari-popup-links', version: 1, call: 4, read: 3, firstRead: 2, stage: 2,
    checkMs: 1613, menu: 20, opener: 13, option: 22, itemCount: 3, menuParent: [-25200, -1, 1614],
    itemParents: [[22, 0, 1, 1615]], links: [
      [-25205, 0, 0, 0, 1616], [0, 2, 1, 1, 1616], [0, 3, 0, 0, 1616], [0, 2, 1, 0, 1616],
    ] };
  assert.deepEqual(refusalDiagnostic(JSON.stringify({ ...row, title: 'PRIVATE', value: 'PRIVATE', path: 'PRIVATE' })), row);
  for (const patch of [
    { stage: 1 }, { itemCount: 0 }, { itemParents: [[22, 0, 1, -1]] }, { menuParent: [-25200, 1, 1614] },
    { menuParent: [-25200, 'PRIVATE', 1614] }, { itemParents: [[22, 0, 1, 1615, 'PRIVATE']] },
    { links: row.links.slice(0, 3) }, { links: [[0, 2, 0, 1, 1616], ...row.links.slice(1)] },
    { links: [[0, 2, 257, 0, 1616], ...row.links.slice(1)] },
  ]) assert.equal(refusalDiagnostic(JSON.stringify({ ...row, ...patch })), undefined);
});

test('GTE1 real client, runtime subscriber and trace writer keep numeric records private after legacy exhaustion', async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gte1-trace-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { trace } = approvalLogging({ size: 0 }, { SLEIGHT_TRACE: root });
  const logs = []; let child;
  const client = createMacDriverClient({ platform: 'darwin', diagnostics: line => logs.push(line), prepare: async () => ({
    status: 'ready', build: 'b'.repeat(64), spawn() {
      child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _, done) {
        const r = JSON.parse(bytes); done();
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: r.protocol, platform: r.platform,
          nonce: r.nonce, id: r.id, ok: true, result: { protocol: r.protocol, apiVersion: 2,
            build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] } }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; }; return child;
    },
  }) });
  const runtime = createOwnRuntime({ driver: client, privateTrace: trace,
    policy: () => ({ allow: true }), permissions: { app() {}, page() {}, sitesLimited: () => false } });
  t.after(() => runtime.close());
  const response = await client.health();
  const legacy = { event: 'keyboard-belief', beliefCleared: true, fakeActiveMs: 1, elapsedMs: 1, guardMs: 0,
    snapshotMs: 0, beliefMs: 0, restoreMs: 0 };
  child.stderr.write((JSON.stringify(legacy) + '\n').repeat(70));
  assert.equal(logs.length, 64);
  const line = JSON.stringify({ ...record, title: 'PRIVATE', value: 'PRIVATE', step: 'PRIVATE' }) + '\n';
  child.stderr.write(line.slice(0, 13)); child.stderr.write(line.slice(13));
  child.stderr.write(JSON.stringify({ ...record, ax: 'PRIVATE' }) + '\n');
  for (let call = 8; call < 78; call++) child.stderr.write(JSON.stringify({ ...record, call }) + '\n');
  child.stderr.write(JSON.stringify({ ...fillReadback, title: 'PRIVATE', value: 'PRIVATE', path: 'PRIVATE' }) + '\n');
  const finder = { event: 'gnat1-compare', version: 1, call: 79, stage: 16, number: 102, attribute: -1, status: 0, expired: false };
  const changed = { ...finder, stage: 15, number: 104 };
  child.stderr.write(JSON.stringify({ ...finder, title: 'PRIVATE' }) + '\n');
  child.stderr.write(JSON.stringify({ ...changed, path: 'PRIVATE', actions: ['PRIVATE'] }) + '\n');
  child.stderr.write(JSON.stringify({ ...changed, attribute: 1 }) + '\n');
  const rows = (await readFile(join(root, `trace-${process.pid}.jsonl`), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 74);
  for (const row of rows) assert.equal(row.direction, 'native-input');
  for (const row of rows.slice(0, -3)) assert.deepEqual(Object.keys(row.msg), Object.keys(record));
  assert.deepEqual(rows.slice(-3).map(row => row.msg), [fillReadback, finder, changed]);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  assert.doesNotMatch(JSON.stringify(response), /ax-refusal|fill-readback|gnat1-compare|native-input|site/);
  assert.equal(logs.length, 64);
});

test('GTE1 self-test and comparison sources have no write or capture route', async t => {
  const files = [selfTest, selfTestMain, new URL('DriverAXComparison.swift', native)];
  const scan = async (sources, copy = readFile) => {
    for (const url of sources) {
      const source = await copy(url, 'utf8');
      assert.doesNotMatch(source, /AXUIElementSetAttributeValue|AXUIElementPerformAction|\.post\(|\.postToPid\(|\.activate\(|CGWindowListCreateImage|SCStream|NSApplication/, url.pathname);
      assert.doesNotMatch(source, /copy\([^\n]*kAXValueAttribute|copy\([^\n]*kAXSelectedTextAttribute/, url.pathname);
    }
  };
  const comparisonWrite = async (url, encoding) => await readFile(url, encoding) +
    (url.pathname.endsWith('/DriverAXComparison.swift') ? '\nAXUIElementPerformAction(inert, inert)\n' : '');
  const oracle = async names => {
    await scan(names);
    await assert.rejects(scan(names, comparisonWrite), assert.AssertionError);
  };
  await oracle(files);
  // Omitting the comparison source would miss the injected write. The same
  // oracle must fail when that file is removed from the scanner's input set.
  await assert.rejects(oracle([selfTest, selfTestMain]), assert.AssertionError);
  t.diagnostic('mutant=omit-ax-comparison-scan control=PASS mutantOracle=FAIL');
  const main = await readFile(selfTestMain, 'utf8');
  assert.match(main, /DriverAXSelfTest\.arguments[\s\S]*DriverAXSelfTest\.run/);
  assert.doesNotMatch(main, /driverRestoreRendererMain|driverMain\(/);
  assert.doesNotMatch(macDriverSource(), /DriverAXSelfTest|--diagnose-(?:ax|word)/);
});

test('GTE1 operator command validates before building and owns only its temporary helper', async () => {
  let builds = 0, sends = 0, bank;
  const options = { prepare: async ({ cacheRoot }) => { builds++; bank = cacheRoot; return { status: 'ready', binary: 'inert' }; },
    run: async (binary, args, options) => {
      sends++; assert.equal(binary, 'inert'); assert.deepEqual(args, ['--diagnose-ax', '42', '7']);
      assert.equal(options.timeout, 10000); assert.equal(options.killSignal, 'SIGKILL'); assert.deepEqual(options.env, {});
      return { stdout: '[[1,0,1],[10,-25204,0]]' };
    } };
  for (const args of [[], ['1', '7'], ['42', '0'], ['42', '7', 'extra'], ['PRIVATE', '7'], ['42', '4294967296']])
    assert.equal((await diagnoseGlideAX(args, options)).code, 64);
  assert.equal(builds, 0); assert.equal(sends, 0);
  assert.deepEqual(await diagnoseGlideAX(['42', '7'], options), { code: 0, rows: [[1,0,1],[10,-25204,0]] });
  await assert.rejects(readFile(join(bank, 'build.json')), { code: 'ENOENT' });
  for (const stdout of ['[[1,"PRIVATE",1]]', '[[1,0,"PRIVATE"]]', '[[1,0,1,"PRIVATE"]]', '[[9999,0,1]]'])
    assert.equal((await diagnoseGlideAX(['42', '7'], { ...options, run: async () => ({ stdout }) })).code, 70);
});

test('GTE1 compiled inert provider records exact failed batch slot and bounds both allowances', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gte1-native-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { name } = decodeRefusalSite(site);
  let source = macDriverSource().replace('\ndriverMain()\n', '\n#sourceLocation()\n' +
    await readFile(selfTest, 'utf8') + `
    let request = try! DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": "test", "id": 1,
        "method": "setValue", "params": [:], "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: "test", previous: 0)
    let runtime = DriverRuntime(core: DriverCore(fixture: [:]), nonce: "test")
    DriverRefusalDiagnostics.begin(3, "setValue")
    let node = DriverNode(fake: ["AXRole": "AXTextField", "AXDescription": ["axError": -25204]], path: "fixture")
    do { _ = try node.attributes(["AXRole", "AXDescription"], request: request, strict: true) } catch {}
    DriverRefusalDiagnostics.begin(7, "setValue")
    do { _ = try node.attributes(["AXRole", "AXDescription"], request: request, strict: true) }
    catch let fault as DriverFault { runtime.reply(request, error: fault, checkClipboard: false) }
    let unregistered = DriverFault("KEY_FOCUS_UNAVAILABLE")
    let named = DriverFault("KEY_FOCUS_UNAVAILABLE", site: .${name})
    let plainJSON = try! JSONSerialization.data(withJSONObject: unregistered.json, options: [.sortedKeys])
    let namedJSON = try! JSONSerialization.data(withJSONObject: named.json, options: [.sortedKeys])
    precondition(namedJSON == plainJSON)
    for call in 8...136 {
        DriverRefusalDiagnostics.begin(call, "pressKey")
        for _ in 0..<40 { runtime.reply(request, error: named, checkClipboard: false) }
    }
    DriverRefusalDiagnostics.end()
    for _ in 0..<56 { driverInputDiagnostic(["event": "legacy-budget-fill"]) }
    driverFlushInputDiagnosticsForFixture()
    driverInputDiagnostic(["event": "guarded-text", "version": 2, "call": 9009, "personInput": 0,
        "receiverChanged": 0, "valueChanged": 1, "selectionChanged": 0, "inputSource": 3, "charactersDelivered": 4])
    driverInputDiagnostic(["event": "guarded-text-stop", "version": 1, "call": 9009, "basis": 4])
    driverInputDiagnostic(["event": "fill-readback", "version": 1, "call": 7, "grant": 1, "samples": [1, 1, 2, 2], "verdict": 1])
    DriverRefusalDiagnostics.begin(9009, "typeText")
    let owner = DriverFocusSnapshot(pid: 123, processStart: "original", window: "window" as CFString)
    let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
        snapshot: { _ in owner }, belief: { _, _ in false }, makeEvent: { _ in { _ in } }, now: { 0 }, pause: { _ in },
        restore: { _, _, _ in fatalError("background target never came forward") }, frontmost: { owner },
        personInputSince: { _ in false }, targetPersonWatch: true))
    let compared = try! focus.restoreAfterAction(focus.providers.owner(1), pid: 42, started: 0, attempted: true, budget: 1)
    precondition(compared.changed && !compared.snapshotFailed && !compared.restored)
    DriverRefusalDiagnostics.end()
    driverFlushInputDiagnosticsForFixture()
    let invalid = [[], ["--diagnose-ax", "1", "1"], ["--diagnose-ax", "42", "0"], ["--diagnose-ax", "42", "3", "extra"]]
    let valid = DriverAXSelfTest.arguments(["--diagnose-ax", "42", "7"]) != nil
    let bad = invalid.allSatisfy { DriverAXSelfTest.arguments($0) == nil }
    print(valid && bad ? "ok" : "failed")
  `);
  if (process.env.GPT1_MUTANT === 'legacy-budget') {
    const before = '"guarded-text", "fill-readback"';
    assert.equal(source.split(before).length, 2);
    source = source.replace(before, '"fill-readback"');
  }
  if (process.env.GREF2A_MUTANT === 'drop-belief-probe') {
    const before = 'trace(["event": "text-belief-focus"';
    assert.ok(source.includes(before), 'GREF2A belief mutation anchor');
    source = source.replace(before, '({ (_: DriverObject) in })(["event": "text-belief-focus"');
  }
  assert.ok(!source.includes('\ndriverMain()\n'));
  const path = join(root, 'fixture.swift'), binary = join(root, 'fixture');
  await writeFile(path, source);
  await promisify(execFile)('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  const out = await promisify(execFile)(binary, [], { timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 4194304 });
  assert.equal(out.stdout.trim().split('\n').at(-1), 'ok');
  const diagnostics = out.stderr.trim().split('\n');
  const legacy = diagnostics.filter(line => JSON.parse(line).event === 'legacy-budget-fill');
  assert.equal(legacy.length, 56, 'legacy budget consumed before text evidence');
  const guarded = diagnostics.filter(line => JSON.parse(line).event === 'guarded-text').map(refusalDiagnostic);
  assert.deepEqual(guarded, [{ event: 'guarded-text', version: 2, call: 9009, personInput: 0,
    receiverChanged: 0, valueChanged: 1, selectionChanged: 0, inputSource: 3, charactersDelivered: 4 }]);
  const decisions = diagnostics.filter(line => JSON.parse(line).event === 'guarded-text-stop').map(refusalDiagnostic);
  assert.deepEqual(decisions, [{ event: 'guarded-text-stop', version: 1, call: 9009, basis: 4 }]);
  const fill = diagnostics.filter(line => JSON.parse(line).event === 'fill-readback').map(refusalDiagnostic);
  assert.deepEqual(fill, [fillReadback]);
  const belief = diagnostics.filter(line => JSON.parse(line).event === 'text-belief-focus').map(refusalDiagnostic);
  assert.deepEqual(belief, [{ event: 'text-belief-focus', version: 1, call: 9009, sentinel: 1, sample: 2 }]);
  const records = diagnostics.filter(line => !['legacy-budget-fill', 'guarded-text', 'guarded-text-stop', 'fill-readback', 'text-belief-focus'].includes(JSON.parse(line).event))
    .map(refusalDiagnostic);
  assert.equal(records.length, 4096); assert.ok(records.every(Boolean));
  assert.equal(records.filter(r => r.call === 3).length, 0, 'caught strict fault cannot fabricate a refusal');
  const raw = records.find(r => r.call === 7 && r.ax === -25204);
  assert.ok(raw); assert.equal(raw.attribute, 4);
  assert.equal(records.filter(r => r.call === 7).length, 1, 'one returned refusal emits one record');
  assert.equal(registry.sites[raw.site][0], 'DriverTree.swift');
  assert.equal(records.filter(r => r.call === 8).length, 32);
  assert.doesNotMatch(out.stderr, /PRIVATE|fixture|AXDescription/);
});
