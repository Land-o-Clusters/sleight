import { assertCurrent } from './fixtures/legacy-read.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { glf1aDriver } from './helpers/glf1a-cache.mjs';
import { clockedDriver } from './helpers/gate-replay-clock.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';
// Real client and native gate with inert providers. Only the display read
// walks the whole tree. Plain actions can continue without a new read.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from './helpers/native-launch.mjs';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety as productSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { productModule } from './fixtures/runtime-helper-inspection.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { formatMacDriverError, normalizeMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';

const nativeVariants = {
  'clipboard-skip': [['if activation { try DriverKeyboard.refuseClipboardMenu(attrs, layout: element.node.fake == nil ? nil : [:]) }', '']],
};
const parentVariants = {
  'skip-policy': [['const verdict = await runtimePolicy.beforeAction(action, policyContext);', 'const verdict = { args: action.args };']],
};
const mutant = process.env.GLF1A_MUTANT;
if (mutant) assert.ok(nativeVariants[mutant] || parentVariants[mutant], 'known variant');
const only = (...names) => !mutant || names.includes(mutant);
// GLF1C_ONLY=<text> runs only the cases whose name contains it.
const sub = (t, name, fn) => !process.env.GLF1C_ONLY || name.includes(process.env.GLF1C_ONLY) ? t.test(name, fn) : undefined;

const createMacSafety = parentVariants[mutant] ? (await productModule('mac-safety.mjs', source => {
  for (const [before, after] of parentVariants[mutant]) {
    assert.equal(source.split(before).length, 2, 'one anchor: ' + before);
    source = source.replace(before, after);
  }
  return source;
})).createMacSafety : productSafety;

