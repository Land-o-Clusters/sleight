import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { macProcessAncestry, createMacSafety, loadMacAppPolicy } from '../plugins/sleight/lib/mac-safety.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { launcherChains, bundleIdentity } from './fixtures/mac-policy-ancestry.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Paths and order: SA2J2-STUDY.md section 1, sampled Claude Desktop chain,
// 2026-11-06. The fixture home/version is redacted by the existing fixture.
// PIDs and costs are synthetic OS-boundary inputs, not a new live recording.
const processTable = () => '1 0 /sbin/launchd\n' + [...launcherChains.Desktop.entries()].reverse().map(([at, path]) =>
  `${900 - at} ${at === launcherChains.Desktop.length - 1 ? 1 : 899 - at} ${path}\n`).join('');
const oddOutside = separator => processTable() + `123 1 /fixture/odd${separator}path\n`;
const oddInside = separator => processTable().replace(launcherChains.Desktop[0], launcherChains.Desktop[0] + separator + 'odd-path');

function recordedWalk({ output, table, psMs = 20, lsofMs = 760, plist = bundleIdentity, scanError, walker = macProcessAncestry } = {}) {
  const paths = launcherChains.Desktop, calls = [];
  let clock = 0;
  const mapped = paths.map((path, at) => ({ pid: 900 - at, path }));
  const run = (file, args, options) => {
    calls.push({ file, args, timeout: options.timeout });
    assert.ok(options.timeout > 0 && options.timeout <= 3000);
    assert.equal(options.killSignal, 'SIGKILL');
    if (file === '/usr/sbin/lsof') {
      clock += lsofMs;
      if (scanError) throw scanError;
      assert.deepEqual(args, ['-a', '-p', mapped.map(row => row.pid).join(','), '-d', 'txt', '-Fn']);
      // Reverse order and a second txt entry exercise the PID field and first
      // mapped path, never output order or a later mapped library.
      return output ?? [...mapped].reverse().map(row => `p${row.pid}\nftxt\nn${row.path}\nn/fixture/library.dylib\n`).join('');
    }
    if (file === '/usr/bin/plutil') { clock += 4; return plist(args.at(-1)); }
    assert.equal(file, '/bin/ps'); clock += psMs;
    assert.deepEqual(args, ['-A', '-o', 'pid=,ppid=,comm=']);
    // Explicit PIDs, shuffled rows, spaces in paths and unrelated root row.
    return table ?? processTable();
  };
  return { walk: (options = {}) => walker({ pid: 900, run, now: () => clock, ...options }), calls, paths,
    get elapsed() { return clock; } };
}

test('GLR1H sampled Desktop chain shares one mapped-executable scan within the unchanged deadline', () => {
  const h = recordedWalk(), rows = h.walk();
  assert.deepEqual(rows.map(row => row.path), h.paths);
  assert.deepEqual(rows.map(row => row.ppid), [899, 898, 897, 896, 1]);
  assert.deepEqual(rows.map(row => row.bundleId ?? row.kind),
    ['non-app', 'non-app', 'com.anthropic.claude-code', 'com.anthropic.claudefordesktop', 'com.anthropic.claudefordesktop']);
  assert.equal(h.calls.filter(row => row.file === '/usr/sbin/lsof').length, 1);
  assert.equal(h.calls.filter(row => row.file === '/bin/ps').length, 1);
  assert.equal(h.elapsed, 792);
  assert.ok(4 * 760 + 10 * 20 + 3 * 4 > 3000, 'per-level scans exhaust the same simulated budget');
});

for (const [name, output] of [
  ['empty', ''], ['missing ancestor', 'p900\nftxt\nn/fixture/node\n'],
 ['empty path', 'p900\nn\n'],
]) test(`GLR1H ${name} cannot supply a complete host identity`, () => {
  assert.throws(() => recordedWalk({ output }).walk(), /ANCESTRY_UNAVAILABLE/);
});

// Complete requested rows keep missing-row checks from masking PID guards.
const complete = launcherChains.Desktop.map((path, at) => ({ pid: 900 - at, path }))
  .map(row => `p${row.pid}\nftxt\nn${row.path}\n`).join('');
for (const [name, output] of [
  ['path before PID', 'n/fixture/stray\n' + complete],
  ['unrequested PID', complete + 'p123\nn/fixture/stray\n'],
  ['malformed PID', complete + 'p900x\nn/fixture/stray\n'],
]) test(`GLR1H complete scan still refuses ${name}`, () => {
  assert.throws(() => recordedWalk({ output }).walk(), /ANCESTRY_UNAVAILABLE/);
});

