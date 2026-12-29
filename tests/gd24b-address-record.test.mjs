import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { spawn, spawnSync } from './helpers/native-launch.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const frame = { x: 0, y: 0, width: 1280, height: 900 };
const fieldFrame = { x: 260, y: 15, width: 490, height: 25 };
const candidateFrame = { x: 260, y: 40, width: 490, height: 86 };
const address = 'https://private.example.test/address';
const initial = 'https://private.example.test/gate';
const reached = 'https://private.example.test/different';
const window = { windowId: '7', pid: 42, processStart: '1.2', app: 'Safari', bundleId: 'com.apple.Safari',
  title: 'private title', bounds: frame, onScreen: true, layer: 0, hidden: false, minimized: false, fullScreen: false };
const rootPath = '7/candidate/0';
const fieldPath = rootPath + '/0/0';
const candidatePath = '7/candidate/1';

function fixture(recorded, { clear = false, fieldID = 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD',
  fieldValue = address, url = fieldValue } = {}) {
  const field = { AXRole: 'AXTextField', AXIdentifier: fieldID, AXValue: fieldValue, AXFocused: true,
    AXChildren: [], AXLinkedUIElements: [candidatePath], frame: fieldFrame, pid: 42 };
  const tree = { AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXWindowNumber: 7, AXMinimized: false, AXFullScreen: false, frame, pid: 42,
    children: [{ AXRole: 'AXToolbar', frame: fieldFrame, pid: 42, children: [field] },
      { AXRole: 'AXWebArea', AXURL: initial, frame, pid: 42 }] };
  const candidates = clear ? [] : [{
    AXRole: recorded.role, AXModal: { axError: -25212 }, AXParent: fieldPath,
    AXTitleUIElement: { axError: -25200 }, AXLinkedUIElements: [fieldPath, 'other-field'],
    AXChildren: [fieldPath], frame: candidateFrame, pid: 42,
  }, { AXRole: 'AXAlert', AXModal: true, frame, pid: 42 }, { AXRole: 'AXWindow', frame, pid: 99 }];
  // D157 (strip1a): input checks the process start against the inventory's app row, so the fixture lists the app.
  return { apps: [{ id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart, useCount: 0 }],
    windows: [{ ...window }], trees: { 7: tree }, axWindows: [tree, ...candidates], url, fieldPath };
}

function completionFixture(recorded, { destination = address, selectedRows = false, linked = true, textShape = {} } = {}) {
  const data = fixture(recorded);
  const tablePath = rootPath + '/0/1/0';
  // Smoke-red AX tree rows 19–29 show this section/group nesting and a
  // selected TopHit cell with no row-level AXSelected. The text is synthetic.
  const text = { AXRole: 'AXStaticText', AXValue: destination, pid: 42, ...textShape };
  const cell = { AXRole: 'AXCell', AXSelected: true, pid: 42, children: [
    { AXRole: 'AXUnknown', pid: 42, children: [text] },
    { AXRole: 'AXUnknown', pid: 42, children: [{ AXRole: 'AXStaticText', AXValue: 'private page label', pid: 42 }] },
  ] };
  const row = { AXRole: 'AXRow', AXTitle: 'private row label', pid: 42, children: [cell] };
  const other = { AXRole: 'AXRow', AXSelected: false, AXURL: 'https://unselected.example.test/', pid: 42 };
  const table = { AXRole: 'AXTable', AXIdentifier: 'CompletionListTableView', pid: 42, children: [
    { AXRole: 'AXList', AXSubrole: 'AXSectionList', pid: 42, children: [
      { AXRole: 'AXGroup', pid: 42, children: [other] },
      { AXRole: 'AXGroup', AXIdentifier: 'TopHit', pid: 42, children: [row] },
    ] },
  ] };
  if (selectedRows) table.AXSelectedRows = [tablePath + '/0/1/0', tablePath + '/0/1/0'];
  data.axWindows[0].children[0].children.push({ AXRole: 'AXScrollArea', pid: 42, children: [table] });
  if (linked) data.axWindows[1].AXChildren = [tablePath];
  return data;
}