function helperSource() {
  let source = macDriverSource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
  const swaps = [
    // Model the inventory seen when the person wait returns, before an unsent down is retried.
    ['try ticket.request.resumePersonInput()', `try ticket.request.resumePersonInput()
            if case .click = intent, let next = data["afterResume"] as? DriverObject {
                ticket.runtime.core.inventory.fixture = next
                _ = ticket.runtime.core.inventory.state()
            }`],
    ['encoded[ObjectIdentifier(event)] = point', 'encoded[ObjectIdentifier(event)] = point; reviewEncodedX.append(Double(point.x))'],
    // Only a published refusal counts. The watchdog also prepares a
    // deadline envelope for every successful request.
    ['frame.refusal?.recordRefusal()', `if glfDifferential, let failure = frame.refusal {
                fputs("glf-first-site " + String(request.id) + " " + request.method + " " + failure.code + " " + String(failure.diagnosticSite) + "\\n", stderr)
            }
            frame.refusal?.recordRefusal()`],
    ['    let fake: DriverObject?\n', '    let stored: DriverObject?\n    var fake: DriverObject? { glf1aLive(self) }\n'],
    ['init(_ ax: AXUIElement) { self.ax = ax; fake = nil; path = "" }', 'init(_ ax: AXUIElement) { self.ax = ax; stored = nil; path = "" }'],
    ['init(fake: DriverObject, path: String) { self.fake = fake; self.path = path; ax = nil }', 'init(fake: DriverObject, path: String) { self.stored = fake; self.path = path; ax = nil }'],
    // A retained-map search can compare every row for each ancestor. Check fixture identity
    // from the stored handles, like the keys below, unless a mid-walk swap is armed.
    ['return fake != nil && other.fake != nil && path == other.path &&',
      'return (glf1cSwapPath == nil ? stored != nil && other.stored != nil : fake != nil && other.fake != nil) && path == other.path &&'],
    ['(fake?["key"] as? String) == (other.fake?["key"] as? String)', '(stored?["key"] as? String) == (other.stored?["key"] as? String)'],
    ['hasher.combine(node.fake?["key"] as? String)', 'hasher.combine(node.stored?["key"] as? String)'],
    // Every recorded AX boundary operation counts once, as a live app would see it.
    ['        let key = current ?? "other"\n        calls[key, default: 0] += 1;', '        glf1aAXCalls += 1\n        let key = current ?? "other"\n        calls[key, default: 0] += 1;'],
    ['        if let fake = fake {\n            // Only --fixture reaches this provider.', '        if let fake = fake {\n            if fake["glf1aDead"] != nil { throw DriverFault("STALE_ELEMENT") }\n            // Only --fixture reaches this provider.'],
    ['let children = fake["children"] as? [DriverObject] ?? []\n            return (children.prefix(limit)', 'if fake["glf1aDead"] != nil { throw DriverFault("STALE_ELEMENT") }\n            let children = fake["children"] as? [DriverObject] ?? []\n            return (children.prefix(limit)'],
    ['if let frame = fake?["frame"] as? DriverObject {', 'if fake?["glf1aDead"] != nil { throw DriverFault("STALE_ELEMENT") }\n        if let frame = fake?["frame"] as? DriverObject {'],
  ];
  const variant = nativeVariants[mutant] ?? [];
  for (const [before, after] of [...swaps, ...variant]) {
    assert.equal(source.split(before).length, 2, 'one anchor: ' + before.slice(0, 80)); source = source.replace(before, after);
  }
  const live = `
let glfDifferential = CommandLine.arguments.contains("--differential")
if !glfDifferential { GateReplayClock.useHostTime() }
var glfStall = 0
func glf1aLive(_ node: DriverNode) -> DriverObject? {
    guard let stored = node.stored else { return nil }
    if glfStall != 0 {
        let ms = glfStall; glfStall = 0
        GateReplayClock.stall(ms)
        GateReplayClock.wait(0.001)
    }
    if let path = glf1cSwapPath, node.path == path, let next = glf1cSwapFixture {
        glf1cSwapPath = nil; glf1cSwapFixture = nil; core.inventory.fixture = next; _ = core.inventory.state()
    }
    guard var current = glf1aObject(node.path) else { return stored }
    guard current["key"] as? String == stored["key"] as? String else { return ["glf1aDead": true] }
    // probeSheetsClear wraps an absent slot in a sampled node to model
    // AXAttributeUnsupported. Preserve that status through live resolution.
    if current["AXSheets"] == nil, let status = stored["AXSheets"] as? DriverObject,
       driverInteger(status["axError"]) == Int(AXError.attributeUnsupported.rawValue) {
        current["AXSheets"] = status
    }
    return current
}
`;
  const fixture = readFileSync(new URL('./fixtures/glf1a-binding.swift', import.meta.url), 'utf8');
  return clockedDriver(source.slice(0, source.lastIndexOf('\ndriverMain()'))) + live +
    replaceOnce(replaceOnce(fixture, 'return ["presses": glf1aPresses', 'return ["pendingStall": glfStall, "presses": glf1aPresses'),
      'if let advance = params["clock"]', `if let ms = params["hostMs"] as? Int { glfStall = ms }
    if let advance = params["clock"]`);
}
// Share the driver across runs. Keep each run's fixture JSON in its own temp folder.
function compiled() {
  const source = helperSource(), temp = realpathSync(tmpdir());
  const run = trackTemp(mkdtempSync(join(temp, 'sleight-glf1a-')));
  const { binary, release } = glf1aDriver(join(temp, 'glf1c'), run, source, (_, output) => {
    const path = join(run, 'driver.swift'); writeFileSync(path, source);
    const result = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(run, 'modules'), path, '-o', output],
      { timeout: 300000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 20 });
    assert.equal(result.status, 0, result.stderr);
  });
  return { binary, release, root: run, build: macDriverBuildInfo(source).build };
}

const frame = { x: 0, y: 0, width: 400, height: 300 };
const at = (x, y = 10) => ({ x, y, width: 20, height: 20 });
const button = (title, x, extra = {}) => ({ AXRole: 'AXButton', AXTitle: title, AXIdentifier: title, AXEnabled: true,
  actions: ['AXPress'], pid: 42, frame: at(x), ...extra });