for (const table of ['', '900 899 /bin/node\n', '900 900 /bin/node\n',
  '900 0 /bin/node\n', '900x 1 /bin/node\n', '900 1 /bin/zsh\n900 1 /bin/zsh\n'])
  test(`GLR1H invalid process snapshot refuses ${JSON.stringify(table)}`, () => {
    assert.throws(() => recordedWalk({ table }).walk(), /ANCESTRY_UNAVAILABLE/);
  });

// Adversarial command paths in the recorded chain's existing ps-table shape.
for (const [name, separator] of [['newline', '\n'], ['line separator', '\u2028'], ['carriage return', '\r'], ['paragraph separator', '\u2029']]) {
  test(`GINT12 odd ${name} row outside the host chain is ignored`, () => {
    const h = recordedWalk({ table: oddOutside(separator) });
    assert.deepEqual(h.walk().map(row => row.path), h.paths);
    assert.equal(h.calls.filter(row => row.file === '/bin/ps').length, 1);
    assert.equal(h.calls.filter(row => row.file === '/usr/sbin/lsof').length, 1);
  });
  test(`GINT12 odd ${name} row inside the host chain refuses before lsof`, () => {
    const h = recordedWalk({ table: oddInside(separator) });
    assert.throws(h.walk, /ANCESTRY_UNAVAILABLE/);
    assert.equal(h.calls.length, 1);
  });
}

for (const tail of ['', '    ']) {
  test(`GINT12 blank continuation outside the chain is ignored, tail=${JSON.stringify(tail)}`, () => {
    const h = recordedWalk({ table: processTable() + `123 1 /fixture/odd\n${tail}\n` });
    assert.deepEqual(h.walk().map(row => row.path), h.paths);
  });
  test(`GINT12 blank continuation inside the chain refuses, tail=${JSON.stringify(tail)}`, () => {
    const h = recordedWalk({ table: processTable().replace(launcherChains.Desktop[0], launcherChains.Desktop[0] + '\n' + tail) });
    assert.throws(h.walk, /ANCESTRY_UNAVAILABLE/);
    assert.equal(h.calls.length, 1);
  });
}

test('GLR1H process scan timeout refuses before executable scans', () => {
  const h = recordedWalk({ psMs: 3000 });
  assert.throws(h.walk, /ANCESTRY_UNAVAILABLE/);
  assert.equal(h.calls.length, 1);
});

for (const code of ['ETIMEDOUT', 'EACCES']) test(`GLR1H scan ${code} reports spawns and refuses`, () => {
  const reports = [], h = recordedWalk({ scanError: Object.assign(Error(code), { code }) });
  assert.throws(() => h.walk({ onLookup: row => reports.push(row) }), { code });
  assert.deepEqual(reports, [{ durationMs: 780, spawnCount: 2, deadline: code === 'ETIMEDOUT' ? 'exceeded' : 'met', outcome: 'refused' }]);
});

test('GLR1H lookup diagnostics count ps, lsof and plist spawns', () => {
  const reports = [], h = recordedWalk();
  h.walk({ onLookup: row => reports.push(row) });
  assert.deepEqual(reports, [{ durationMs: 792, spawnCount: 5, deadline: 'met', outcome: 'resolved' }]);
});

test('GLR1H a slow batched scan still refuses under the original total budget', () => {
  const h = recordedWalk({ lsofMs: 3000 });
  assert.throws(h.walk, /ANCESTRY_UNAVAILABLE/);
  assert.equal(h.calls.filter(row => row.file === '/usr/bin/plutil').length, 0);
  assert.equal(h.calls.at(-1).timeout, 2980);
});

test('GLR1H a missing app plist remains unknown and never becomes a bare binary', () => {
  const rows = recordedWalk({ plist: () => { throw Error('unreadable plist'); } }).walk();
  assert.equal(rows[2].bundleId, null);
  assert.equal(rows[2].kind, undefined);
});

