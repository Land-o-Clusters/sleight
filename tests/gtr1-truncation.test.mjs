import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverReplaySource, recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { nativeReadReceipt, nativeReadSubtrees } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
const parts = ['bind', 'window', 'menu', 'digest', 'keyboard'];
const receipt = { axCalls: 0, axMs: 0, otherCalls: 0,
  ...Object.fromEntries(parts.flatMap(p => [[p + 'Calls', 0], [p + 'Ms', 0]])),
  truncationReason: 'foreign-pid', truncationCounts: { 'foreign-pid': 1 } };
const local = { truncated: true, receipt, incompleteSubtrees: [{ reason: 'foreign-pid', count: 1, rows: [] }] };

test('subtree certificates fail closed for global reasons, malformed rows and mismatched counts', () => {
  assert.deepEqual(nativeReadSubtrees(local), []);
  for (const bad of [
    { ...local, truncated: false }, { ...local, incompleteSubtrees: [] },
    { ...local, incompleteSubtrees: [local.incompleteSubtrees[0], local.incompleteSubtrees[0]] },
    ...[0, -1, 1.5, '1'].map(count => ({ ...local, incompleteSubtrees: [{ reason: 'foreign-pid', count, rows: [] }] })),
    { ...local, receipt: { ...receipt, truncationReason: 'budget', truncationCounts: { budget: 1 } } },
    { ...local, receipt: { ...receipt, truncationCounts: { 'foreign-pid': 2 } } },
    ...['PRIVATE', 'budget'].map(reason => ({ ...local, incompleteSubtrees: [{ reason, count: 1, rows: [] }] })),
    ...[[0], [-1], [1.5], [10000], ['1'], null].map(rows => ({ ...local, incompleteSubtrees: [{ reason: 'foreign-pid', count: 1, rows }] })),
  ]) assert.equal(nativeReadSubtrees(bad), undefined);
});