const group = (id, children, extra = {}) => ({ AXRole: 'AXGroup', AXIdentifier: id, pid: 42, frame, children, ...extra });
const window8 = { windowId: '8', pid: 42, processStart: '1.2', bundleId: 'test.fixture', app: 'Fixture', title: 'Other',
  bounds: { x: 500, y: 0, width: 200, height: 200 }, onScreen: true, layer: 0, hidden: false };
function base({ pad = ['One', 'Two', 'Three'] } = {}) {
  return {
    apps: [{ id: 'test.fixture', name: 'Fixture', pid: 42, processStart: '1.2' }],
    windows: [{ windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.fixture', app: 'Fixture', title: 'Draft', bounds: frame,
      onScreen: true, layer: 0, hidden: false }],
    // An empty AXSheets list: this fixture's live nodes come from the tree, so the gate's sheet read needs the list.
    trees: { 7: { AXRole: 'AXWindow', AXTitle: 'Draft', AXMinimized: false, AXFullScreen: false, AXSheets: [], pid: 42, frame, children: [
      group('Pad', pad.map((title, i) => typeof title === 'string' ? button(title, 10 + 30 * i) : title)),
      { AXRole: 'AXTextField', AXTitle: 'Amount', AXValue: '10', AXEnabled: true, pid: 42, frame: at(10, 60) },
      group('Archive', [button('Other', 10, { actions: ['AXPress', 'AXShowMenu'], actionDescriptions: { AXShowMenu: 'show menu' } }), button('Spare', 40)]),
    ] }, 8: { AXRole: 'AXWindow', AXTitle: 'Other', AXMinimized: false, AXFullScreen: false, pid: 42, frame: window8.bounds, children: [] } },
    menu: { AXRole: 'AXMenuBar', pid: 42, frame, children: ['Fixture', 'View'].map(title => ({ AXRole: 'AXMenuBarItem', AXTitle: title,
      AXEnabled: true, AXSelected: false, pid: 42, frame, children: [{ AXRole: 'AXMenu', AXExpanded: false, pid: 42, frame,
        children: [{ AXRole: 'AXMenuItem', AXTitle: title + ' item', AXEnabled: true, pid: 42, frame }] }] })) },
  };
}
const change = (fixture, edit) => { const next = structuredClone(fixture); edit(next); return next; };
const pad = fixture => fixture.trees[7].children[0];