// The shipped client owns handshake, framing and lifecycle. Only its native
// transport and the OS process reads are fixtures; no helper or app is launched.
function wireDriver(t, app) {
  const requests = [];
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build: 'b'.repeat(64),
    spawn({ nonce }) {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _encoding, done) {
        const request = JSON.parse(bytes); requests.push(request.method); done();
        const result = request.method === 'ping' ? { protocol: request.protocol, apiVersion: 2,
          build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] }
          : { apps: [app], windows: [], errors: [] };
        queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin',
          nonce, id: request.id, ok: true, result }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
      return child;
    } }) });
  t.after(() => client.close());
  return { client, requests };
}

for (const mode of ['verified', 'missing path', 'missing plist', 'host target', 'odd outside', 'odd inside'])
  test(`GLR1H ${mode} through the real driver client and policy`, async t => {
    const host = mode === 'host target';
    const app = { id: host ? 'com.anthropic.claudefordesktop' : 'com.apple.TextEdit',
      name: host ? 'Claude' : 'TextEdit', pid: 42, processStart: '1.2',
      path: host ? '/Applications/Claude.app' : '/System/Applications/TextEdit.app' };
    const { client, requests } = wireDriver(t, app);
    const h = recordedWalk(mode === 'missing path' ? { output: '' } : mode === 'missing plist'
      ? { plist: () => { throw Error('unreadable'); } } : mode === 'odd outside'
      ? { table: oddOutside('\u2028') } : mode === 'odd inside' ? { table: oddInside('\n') } : {});
    const safety = createMacSafety({ driver: client, ancestry: h.walk, targetParents: () => [42], ownHostPid: () => false,
      policy: await loadMacAppPolicy({ executable: () => app.path + '/Contents/MacOS/' + app.name }),
      permissions: { app() {}, page() {}, sitesLimited: () => false }, lease: { close() {} }, diagnostics() {} });
    t.after(() => safety.close());
    if (mode === 'missing path' || mode === 'odd inside') await assert.rejects(safety.request('getState', {}), { code: 'ANCESTRY_UNAVAILABLE', delivery: 'not-sent' });
    else {
      const result = await safety.request('getState', {});
      assert.equal(result.apps.length, ['verified', 'host target', 'odd outside'].includes(mode) ? 1 : 0);
    }
    assert.deepEqual(requests, ['ping', 'getState'], 'no content or input request crosses the client');
  });

for (const failed of [false, true]) test(`GLR1H runtime trace retains first lookup result (failure=${failed})`, { skip: replWorkerSkip }, async t => {
  const traces = [], h = recordedWalk(failed ? { output: '' } : {});
  const f = await parityRuntime(t, { ancestry: h.walk, logging: () => ({ trace: (...args) => traces.push(args) }) });
  const result = await f.call('js', { code: 'var app=await cua.getApp("TextEdit"); await app.getAXState()' });
  assert.equal(!!result.result.isError, failed, plain(result.result));
  const lines = traces.filter(([direction]) => direction === 'host-ancestry');
  assert.deepEqual(lines, [['host-ancestry', { line: failed
    ? 'sleight: Glide first host ancestry lookup 780 ms; spawns=2; deadline=met; outcome=refused'
    : 'sleight: Glide first host ancestry lookup 792 ms; spawns=5; deadline=met; outcome=resolved' }]]);
});

for (const [name, from, to, output] of [
  ['unrequested PID guard', "if (!mapped.has(current)) throw Error('ANCESTRY_UNAVAILABLE');", '', complete + 'p123\nn/fixture/stray\n'],
  ['path-before-PID guard', "if (current === undefined) throw Error('ANCESTRY_UNAVAILABLE');", '', 'n/fixture/stray\n' + complete],
  ['strict PID parser', "/^[1-9][0-9]*$/.test(line.slice(1)) ? Number(line.slice(1)) : undefined", 'parseInt(line.slice(1), 10)', complete + 'p900x\nn/fixture/stray\n'],
]) test(`GLR1H complete fixture kills removed ${name}`, async () => {
  const sourceUrl = new URL('../plugins/sleight/lib/mac-safety.mjs', import.meta.url);
  const source = readFileSync(sourceUrl, 'utf8').replace(from, to)
    .replace(/from '(\.[^']+)'/g, (_match, path) => `from '${new URL(path, sourceUrl).href}'`);
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  assert.throws(() => recordedWalk({ output }).walk(), /ANCESTRY_UNAVAILABLE/);
  // The same complete input is admitted when this specific guard is broken.
  assert.doesNotThrow(() => recordedWalk({ output, walker: mutant.macProcessAncestry }).walk());
});