test('recorded Firefox survey subtree failures bind complete rows through the real native client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gtr1-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    let source = recordSemanticValueWrite(macDriverReplaySource());
    if (process.env.GTR1_BASELINE === '1') {
      const tree = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverTree.swift', import.meta.url), 'utf8');
      const original = execFileSync('/usr/bin/git', ['show', '2fefda814:plugins/sleight/lib/mac-driver/native/DriverTree.swift'],
        { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
      assert.ok(source.includes(tree)); source = source.replace(tree, original);
    }
    // Repeat an existing fake AX object by path. JSON cannot encode a cycle.
    // This seam changes only the fixture constructor, including for the old build.
    const alias = 'path: path + "/\\($0.offset)"';
    assert.ok(source.includes(alias));
    source = source.replace(alias, 'path: $0.element["gtr1Alias"] as? String ?? (path + "/\\($0.offset)")');
    const build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    const harness = await readFile(new URL('./fixtures/glr1s-value.swift', import.meta.url), 'utf8');
    const swift = join(bank, 'fixture.swift'), binary = join(bank, 'fixture');
    stageSwiftFixture(import.meta.url, swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);
    t.diagnostic(`inertBinaryBytes=${(await stat(binary)).size}`);
    // Exact numbered rows, labels, roles, flags, IDs, URL and parent edges:
    // gfx2-live/as3-firefox-survey-p09-G-r1/transcript.jsonl:39.
    // The adapter supplies inert inventory, pid and geometry, not live AX facts.
    // Foreign pid, absent role, repeated object and delay are fault injections. No AXWindowNumber.
    const recorded = recordedFixture(await readFile(new URL('./fixtures/gtr1-firefox-survey-p09.txt', import.meta.url), 'utf8'));
    recorded.apps[0].id = 'org.mozilla.firefox';
    Object.assign(recorded.windows[0], { bundleId: 'org.mozilla.firefox', secureInput: false });
    function find(object, label, role) {
      if ((!role || object.AXRole === role) && (object.AXTitle === label || object.AXDescription === label)) return object;
      for (const child of object.children ?? []) { const found = find(child, label, role); if (found) return found; }
    }
    // This positive control supplies the readable old value that the recorded
    // printout omitted. Its purpose is to exercise the other subtree's fault.
    const reference = find(recorded.trees[7], 'Reference code', 'AXTextField');
    assert.equal(reference.AXRole, 'AXTextField');
    reference.AXValue ??= '';
    const email = find(recorded.trees[7], 'Email');
    assert.equal(email.AXRole, 'AXStaticText');
    // The next sibling is the recorded Email field; fault its containing group.
    function parentOf(root, child) {
      if (root.children?.includes(child)) return root;
      for (const item of root.children ?? []) { const parent = parentOf(item, child); if (parent) return parent; }
    }
    async function withClient(data, run) {
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'setValue', 'personState', 'fixtureStats'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(data) + '\n'); return child;
        } }) });
      try { return await run(client); } finally { await client.close(); }
    }
    async function parent(client) { const inputRegistrar = await prepareMacInputRegistrar(client, build);
      const safety = createMacSafety({ driver: client, inputRegistrar, readReuse: false,
          lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
          approve: () => true, policy: () => ({ allow: true }),
          targetParents: () => [1], ancestry: () => [{ pid: 90, path: '/fixture/host' }],
          permissions: { app() {}, page() {}, sitesLimited: () => false }, diagnostics() {} });
      safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) }); return safety; }
    function deliver(read) {
      const reads = createMacReadState(), snapshot = reads.read(read);
      const display = reads.prepareDisplay([{ type: 'text', text: read.text }], [snapshot], { compact: true });
      assert.equal(display.content[0].text, read.text, 'partial trees stay whole');
      display.commit(); return reads;
    }
    function field(read, label) {
      const match = new RegExp('^\\t*(\\d+) text field \\([^\\n)]*settable[^\\n)]*\\) ' + label + '(?:,|$)', 'm').exec(read.text);
      assert.ok(match, label); return Number(match[1]);
    }
    for (const reason of ['foreign-pid', 'unreadable-node', 'repeated-node']) await t.test(reason, async () => {
      const data = structuredClone(recorded), group = find(data.trees[7], 'Email');
      const bad = parentOf(data.trees[7], parentOf(data.trees[7], group));
      // Explicit fault injection: focus remains in the failed Email branch.
      bad.children.find(row => row.AXRole === 'AXTextField').AXFocused = true;
      if (reason === 'foreign-pid') bad.pid = 43;
      else if (reason === 'unreadable-node') delete bad.AXRole;
      else {
        function pathOf(root, target, path = '7') {
          if (root === target) return path;
          for (const [i, child] of (root.children ?? []).entries()) {
            const found = pathOf(child, target, path + '/' + i); if (found) return found;
          }
        }
        parentOf(data.trees[7], bad).children.push({ ...bad, gtr1Alias: pathOf(data.trees[7], bad) });
      }
      await withClient(data, async client => {
        const safety = await parent(client);
        try {
          await safety.request('getApp', { selector: 'Firefox' });
          const read = await safety.request('getAXState', binding);
          const reads = deliver(read), number = field(read, 'Reference code');
          // This allow assertion fails on 2fefda814 before checking new metadata.
          const params = { ...binding, readId: read.readId, args: [number, 'gtr1'] };
          assert.doesNotThrow(() => assertCurrent(reads, 'setValue', params));
          assert.equal(read.truncated, true);
          assert.equal(read.receipt.truncationReason, reason);
          assert.deepEqual(read.receipt.truncationCounts, { [reason]: 1 });
          assert.deepEqual(nativeReadReceipt(read.receipt).truncationCounts, { [reason]: 1 });
          assert.equal(read.incompleteSubtrees.length, 1);
          const inCell = createMacReadState(), snapshot = inCell.read(read);
          inCell.returnToCell(snapshot, 'local');
          inCell.endCell([{ type: 'text', text: read.text }], [snapshot]);
          assert.doesNotThrow(() => assertCurrent(inCell, 'setValue', { ...binding, readId: read.readId,
            args: [number, 'local'] }, 'local'));
          const personToken = (await client.request('personState', binding)).token;
          assert.equal((await client.request('fixtureStats')).writes, 0);
          if (reason === 'repeated-node') {
            const hidden = field(read, 'Email');
            assert.ok(read.incompleteSubtrees[0].rows.includes(hidden), 'printed row belongs to failed branch');
            const inside = { ...binding, readId: read.readId, args: [hidden, 'blocked'] };
            await assert.rejects(client.request('setValue', { ...inside, personToken }), { code: 'STALE_ELEMENT' });
          }
          const action = { ...binding, readId: read.readId, args: [number, 'outside'] };
          const result = await client.request('setValue', { ...action, personToken });
          assert.equal(result.delivery, 'sent-unverified');
          assert.equal((await client.request('fixtureStats')).writes, 1);
        } finally { await safety.close(); }
      });
    });
    for (const mode of ['direct-child', 'mixed-global-subtree']) await t.test(mode, async () => {
      const data = structuredClone(recorded);
      const group = parentOf(data.trees[7], parentOf(data.trees[7], find(data.trees[7], 'Email')));
      if (mode === 'direct-child') {
        // An additional unreadable top-level object could be a sheet. Its role is unknown.
        const hidden = structuredClone(data.trees[7].children[0]); hidden.children = []; delete hidden.AXRole;
        data.trees[7].children.push(hidden);
      } else delete group.AXRole;
      // Two independent injections: missing role, followed by a depth limit.
      await withClient(data, async client => {
        const safety = await parent(client);
        try {
          await safety.request('getApp', { selector: 'Firefox' });
          const read = await safety.request('getAXState', { ...binding, ...(mode === 'mixed-global-subtree' ? { depth: 10 } : {}) });
          assert.equal(read.truncated, true);
          assert.ok(read.receipt.truncationCounts['unreadable-node'] >= 1);
          assert.ok(read.receipt.truncationCounts[mode === 'direct-child' ? 'walk-error' : 'depth-limit'] >= 1);
          assert.equal(nativeReadSubtrees(read), undefined);
          assert.equal((await client.request('fixtureStats')).writes, 0);
        } finally { await safety.close(); }
      });
    });
    await t.test('budget', async () => {
      const data = structuredClone(recorded);
      // A delayed recorded row consumes the walk slice, including at the last node.
      find(data.trees[7], 'Reference code').delayMs = 80;
      await withClient(data, async client => {
        const safety = await parent(client);
        try {
        await safety.request('getApp', { selector: 'Firefox' });
        const read = await safety.request('getAXState', { ...binding, budgetMs: 40 });
        assert.equal(read.truncated, true); assert.equal(read.receipt.truncationReason, 'budget');
        assert.ok(read.receipt.truncationCounts.budget >= 1);
        assert.equal(nativeReadSubtrees(read), undefined);
        } finally { await safety.close(); }
      });
    });
  });