test('GD24b private address evidence is paired with the census and the posted key', {
  skip: process.platform !== 'darwin', timeout: 360000,
}, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'gd24b-address-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const recorded = JSON.parse(await readFile(new URL('./fixtures/gd24b-safari-census.jsonl', import.meta.url), 'utf8')).msg;
  let native = macDriverSource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
  const beforeReturn = 'return DriverAddressReturn(call: request.id';
  assert.equal(native.split(beforeReturn).length, 2);
  native = native.replace(beforeReturn, 'gd24bAfterAddressSample?()\n        ' + beforeReturn);
  const fakeValue = '                var raw = fake[name]';
  assert.equal(native.split(fakeValue).length, 2);
  native = native.replace(fakeValue, `                if fake["privateCompletionFixture"] as? Bool == true && name == kAXValueAttribute {
                    gd24PrivateValueReads += 1
                }
${fakeValue}`);
  const build = /^let driverBuild = "([a-f0-9]{64})"/m.exec(native)[1];
  if (process.env.GD24B_MUTANT === 'omit-open-census') {
    const hook = 'defer { recordAddressCensus(roots, bound: bound, request: request) }';
    assert.ok(native.includes(hook));
    native = native.replace(hook, '');
  }
  if (process.env.GD24E_MUTANT === 'omit-completion') {
    const sample = 'if let completionSample = completionSample { row["completion"] = completionSample }';
    assert.ok(native.includes(sample));
    native = native.replace(sample, '');
  }
  if (process.env.GD24F_MUTANT === 'omit-mismatch') {
    const result = 'return same && personStable == true && complete && equal == false';
    assert.ok(native.includes(result));
    native = native.replace(result, 'return false');
  }
  if (process.env.GSFO1_MUTANT === 'omit-completion-geometry') {
    const geometry = 'gap >= 0 && gap <= 16 &&\n            listFrame.minX <= fieldFrame.minX && listFrame.maxX >= fieldFrame.maxX';
    assert.ok(native.includes(geometry));
    native = native.replace(geometry, 'gap.isFinite');
  }
  if (process.env.GSFO1_MUTANT === 'omit-sole-completion') {
    const cardinality = 'if roots.count == 2, role == "AXScrollArea",';
    assert.ok(native.includes(cardinality));
    native = native.replace(cardinality, 'if role == "AXScrollArea",');
  }
  for (const [name, clause, replacement] of [
    ['omit-completion-read-id', 'map.id == readID, map.processStart == processStart,', 'map.processStart == processStart,'],
    ['omit-completion-group', ' && $0.parent?.same(group) == true', ''],
    ['omit-completion-identity', 'node.same(scroll), ', ''],
  ]) if (process.env.GSFO1_MUTANT === name) {
    assert.equal(native.split(clause).length, 2, name);
    native = native.replace(clause, replacement);
  }
  for (const [name, clause, replacement] of [
    ['omit-subtrees-complete', 'map.subtreesComplete, !map.seeded, map.root.same(bound.root)', '!map.seeded, map.root.same(bound.root)'],
    ['allow-seeded', 'map.subtreesComplete, !map.seeded, map.root.same(bound.root)', 'map.subtreesComplete, map.root.same(bound.root)'],
    ['allow-dialog-subrole', '|| $0.subrole == "AXDialog"', ''],
    ['allow-system-dialog-subrole', '|| $0.subrole == "AXSystemDialog"', ''],
    ['omit-live-sheet', 'try sheetAccess(pid, request: request, root: bound.root).sheets(bound.root).isEmpty else { return false }\n        let tables', 'true else { return false }\n        let tables'],
    ['allow-both-census-proofs', 'guard request.params["readId"] == nil, let witness', 'guard let witness'],
    ['forward-own-tab-read-id', 'appModals(params, request: request, safariCompletionReadID: nil)', 'appModals(params, request: request, safariCompletionReadID: driverInteger(params["readId"]))'],
  ]) if (process.env.GSFX1_MUTANT === name) {
    assert.equal(native.split(clause).length, 2, name);
    native = native.replace(clause, replacement);
  }
  const censusStart = native.indexOf('    runtime.register(method: "appModals")');
  const censusEnd = native.indexOf('    runtime.register(method: "resolveElement")', censusStart);
  assert.ok(censusStart > 0 && censusEnd > censusStart);
  const census = native.slice(censusStart, censusEnd);
  const end = native.lastIndexOf('\ndriverMain()');
  assert.ok(end > 0);
  const swift = join(root, 'fixture.swift'), binary = join(root, 'fixture');
  const harness = (await Promise.all([
    readFile(new URL('./fixtures/gwc1-person-clock.swift', import.meta.url), 'utf8'),
    readFile(new URL('./fixtures/replay-drain.swift', import.meta.url), 'utf8'),
    readFile(new URL('./fixtures/gd24b-address-record.swift', import.meta.url), 'utf8'),
  ])).join('\n');
  await writeFile(swift, native.slice(0, end) + '\n' + harness.replace('// Register the production census here.', census));
  const compilation = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
    '-module-cache-path', join(root, 'modules'), swift, '-o', binary], { timeout: 290000, encoding: 'utf8' });
  assert.equal(compilation.status, 0, compilation.stderr);
  let runID = 0;
  async function run(data, { record = true, key = 'Return', intent = false } = {}) {
    const directory = join(root, 'capture-' + (++runID));
    await mkdir(directory, { mode: 0o700 });
    const child = spawnSync(binary, [], { env: { ...process.env, SLEIGHT_GLIDE_RECORD_AX: record ? directory : '' },
      input: JSON.stringify({ ...data, key, intent }) + '\n', timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    const files = (await readdir(directory)).filter(name => name.startsWith('address-ax-'));
    assert.ok(files.length <= 1);
    const path = files[0] && join(directory, files[0]);
    const raw = path ? await readFile(path, 'utf8') : '';
    if (path) assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.doesNotMatch(raw, /private\.example|private (?:title|row label|page label)|unselected\.example|WEB_BROWSER|other-field|TopHit/);
    return { reply: JSON.parse(child.stdout), samples: raw.trim().split('\n').filter(Boolean).map(JSON.parse) };
  }

  // D157 (strip1a) deleted the address field's pre-key admission sample (stage 2), the post-key bound-page
  // comparison (stage 3), the receiver recheck and the destination notice. The recorder keeps its first sample.

  await t.test('D38 posts through the sole recorded Safari completion surface and refuses lookalikes', async t => {
    function completion(mutate = () => {}) {
      const data = completionFixture(recorded);
      // GD24b smoke-red pre-key census: field 18 and scroll area 19 share the
      // toolbar group, the latter owns table 20 and sits 11 points below 18.
      data.allowSafariCompletion = true;
      // The AXWindows entry and the retained tree refer to the same object.
      data.completionPath = rootPath + '/0/1';
      data.axWindows.length = 2;
      const [root, list] = data.axWindows;
      const field = root.children[0].children[0];
      field.frame = { x: 443, y: 51, width: 463, height: 31 };
      list.frame = { x: 334, y: 93, width: 689, height: 116 };
      delete list.AXModal;
      mutate(data, list, field);
      return data;
    }
    const admitted = await run(completion(), { record: false });
    assert.deepEqual(admitted.reply.envelope, { modal: null, windows: 2, safariCompletionList: true });
    assert.deepEqual(admitted.reply.posts, ['keyDown', 'keyUp']);

    const noList = await run(completion(data => { data.axWindows.length = 1; }), { record: false });
    assert.deepEqual(noList.reply.envelope, { modal: null, windows: 1, safariCompletionList: false });
    assert.deepEqual(noList.reply.posts, ['keyDown', 'keyUp']);

    for (const [label, mutate] of [
      ['sheet', data => data.axWindows.push({ AXRole: 'AXSheet', pid: 42 })],
      ['same-PID popover', (_, list) => { list.AXRole = 'AXPopover'; }],
      ['foreign popover', (_, list) => Object.assign(list, { AXRole: 'AXPopover', pid: 99 })],
      ['foreign list', (_, list) => { list.pid = 99; }],
      ['right of the field', (_, list) => { list.frame.x = 1000; }],
      ['above the field', (_, list) => { list.frame.y = 30; }],
      ['well below the field', (_, list) => { list.frame.y = 430; }],
      ['different table', (_, list) => { list.AXChildren = ['unrelated-table']; }],
      ['different census object with the same table', data => { data.completionPath = candidatePath; }],
      ['stale completion read', data => { data.staleCompletionRead = true; }],
      ['completion in another group', (data, list) => {
        const toolbar = data.axWindows[0].children[0];
        const scroll = toolbar.children.pop();
        toolbar.children.push({ AXRole: 'AXGroup', pid: 42, children: [scroll] });
        data.completionPath = rootPath + '/0/1/0';
        list.AXChildren = [data.completionPath + '/0'];
      }],
      ['unfocused address', (_, _list, field) => { field.AXFocused = false; }],
      ['extra standard window', data => data.axWindows.push({ AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', pid: 42 })],
    ]) {
      const { reply } = await run(completion(mutate), { record: false });
      assert.notEqual(reply.envelope.modal, null, label);
      assert.deepEqual(reply.posts, [], label);
    }

    for (const [label, extra] of [
      ['an incomplete subtree census', { incompleteCompletionMap: true }],
      ['a seeded census', { seededCompletionMap: true }],
      ['an AXDialog subrole', { dialogSubrole: 'AXDialog' }],
      ['an AXSystemDialog subrole', { dialogSubrole: 'AXSystemDialog' }],
      ['a sheet that appeared after the tree read', { liveCompletionSheet: true }],
    ]) await t.test('D38 refuses ' + label, async () => {
      const { reply } = await run(completion(data => {
        Object.assign(data, extra);
        if (extra.dialogSubrole) data.axWindows[0].children.push({ AXRole: 'AXGroup', AXSubrole: extra.dialogSubrole, pid: 42 });
      }), { record: false });
      assert.equal(reply.envelope.modal, 'AXScrollArea');
      assert.equal(reply.envelope.windows, 2);
      assert.deepEqual(reply.posts, []);
    });

    await t.test('the native appModals handler refuses competing census proofs', async () => {
      const { reply } = await run(completion(data => { data.ownTabCensus = true; }), { record: false });
      assert.equal(reply.envelope.code, 'INVALID_PARAMS');
      assert.deepEqual(reply.posts, []);
    });

    await t.test('ownTabEnvelope explicitly disables the completion proof', () => {
      const ownTab = native.slice(native.indexOf('func ownTabEnvelope'), native.indexOf('func appModals'));
      assert.match(ownTab, /appModals\(params, request: request, safariCompletionReadID: nil\)/);
    });
  });

  // gsaf1 (owner question Q6, pending): Safari's address dropdown in favorites mode, as recorded 2026-12-08 07:04Z
  // (night/gffx2-dumps run-20261208T070445Z record 22, read 273): scroll area _NS:21 beside the focused address field,
  // holding one StartPageCollectionView list and a scroll bar, no completion table. The labels here are synthetic.
  await t.test('Q6 admits only the favorites dropdown under the focused address field, by D38\'s clauses', async t => {
    function favorites(mutate = () => {}) {
      const data = fixture(recorded);
      const scrollPath = rootPath + '/0/1';
      const list = { AXRole: 'AXList', AXIdentifier: 'StartPageCollectionView', pid: 42, children: [
        { AXRole: 'AXList', AXDescription: 'Suggestions', pid: 42, children: [{ AXRole: 'AXButton', AXDescription: 'private page label', pid: 42 }] },
      ] };
      data.axWindows[0].children[0].children.push({ AXRole: 'AXScrollArea', AXIdentifier: '_NS:21', pid: 42,
        children: [list, { AXRole: 'AXScrollBar', pid: 42 }] });
      Object.assign(data, { allowSafariCompletion: true, completionPath: scrollPath, addressSurface: 'favorites' });
      data.axWindows.length = 2;
      const [root, entry] = data.axWindows;
      const field = root.children[0].children[0];
      field.frame = { x: 443, y: 51, width: 463, height: 31 };
      Object.assign(entry, { frame: { x: 334, y: 93, width: 689, height: 300 }, AXChildren: [scrollPath + '/0', scrollPath + '/1'] });
      delete entry.AXModal;
      mutate(data, entry, field, root.children[0].children[1]);
      return data;
    }
    const admitted = await run(favorites(), { record: false });
    assert.deepEqual(admitted.reply.envelope, { modal: null, windows: 2, safariFavoritesList: true });
    assert.deepEqual(admitted.reply.posts, ['keyDown', 'keyUp']);

    for (const [label, mutate] of [
      ['a completion table in the dropdown', (_, _entry, _field, scroll) => scroll.children.push(
        { AXRole: 'AXTable', AXIdentifier: 'CompletionListTableView', pid: 42 })],
      ['a completion table elsewhere in the read', data => data.axWindows[0].children[0].children.push(
        { AXRole: 'AXTable', AXIdentifier: 'CompletionListTableView', pid: 42 })],
      ['the dropdown in another group', (data, entry) => {
        const toolbar = data.axWindows[0].children[0];
        toolbar.children.push({ AXRole: 'AXGroup', pid: 42, children: [toolbar.children.pop()] });
        data.completionPath = rootPath + '/0/1/0';
        entry.AXChildren = [data.completionPath + '/0', data.completionPath + '/1'];
      }],
      ['another list identifier', (_, _entry, _field, scroll) => { scroll.children[0].AXIdentifier = 'OtherList'; }],
      ['a second list', (data, entry, _field, scroll) => {
        scroll.children.push({ AXRole: 'AXList', AXIdentifier: 'StartPageCollectionView', pid: 42 });
        entry.AXChildren.push(data.completionPath + '/2');
      }],
      ['a button beside the list', (data, entry, _field, scroll) => {
        scroll.children.push({ AXRole: 'AXButton', pid: 42 });
        entry.AXChildren.push(data.completionPath + '/2');
      }],
      ['live children that differ from the read', (_, entry) => { entry.AXChildren = [entry.AXChildren[0]]; }],
      ['a foreign surface', (_, entry) => { entry.pid = 99; }],
      ['a popover role', (_, entry) => { entry.AXRole = 'AXPopover'; }],
      ['right of the field', (_, entry) => { entry.frame.x = 1000; }],
      ['above the field', (_, entry) => { entry.frame.y = 30; }],
      ['well below the field', (_, entry) => { entry.frame.y = 430; }],
      ['an unfocused address field', (_, _entry, field) => { field.AXFocused = false; }],
      ['another census object', data => { data.completionPath = candidatePath; }],
      ['a stale read', data => { data.staleCompletionRead = true; }],
      ['a sheet', data => data.axWindows.push({ AXRole: 'AXSheet', pid: 42 })],
      ['an extra standard window', data => data.axWindows.push({ AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', pid: 42 })],
      ['the D38 census of the same dropdown', data => { delete data.addressSurface; }],
    ]) {
      const { reply } = await run(favorites(mutate), { record: false });
      assert.notEqual(reply.envelope.modal, null, label);
      assert.deepEqual(reply.posts, [], label);
    }

    await t.test('the favorites census never admits D38\'s completion list', async () => {
      const data = completionFixture(recorded);
      Object.assign(data, { allowSafariCompletion: true, completionPath: rootPath + '/0/1', addressSurface: 'favorites' });
      data.axWindows.length = 2;
      const [root, list] = data.axWindows;
      root.children[0].children[0].frame = { x: 443, y: 51, width: 463, height: 31 };
      list.frame = { x: 334, y: 93, width: 689, height: 116 };
      delete list.AXModal;
      const { reply } = await run(data, { record: false });
      assert.equal(reply.envelope.modal, 'AXScrollArea');
      assert.deepEqual(reply.posts, []);
    });

    await t.test('the native handler takes only addressSurface "favorites" with a readId', async () => {
      for (const extra of [{ addressSurface: 'completion' }, { addressSurface: true }, { noCensusReadId: true }]) {
        const { reply } = await run(favorites(data => Object.assign(data, { handlerCensus: true }, extra)), { record: false });
        assert.equal(reply.envelope.code, 'INVALID_PARAMS', JSON.stringify(extra));
        assert.deepEqual(reply.posts, []);
      }
    });
  });

  await t.test('carries each recorder context through the real client and Swift request parser', async t => {
    const directory = join(root, 'wire');
    await mkdir(directory, { mode: 0o700 });
    const client = createMacDriverClient({
      platform: 'darwin', requiredMethods: ['getAXState', 'appModals', 'personState', 'pressKey'],
      prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
        const child = spawn(binary, [], { stdio: 'pipe',
          env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, SLEIGHT_GLIDE_RECORD_AX: directory } });
        child.stdin.write(JSON.stringify({ ...fixture(recorded, { clear: true }) }) + '\n');
        return child;
      } }),
    });
    t.after(() => client.close());
    const binding = { windowId: window.windowId, processStart: window.processStart };
    const { readId } = await client.request('getAXState', binding);
    await assert.rejects(client.request('appModals', binding, { context: { addressRecorder: 'untrusted' } }),
      { code: 'INVALID_PARAMS' });
    for (const addressRecorder of ['open-start', 'open-write']) {
      const answer = await client.request('appModals', binding, { context: { addressRecorder } });
      assert.equal(answer.modal, null);
    }
    const { token: personToken } = await client.request('personState', binding);
    const { delivery } = await client.request('pressKey', { ...binding, readId, personToken, args: ['Return'], read: 'none' },
      { context: { addressRecorder: 'intent-key' } });
    assert.match(delivery, /^sent-(?:un)?verified$/);
    await client.request('getAXState', binding);
    const files = (await readdir(directory)).filter(name => name.startsWith('address-ax-'));
    assert.equal(files.length, 1);
    const rows = (await readFile(join(directory, files[0]), 'utf8')).trimEnd().split('\n').map(JSON.parse);
    assert.deepEqual(rows.map(row => row.stage), [0, 1], 'the intent key must not produce standalone Return samples');
    assert.ok(rows[0].call < rows[1].call && rows.every(row => row.read === readId));
  });

  async function throughClient(data, key, read = 'full', context) {
    const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'pressKey', 'personState'],
      prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
        const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, SLEIGHT_GLIDE_RECORD_AX: '' },
          stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(data) + '\n');
        return child;
      } }) });
    const binding = { windowId: '7', processStart: '1.2' };
    try {
      const before = await client.request('getAXState', binding);
      const { token: personToken } = await client.request('personState', binding);
      const action = await client.request('pressKey', { ...binding, readId: before.readId, args: [key], personToken, read },
        { context });
      const partial = read === 'none' ? await client.request('getAXState', { ...binding, depth: 1 }) : undefined;
      const complete = await client.request('getAXState', binding);
      const again = await client.request('getAXState', binding);
      return { action, partial, complete, again };
    } finally { await client.close(); }
  }

  const mismatchNotice = "The loaded page differs from the field's address before the key.";
  await t.test('recorded matching address Returns keep their receipts through the native client', async () => {
    const replay = (await readFile(new URL('./fixtures/gd24f-safari-return.jsonl', import.meta.url), 'utf8'))
      .trim().split('\n').map(JSON.parse);
    assert.equal(replay.length, 3);
    for (const [index, row] of replay.entries()) {
      assert.ok(row.stage === 3 && row.sameBinding && row.completeRead && row.pagePresent && row.personStable && row.equalsField);
      const data = fixture(recorded, { fieldValue: address + '/' + index });
      const { action, complete } = await throughClient(data, 'Return');
      assert.equal(action.truncated, false);
      assert.equal(action.delivery, 'sent-unverified');
      assert.equal(action.notices?.includes(mismatchNotice) ?? false, false);
      assert.equal(complete.notices?.includes(mismatchNotice) ?? false, false);
    }
  });

});
