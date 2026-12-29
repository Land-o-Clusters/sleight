import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { createCua, TRUNCATED_READ_NOTICE } from '../plugins/sleight/lib/repl/cua.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';

test('pace of native rows', { skip: process.platform !== 'darwin' }, async t => {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-rows21b-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'sample.swift'), bin = join(root, 'sample');
  const source = macDriverSource().replace(/\ndriverMain\(\)\s*$/, '\n')
    .replace('var rowNotes = "", whole =', 'walkCount += 1\n        var rowNotes = "", whole =');
  const anchor = 'var result = fake.filter { names.contains($0.key) }';
  assert.equal(source.split(anchor).length, 2);
  writeFileSync(file, source.replace(anchor, anchor + '\n            if names == ["AXRows", "AXVisibleRows"] { probes += 1 }' +
    '\n            if probes == 2 && fake["staleDuringCut"] as? Bool == true { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement) }') +
    readFileSync(new URL('./fixtures/rows21b.swift', import.meta.url), 'utf8'));
  const build = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), file, '-o', bin],
    { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assert.equal(build.status, 0, build.stderr);
  const result = JSON.parse(execFileSync(bin, { encoding: 'utf8', timeout: 25000, killSignal: 'SIGKILL' }));
  const { ordinary, fast, slow, moved, column, bad, web, sheet } = result;
  await t.test('every read includes exactly one address vector', () => {
    assert.deepEqual([ordinary, fast, slow, moved].map(r => r.vectors), [1, 1, 1, 1]);
    assert.deepEqual(ordinary.keys, fast.keys);
    assert.equal(slow.keys[3], fast.keys[43]);
    assert.equal(slow.keys.at(-1), fast.keys.at(-1));
    for (const read of [result.secureControl, result.bulletControl]) assert.equal(read.vectors, 1);
  });
  await t.test('a window that lost its native map still addresses the next ordinary read', () => {
    assert.equal(result.cutBeforeEviction.vectors, 1);
    assert.equal(result.afterEviction.cut, false);
    assert.equal(result.afterEviction.vectors, 1);
  });
  await t.test('lost input maps keep keys only for the same root and process', () => {
    const { afterEviction, afterFailure, afterSpace, otherRoot, otherProcess } = result;
    assert.ok(afterEviction.keys.length > 80);
    assert.equal(afterFailure.keys.length, afterEviction.keys.length + 1);
    assert.deepEqual(afterFailure.keys.slice(0,-1), afterEviction.keys);
    assert.deepEqual(afterSpace.keys, afterEviction.keys);
    for (const [old, next] of [[afterSpace, otherRoot], [otherRoot, otherProcess]]) {
      assert.equal(next.keys.length, old.keys.length);
      assert.ok(next.keys.every(key => !old.keys.includes(key)));
    }
  });
  const entries = read => [...read.text.matchAll(/Entry-(\d+)-/g)].map(m => Number(m[1]));
  await t.test('the parent masks search and focus on a trigger and remembers it across short reads', () => {
    const window = { windowId: '42', processStart: 'start', pid: 321, bundleId: 'org.test.Editor', app: 'Editor', title: 'Sample', identityVerified: true };
    const inspect = (state, read, readId) => state.read({ window, text: read.text.replace('App: .', 'App: Editor.'),
      readId, truncated: read.cut, [Symbol.for('sleight.rowKeys')]: () => [read.keys] }).text;
    for (const name of ['first', 'next', 'bullet', 'secureControl', 'bulletControl', 'past']) {
      const read = result[name], trigger = /secure text field|• Notes/.test(read.text);
      console.log('mask', name, { trigger, last: entries(read).at(-1), ms: read.ms, stop: read.receipt.truncationCounts });
      const fresh = inspect(createMacReadState(), read, 1);
      const known = createMacReadState();
      inspect(known, result.secureControl, 1);
      assert.doesNotMatch(inspect(known, read, 2), /Other editable value/);
      assert.match(read.text, /Other editable value/);
      // Unlike first contact, past has a previous map and probes the table once.
      if (name === 'past') assert.equal(read.probes, 1);
      else if (name !== 'next' || /secure text field/.test(result.first.text)) assert.equal(read.probes, 0);
      if (trigger) assert.doesNotMatch(fresh, /Other editable value/);
      else {
        assert.ok(!name.endsWith('Control') && read.cut && read.receipt.truncationReason === 'budget');
        assert.ok(!entries(read).includes(name === 'past' ? 72 : 12));
        // A new binding cannot know about a trigger past the deadline.
        assert.equal(fresh.match(/Other editable value/g)?.length, 2);
      }
    }
  });
  await t.test('lists and columns preserve non-row children and report only actual rows', () => {
    for (const read of [column, result.realColumn]) {
      assert.match(read.text, /Header/);
      assert.match(read.text, /3\/80 rows/);
    }
  });
  await t.test('an admission read keeps an inspected submenu beside a scrolled fast list', () => {
    assert.match(result.disclosed.text, /Previously disclosed/);
    assert.equal(result.resumed.text, result.disclosed.text);
  });
  await t.test('a visible row disappearing during the second walk cancels the cut', () => {
    assert.ok(result.stale.probes >= 2);
    assert.doesNotMatch(result.stale.text, /Scroll for more/);
    assert.equal(entries(result.stale)[0], 0);
  });
  await t.test('same size, fast rows keep every byte and number, malformed visibility falls back', () => {
    console.log('80 rows, ordinary and scrolled [walks, ms]', [ordinary, fast].map(r => [r.walks, r.ms]));
    assert.deepEqual([ordinary.walks, fast.walks], [1, 1]);
    assert.equal(fast.probes, 1);
    assert.equal(fast.cut, false);
    assert.equal(entries(fast).length, 80);
    assert.equal(fast.text, ordinary.text);
    assert.equal(bad.text, ordinary.text);
  });
  await t.test('slow rows and columns keep only the viewport in source order, plus the window tail', () => {
    for (const read of [slow, column]) {
      assert.deepEqual(entries(read), [40, 41, 42]);
      assert.match(read.text, /3\/80 rows\. Scroll/);
      for (const role of ['AXToolbar', 'AXStaticText']) assert.ok(read.text.includes('Tail-' + role));
    }
    assert.ok(slow.text.includes('Header'));
    assert.equal(web.probes, 0);
    assert.equal(sheet.probes, 0);
    assert.doesNotMatch(web.text, /3\/80 rows/);
  });
  await t.test('visible rows alone can overstate or understate the remaining work', () => {
    assert.deepEqual(entries(result.costlyHidden), [0, 1, 2]);
    assert.match(result.costlyHidden.text, /3\/80 rows/);
    assert.equal(result.cheapHidden.cut, false);
    assert.equal(result.cheapHidden.text, ordinary.text);
  });
  await t.test('a visible set that overruns the budget falls back to ordinary numbering', () => {
    assert.ok(result.expired.probes > 0);
    assert.ok(result.expired.cut);
    assert.equal(entries(result.expired)[0], 0);
  });
  await t.test('a replacement helper honors protection from a previous read', () => {
    assert.ok(result.beforeSecure.probes > 0);
    assert.equal(result.restored.probes, 0);
    assert.equal(entries(result.restored)[0], 0);
  });
  await t.test('budget consumers see a cut without a reusable map or a settle digest', () => {
    assert.equal(slow.cut, true);
    assert.equal(slow.receipt.truncationReason, 'budget');
    assert.equal(slow.receipt.settleFromRead, false);
    assert.equal(slow.reuse, false);
    assert.equal(slow.digest, false);
    assert.deepEqual(slow.labels.filter(s => s.startsWith('Entry-')), ['Entry-40-', 'Entry-41-', 'Entry-42-']);
  });
  await t.test('scroll replaces the read and removes the previous target', () => {
    assert.ok(moved.id > slow.id);
    assert.deepEqual(entries(moved), [77, 78, 79]);
    assert.ok(slow.labels.includes('Entry-40-') && !moved.labels.includes('Entry-40-'));
  });
  await t.test('a sheet, page, form, field or password after the slow list takes ordinary order', () => {
    for (const role of ['AXSheet', 'AXWebArea', 'AXForm', 'AXTextField', 'secure']) {
      const read = result[role];
      assert.ok(read.probes > 0, role);
      assert.equal(entries(read)[0], 0, role);
      assert.doesNotMatch(read.text, /Scroll for more|Never/);
    }
  });
  await t.test('ordinary reads miss security past the old deadline, even with the window mask', () => {
    assert.ok(result.past.cut);
    assert.doesNotMatch(result.past.text, /secure text field|Never/);
    const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor', app: 'Editor', title: 'List', identityVerified: true };
    const text = 'Window: "List", App: Editor.\n0 standard window List\n\t1 text field City, Value: Sample\n\t2 table';
    const read = suffix => createMacReadState().read({ window, readId: 1, text: text + suffix, truncated: true }).text;
    assert.match(read('\n\t\t3 row'), /Value: Sample/);
    assert.match(read('\n\t\t3 row\n\t\t\t4 secure text field <redacted>'), /Value: \[value hidden\]/);
    assert.match(result.beforeSecure.text, /3\/80 rows/);
  });
  await t.test('secure evidence sticks across new reads even when ordinary order misses the field', () => {
    assert.ok(result.secure.probes > 0);
    assert.equal(result.later.probes, 0);
    assert.equal(entries(result.later)[0], 0);
    assert.match(result.visible.text, /secure text field/);
    assert.doesNotMatch(result.visible.text, /Never/);
    assert.equal(result.again.probes, 0);
    assert.equal(entries(result.again)[0], 0);
  });
});