let helper;
after(() => helper?.release?.());
async function stack(t, fixture, options = {}) {
  const { now, approvalScope, lease, policy, selector = 'Fixture' } = options, bind = Object.hasOwn(options, 'bind') ? options.bind : true;
  helper ??= compiled();
  const dataPath = join(helper.root, `fixture-${process.pid}-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(dataPath, JSON.stringify(fixture));
  const client = createMacDriverClient({ platform: 'darwin',
    requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'inputGateState', 'personState', 'click', 'fixtureSwap', 'fixtureStats'],
    prepare: async () => ({ status: 'ready', build: helper.build,
      spawn: ({ nonce }) => {
        const child = spawn(helper.binary, options.differential ? [dataPath, '--differential'] : [dataPath],
          { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        if (options.differential) {
          let pending = '';
          child.stderr.on('data', bytes => {
            const lines = (pending + bytes).split('\n');
            pending = lines.pop();
            for (const line of lines) if (line.startsWith('glf-first-site ')) t.diagnostic(line);
          });
        }
        return child;
      } }) });
  const driver = options.onClick ? Object.create(client, { request: { value(method, params, context) {
    if (method === 'click') options.onClick(structuredClone(params));
    return client.request(method, params, context);
  } } }) : client;
  t.after(() => driver.close());
  const h = { driver, late: undefined, cells: 0, texts: [], forbid: false };
  const safety = createMacSafety({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, helper.build), approvalScope, bind,
    lease: lease ?? { acquire: () => 'lease', renew() {}, release() {}, close() {} }, ...now ? { now } : {},
    approve: () => true, policy: policy ?? (() => h.forbid ? { allow: false, code: 'FORBIDDEN_TARGET', message: 'no' } : { allow: true }),
    targetParents: () => [1], ancestry: () => [{ pid: 999, path: '/fixture/host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  t.after(() => safety.close());
  h.pause = undefined; h.decline = undefined;
  safety.setPolicy({ checkPause() { if (h.pause) throw Object.assign(Error('PAUSED'), { code: 'PAUSED' }); },
    menuReadRequests: () => options.menuRequests ?? [],
    beforeAction: async ({ args, personToken }) => {
      if (h.late) { const late = h.late; h.late = undefined; await late(); }
      if (h.decline) throw Object.assign(Error('POLICY_REFUSED'), { code: 'POLICY_REFUSED' });
      return { args, personToken };
    } });
  const reads = createMacReadState();
  const first = await safety.request('getApp', { selector });
  reads.endCell([{ type: 'text', text: first.text }], [reads.read(first)]);
  h.readId = first.readId;
  h.context = cell => ({ cell, observe: result => { if (typeof result?.text === 'string') h.texts.push(result.text); return reads.read(result); },
    beforeRequest: (method, params) => assertCurrent(reads, method, params, cell), fullTree: params => reads.fullTree(params) });
  h.cell = 'c0'; h.reads = reads; h.safety = safety;
  h.stats = () => driver.request('fixtureStats', {});
  h.swap = params => driver.request('fixtureSwap', { args: [params] });
  h.click = async (target, { cell = h.cell, options } = {}) => {
    try {
      const result = await safety.request('click', { windowId: '7', processStart: '1.2', readId: h.readId, args: options ? [target, options] : [target] }, h.context(cell));
      h.readId = result.readId; return result;
    } catch (error) { if (Number.isSafeInteger(error.readId)) h.readId = error.readId; throw error; }
  };
  h.verifyWindow = () => driver.request('verifyWindowIdentity', { windowId: '7', processStart: '1.2' });
  // The relay's cell end: a delivered post read, as the engine path takes.
  h.endCell = async () => {
    const read = await safety.request('getAXState', { windowId: '7', processStart: '1.2' }, h.context(h.cell));
    reads.endCell([{ type: 'text', text: read.text }], [reads.read(read)]);
    h.readId = read.readId; h.cell = 'c' + ++h.cells; return read;
  };
  // A fresh turn: no record, no stale count, a new delivered tree.
  h.newTurn = async () => {
    await safety.endTurn(); reads.endTurn();
    const next = await safety.request('getApp', { selector });
    reads.endCell([{ type: 'text', text: next.text }], [reads.read(next)]); h.readId = next.readId; h.cell = 'c' + ++h.cells;
  };
  h.base = await h.stats();
  return h;
}
const delta = async (h, since) => { const now = await h.stats(); return { reads: now.reads - since.reads, presses: now.presses - since.presses, axCalls: now.axCalls }; };
const pressed = result => assert.equal(result.semanticPress, true, JSON.stringify(result));
const rejects = async (promise, code) => { const error = await promise.then(() => assert.fail('expected ' + code), error => error); assert.equal(error.code, code, error.stack); return error; };

test('numbered sibling button prefers the pointer only for its own visible hit', { skip: process.platform !== 'darwin' }, async t => {
  const visible = await stack(t, { ...base(), hitPath: '7/0/0' });
  // The fixture pointer refuses in prepare. No AX retry is permitted.
  await rejects(visible.click(2), 'ACTION_UNSUPPORTED');
  assert.equal((await visible.stats()).presses, 0);
  const covered = await stack(t, { ...base(), hitPath: '7/0/1' });
  pressed(await covered.click(2));
});

test('numbered pointer at the gate after button selection', { skip: process.platform !== 'darwin' }, async t => {
  const one = '7/0/0';
  const probe = async (t, second, edit, initial = base()) => {
    const h = await stack(t, { ...initial, reviewHits: [one, second], ...(edit && { afterFirstHit: change(initial, edit) }) });
    const result = await h.click(2).catch(e => ({ code: e.code, delivery: e.delivery }));
    const { presses, reviewHits, events, encodedX } = await h.stats();
    t.diagnostic(JSON.stringify({ code: result.code, delivery: result.delivery, presses, reviewHits, events, encodedX }));
    assert.equal(presses, 0);
    assert.equal(reviewHits.length, 2);
    return { events, encodedX, reviewHits, code: result.code };
  };
  await t.test('same object receives exactly one pair', async t => {
    const r = await probe(t, one);
    assert.equal(r.events.length, 2);
    assert.deepEqual(r.encodedX, [20, 20]);
  });
  await t.test('same-frame sibling at second hit stops the click', async t => {
    const r = await probe(t, '7/0/1', undefined, base({ pad: [button('One', 10), button('Two', 10)] }));
    assert.deepEqual(r.events, []);
  });
  await t.test('lost hit stops the click', async t => {
    assert.deepEqual((await probe(t, '')).events, []);
  });
  await t.test('failed first hit and unconfirmed AXPress never send a pointer', async t => {
    const h = await stack(t, { ...base({ pad: [button('One', 10, { failEffect: true }), button('Two', 40)] }), reviewHits: [''] });
    await rejects(h.click(2), 'ACTION_UNCONFIRMED');
    const stats = await h.stats();
    assert.equal(stats.presses, 1);
    assert.deepEqual(stats.events, []);
  });
  for (const [phase, code, hits] of [['afterFirstHit', 'STALE_ELEMENT', 1], ['afterResume', 'TARGET_CHANGED', 2]]) {
    await t.test(`replacement at the same path stops the click (${phase})`, async t => {
      const f = base();
      const h = await stack(t, { ...f, reviewHits: [one, one], [phase]: change(f, data => { pad(data).children[0].key = 'new'; }) });
      const error = await rejects(h.click(2), code);
      assert.equal(error.delivery, 'not-sent');
      const stats = await h.stats();
      assert.equal(stats.reviewHits.length, hits);
      assert.equal(stats.presses, 0);
      assert.deepEqual(stats.events, []);
    });
  }
  await t.test('a move by one button must not encode the adjacent local point', async t => {
    const r = await probe(t, one, f => {
      f.windows[0].bounds.x = 30;
      f.trees[7].frame.x = 30;
      for (const b of pad(f).children) b.frame.x += 30;
    });
    assert.equal(r.code, 'TARGET_CHANGED');
    assert.deepEqual(r.events, []);
  });
  await t.test('left edge moves during the final hit on a stationary right-aligned button', async t => {
    const f = base({ pad: [button('One', 310), button('Two', 340)] });
    const afterSecondHit = change(f, data => {
      const bounds = { ...frame, x: 30, width: 370 };
      data.windows[0].bounds = data.trees[7].frame = pad(data).frame = bounds;
    });
    const h = await stack(t, { ...f, reviewHits: [one, one], afterSecondHit });
    const error = await rejects(h.click(2), 'TARGET_CHANGED');
    assert.equal(error.delivery, 'not-sent');
    const stats = await h.stats();
    assert.deepEqual(stats.reviewHits, [[320, 20], [320, 20]]);
    assert.equal(stats.presses, 0);
    assert.deepEqual(stats.events, []);
  });
  await t.test('fractional bounds rounding keeps the plan', async t => {
    const r = await probe(t, one, f => { f.windows[0].bounds.x += 0.5; f.windows[0].bounds.height -= 0.5; });
    assert.equal(r.events.length, 2);
  });
  await t.test('a new read on another display after a move and resize plans from the current origin', async t => {
    const f = base();
    f.spaceRevision = 9;
    f.windows[0].bounds = { ...frame, x: -600, width: 500 };
    f.trees[7].frame = f.windows[0].bounds;
    pad(f).frame = f.windows[0].bounds;
    for (const b of pad(f).children) b.frame.x -= 600;
    const r = await probe(t, one, undefined, f);
    assert.deepEqual(r.encodedX, [20, 20]);
    assert.equal(r.events.length, 2);
  });
  await t.test('a secure ancestor at gate resume stops the unsent down', async t => {
    const f = base();
    const h = await stack(t, { ...f, reviewHits: [one, one], afterResume: change(f, data => { pad(data).AXSubrole = 'AXSecureTextField'; }) });
    await rejects(h.click(2), 'SECURE_FIELD');
    const result = await h.stats();
    assert.deepEqual(result.events, []);
    assert.equal(result.presses, 0);
  });
  await t.test('parent becomes secure after eligibility', async t => {
    assert.deepEqual((await probe(t, one, f => { pad(f).AXSubrole = 'AXSecureTextField'; })).events, []);
  });
});

async function parentBoundClick(t, settleLimitMs = 1500) {
  // GLF1C's recorded Calculator tree, also used by case 25 below. Roles,
  // identifiers, labels and ancestry come from gls4-calculator-basic.txt.
  // The existing adapter normalizes process/window ids and inert geometry;
  // AXPress supplies the button action omitted by the engine's text format.
  const fixture = recordedFixture(readFileSync(new URL('./fixtures/gls4-calculator-basic.txt', import.meta.url), 'utf8'));
  Object.assign(fixture.windows[0], { bundleId: 'test.recorded', title: 'Calculator' });
  const walk = node => {
    if (node.AXRole === 'AXButton' && !node.AXSubrole) node.actions.unshift('AXPress');
    node.children.forEach(walk);
  };
  walk(fixture.trees[7]);
  let sent;
  const h = await stack(t, fixture, { selector: 'Calculator', onClick: params => { sent = params; } });
  const context = h.context;
  h.context = cell => ({ ...context(cell), settleLimitMs });
  h.result = await h.click({ id: 'Three' });
  h.sent = sent;
  return h;
}

test('GBP1 the gated click accepts the complete parent click envelope', { skip: process.platform !== 'darwin' }, async t => {
  const h = await parentBoundClick(t);
  assert.equal(h.result.semanticPress, true);
  assert.equal(h.result.delivery, 'sent-unverified');
  assert.equal(h.sent.settleCapMs, 1500);
  assert.ok(Number.isSafeInteger(h.sent.readId));
  assert.equal((await delta(h, h.base)).presses, 1);
});

test('GLR1B recorded Firefox bound press accepts the parent settle cap through the real registrar', { skip: process.platform !== 'darwin' }, async t => {
  // gint11c-fresh-e5/firefox-haiku-size-guide-G-r1/transcript.jsonl,
  // call 18's delivered tree, and calls 16/17/19's numeric/label click shapes.
  // The transcript records the public call, not the private helper envelope.
  // mac-safety adds bound and the cell's settle cap (clamped to 1500).
  // recordedFixture supplies inert geometry and normalized process/window ids;
  // no AXWindowNumber or other unrecorded window attribute is added.
  const fixture = recordedFixture(readFileSync(new URL('./fixtures/glr1b-firefox-size-guide.txt', import.meta.url), 'utf8'));
  Object.assign(fixture.windows[0], { bundleId: 'test.recorded', title: fixture.trees[7].AXTitle });
  let serial = 0;
  const walk = node => {
    node.key = 'recorded-' + serial++;
    if (node.AXRole === 'AXButton' && !node.AXSubrole) node.actions.unshift('AXPress');
    node.children.forEach(walk);
  };
  walk(fixture.trees[7]); if (fixture.menu) walk(fixture.menu);
  // rd1 (d41f5fdc9) prints no text row that repeats its heading or control, so the button is 46 (was 50).
  for (const target of [46, { label: 'Size guide' }]) {
    const h = await stack(t, fixture, { selector: 'Firefox' });
    const read = await h.driver.request('getAXState', { windowId: '7', processStart: '1.2', bindWitness: true });
    assert.match(read.text, /\n\t*46 button Size guide/);
    const person = await h.driver.request('personState', { windowId: '7', processStart: '1.2' });
    const params = { windowId: '7', processStart: '1.2', readId: read.readId,
      args: [46], bound: 46, personToken: person.token, read: 'none', settleCapMs: 1500 };
    // This recorded button has no sibling button. Its proof must fall back to
    // ordinary pointer dispatch, which this harness deliberately refuses.
    await assert.rejects(h.driver.request('click', { ...params, args: [target] }),
      { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent' });
    assert.equal((await h.stats()).presses, 0, 'the sibling eligibility rule still applies');
  }
});

test('GLR1B gated presses retain validated parent fields and reject malformed fields', { skip: process.platform !== 'darwin' }, async t => {
  const h = await stack(t, base());
  const context = h.context;
  h.context = cell => ({ ...context(cell), settleLimitMs: 1500 });
  const result = await h.click({ id: 'One' });
  pressed(result); assert.equal(result.delivery, 'sent-unverified');
  const read = await h.driver.request('getAXState', { windowId: '7', processStart: '1.2', bindWitness: true });
  const person = await h.driver.request('personState', { windowId: '7', processStart: '1.2' });
  const params = { windowId: '7', processStart: '1.2', readId: read.readId, args: [2], bound: 2, personToken: person.token };
  for (const settleCapMs of [0, 1, 1500]) {
    const press = await h.driver.request('click', { ...params, settleCapMs, read: 'none' });
    pressed(press); assert.equal(press.delivery, 'sent-unverified');
  }
  for (const extra of [
    ...[-1, 5001, 1.5, true, '1500', null, {}, []].map(settleCapMs => ({ settleCapMs })),
    { read: 'partial' }, { allowLocked: 'yes' }, { unknownKey: 'private-value' },
  ]) {
    await rejects(h.driver.request('click', { ...params, settleCapMs: 1500, ...extra }), 'INVALID_PARAMS');
  }
  assert.equal((await h.stats()).presses, 4, 'invalid requests sent no semantic input');
});

test('GLF1A and GLF1C cases through the real client, parent and helper', { skip: process.platform !== 'darwin', timeout: 1800000 }, async t => {
  if (!mutant) await sub(t, '8 money and destructive labels reach the normal policy and gated press', async t => {
    for (const title of ['Add $5', 'Delete']) {
      const h = await stack(t, base({ pad: ['One', { ...button(title, 40), AXIdentifier: 'Target' }, 'Three'] }));
      const before = await h.stats();
      for (let i = 0; i < 2; i++) {
        const result = await h.click({ id: 'Target' });
        pressed(result);
      }
      assert.equal((await delta(h, before)).presses, 2);
    }
  });
  if (!mutant) await sub(t, '10 the target or an ancestor turns secure after the read: no press', async t => {
    for (const [name, edit] of [
      ['target', f => { pad(f).children[1].AXRole = 'AXSecureTextField'; }],
      ['ancestor', f => { pad(f).AXRole = 'AXSecureTextField'; }],
    ]) {
      const h = await stack(t, base());
      await h.click({ id: 'One' });
      const before = await h.stats();
      h.late = () => h.swap({ fixture: change(base(), edit) });
      const result = await h.click({ id: 'Two' }).catch(error => error);
      assert.equal((await delta(h, before)).presses, 0, name);
      assert.ok(['STALE_ELEMENT', 'SECURE_FIELD', 'TARGET_CHANGED', 'ACTION_UNSUPPORTED'].includes(result.code), name + ': ' + JSON.stringify(result));
      assert.equal(result.delivery, 'not-sent', name);
    }
  });
  if (!mutant) await sub(t, 'review 5: a secure field elsewhere in the window never binds, and its label and value are never read', async t => {
    const withSecret = base(); withSecret.trees[7].children.push({ AXRole: 'AXSecureTextField', AXTitle: 'Password', AXValue: 'hunter2', pid: 42, frame: at(10, 90),
      forbidReads: ['AXTitle', 'AXValue', 'AXDescription', 'AXIdentifier', 'AXHelp', 'AXPlaceholderValue', 'AXSelectedText'] });
    const h = await stack(t, withSecret);
    for (const id of ['One', 'Two', 'Three']) {
      const result = await h.click({ id });
      pressed(result);
      assert.equal(result.delivery, 'sent-unverified');
    }
    h.texts.push((await h.endCell()).text);
    assert.doesNotMatch(h.texts.join('\n'), /hunter2|Password/);
    assert.match(h.texts.at(-1), /secure text field <redacted>/);
  });
  if (!mutant) await sub(t, '12 a relaunch refuses window verification', async t => {
    for (const pid of [42, 43]) {
      const h = await stack(t, base());
      await h.click({ id: 'One' });
      await h.swap({ fixture: change(base(), f => {
        Object.assign(f.windows[0], { pid, processStart: '9.9' });
        Object.assign(f.apps[0], { pid, processStart: '9.9' });
      }) });
      await assert.rejects(h.verifyWindow(), { code: 'IDENTITY_CHANGED' });
    }
  });
  if (!mutant) await sub(t, 'person input between presses allows one more press after quiet', async t => {
    const h = await stack(t, base());
    await h.click({ id: 'One' });
    await h.swap({ counter: 1 });
    const between = await h.stats();
    const resumed = await h.click({ id: 'Two' });
    pressed(resumed);
    assert.ok(resumed.waitedForPersonMs >= 500, JSON.stringify(resumed));
    assert.equal((await delta(h, between)).presses, 1);
  });
  if (only('skip-policy')) await sub(t, '22 a new cell, a turn end, Pause and a declining policy keep today\'s checks', async t => {
    const h = await stack(t, base());
    await h.click({ id: 'One' });
    await h.endCell();
    pressed(await h.click({ id: 'Two' }, { cell: 'c9' }));
    const turn = await stack(t, base());
    await turn.click({ id: 'One' });
    await turn.newTurn();
    pressed(await turn.click({ id: 'Two' }));
    const paused = await stack(t, base());
    await paused.click({ id: 'One' });
    paused.pause = true;
    await rejects(paused.click({ id: 'Two' }), 'PAUSED');
    const declined = await stack(t, base());
    await declined.click({ id: 'One' });
    const before = await declined.stats();
    declined.decline = true;
    await rejects(declined.click({ id: 'Two' }), 'POLICY_REFUSED');
    assert.equal((await delta(declined, before)).presses, 0);
  });
  if (only('clipboard-skip')) await sub(t, '23 a Copy target is refused by CB1, bound or not', async t => {
    const copy = { ...button('Copy', 40), AXIdentifier: 'Two' };
    const h = await stack(t, base({ pad: ['One', copy, 'Three'] }));
    await h.click({ id: 'One' });
    const before = await h.stats();
    await rejects(h.click({ id: 'Two' }), 'ACTION_UNSUPPORTED');
    const relabel = await stack(t, base());
    await relabel.click({ id: 'One' });
    await relabel.swap({ fixture: base({ pad: ['One', copy, 'Three'] }) });
    await rejects(relabel.click({ id: 'Two' }), 'ACTION_UNSUPPORTED');
    assert.equal((await delta(h, before)).presses, 0);
  });
});