test('after restart the client remembers the protected window, excluding a replacement process', async t => {
  const sent = [], build = 'b'.repeat(64);
  const client = createMacDriverClient({ platform: 'darwin', diagnostics() {},
    prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      child.stdin = new Writable({ write(bytes, _, done) {
        const { protocol, id, method, params, control } = JSON.parse(bytes);
        done();
        if (control) return;
        if (method === 'getAXState') sent.push(params);
        const result = method === 'ping' ? { protocol, apiVersion: 2, build, methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] }
          : { window: params, text: '0 standard window List\n\t1 secure text field <redacted>', readId: id, document: { protected: true } };
        if (method === 'getAXState') result.rowKeys = [[999811]];
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol, platform: 'darwin', nonce, id, ok: true, result }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
      return child;
    } }) });
  t.after(() => client.close());
  const read = processStart => client.request('getAXState', { windowId: '42', processStart });
  const first = await read('1.2');
  assert.doesNotMatch(JSON.stringify(first), /rowKeys|999811/);
  assert.doesNotMatch(inspect(first, { depth: null }), /999811/);
  assert.equal(structuredClone(first)[Symbol.for('sleight.rowKeys')], undefined);
  assert.equal(typeof first[Symbol.for('sleight.rowKeys')], 'function');
  await client.restart();
  await read('1.2');
  await read('1.3');
  assert.deepEqual(sent.map(row => row.ordinaryRows), [undefined, true, undefined]);
});

test('a clicked row leaving the view cannot establish a change or a successful edit', async () => {
  for (const [first, second] of [[true, true], [true, false], [false, true]]) {
    const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor', app: 'Editor', title: 'List', identityVerified: true };
    const written = [];
    const cua = createCua({ platform: 'darwin', direct: true, write: line => written.push(line), emitImage() {},
      async request(method) {
        if (method === 'click') return { window, delivery: 'sent-unverified' };
        const old = method === 'getApp', truncated = old ? first : second;
        const text = 'Window: List, App: Editor.\n0 window\n\t1 table\n\t\t2 row ' + (old ? 'Old' : 'New') +
          (truncated ? '\nsleight: list 1, 3/80 rows. Scroll for more.' : '');
        return { window, text, truncated, readId: old ? 1 : 2 };
      } });
    const app = await cua.getApp('Editor');
    await app.click(2);
    await cua.finishCell();
    assert.ok(written.includes(TRUNCATED_READ_NOTICE));
    assert.deepEqual(written.filter(s => /^after .*change/.test(s)), []);
  }
});
