import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readConstant, readPins, createClient, lookup, freshness, collectRows, main, formatTable } from '../bench/arms-freshness.mjs';

// Recorded 2026-11-11, public read-only responses. Each fixture projects only fields consumed by the reporter:
// npm: https://registry.npmjs.org/@steipete%2fpeekaboo (dist-tags, versions.*.version, time)
// PyPI: https://pypi.org/pypi/browser-use/json (info.version, releases.* upload_time_iso_8601 and yanked)
// GitHub: repos/trycua/cua/releases?per_page=100&page=1 and page=2, repos/amontlabs/lcu/releases?per_page=100
// (tag_name, draft, prerelease, published_at). Fowl: repos/argofowl/FowlBrowser/commits?per_page=100
// (sha, commit.committer.date). Cursor: api2.cursor.sh/updates/api/download/stable/darwin-arm64/cursor,
// full response. Chrome: clients2.google.com/service/update2/crx with the same query as the real client,
// full XML, no release date/history fields. Synthetic rule variants below change recorded values explicitly.
const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/arms-freshness/${name}.json`, import.meta.url)));
const chrome = readFileSync(new URL('./fixtures/arms-freshness/chrome.xml', import.meta.url), 'utf8');
const now = new Date('2026-11-11T22:00:00Z');
// These pins belong to the recorded responses, independent of later arm refreshes.
const fixturePins = { cua: '0.34.0', peekaboo: '4.9.2', lcu: '0.11.2', fowlbrowser: '6a12d60',
  'cursor-cu': '3.27.12', 'browser-use': '0.13.11', 'claude-cu': '2.1.289', codex: 'unrecorded',
  'claude-code (shared harness)': '2.1.289', 'claude-in-chrome': '1.0.100',
  'playwright-mcp': '0.0.47', 'chrome-devtools-mcp': '0.6.0', freefall: '0.2.0' };
const arms = readPins().map(row => ({ ...row, pin: fixturePins[row.arm] }));
const arm = name => arms.find(row => row.arm === name);
const sourceClient = {
  json: async url => fixture(url.includes('pypi') ? 'pypi' : url.includes('cursor') ? 'cursor' : 'npm'),
  text: async () => chrome,
  github: async url => fixture(url.includes('trycua') ? 'cua' : url.includes('FowlBrowser') ? 'fowl' : 'lcu'),
};

test('pins come from current declarations without executing benchmark modules', () => {
  const current = readPins();
  assert.equal(current.length, 13);
  assert.deepEqual(current.find(row => row.arm === 'freefall').source, { kind: 'github', repo: 'walidboulanouar/freefall', prefix: 'v' });
  assert.ok(current.every(row => typeof row.pin === 'string' && row.pin.length > 0));
  assert.equal(current.find(row => row.arm === 'lcu').pin, 'unrecorded');
  assert.ok(current.every(row => !row.pinSource.includes('docs/status')));
  assert.deepEqual(readConstant("throw Error('must not execute'); export const PIN = Object.freeze({version:'9.8.7'});", 'PIN'), { version: '9.8.7' });
  assert.throws(() => readConstant('export const PIN = getPin();', 'PIN'), /literal pin/);
  assert.throws(() => readConstant('export const OTHER = 1;', 'PIN'), /missing PIN/);
});

test('a changed source pin is read on the next run; missing required pins fail the script', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-freshness-pins-')));
  for (const file of new Set(arms.map(row => row.pinSource).filter(file => file.startsWith('bench/')))) {
    const target = join(root, file); mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, readFileSync(new URL(`../${file}`, import.meta.url)));
  }
  const file = join(root, arm('peekaboo').pinSource);
  writeFileSync(file, readFileSync(file, 'utf8').replace(`version: '${readPins().find(row => row.arm === 'peekaboo').pin}'`, "version: '99.1.0'"));
  assert.equal(readPins(root).find(row => row.arm === 'peekaboo').pin, '99.1.0');
  writeFileSync(file, 'export const NATIVE_PINS = {};');
  assert.throws(() => readPins(root), /missing cua pin/);
});

test('age threshold is strictly over 30 days, including fractional days', () => {
  for (const [days, expected] of [[29, 'not due'], [30, 'not due'], [30 + 1 / 86400000, 'DUE'], [31, 'DUE']]) {
    const row = freshness({ pin: '1.0.0', pinDate: new Date(+now - days * 86400000).toISOString(), releasesBehind: 0 }, now);
    assert.equal(row.status, expected, String(days));
  }
});

test('two releases behind is due even on a young or undated pin', () => {
  for (const [releasesBehind, status] of [[0, 'not due'], [1, 'not due'], [2, 'DUE'], [3, 'DUE']])
    assert.equal(freshness({ pin: '1.0.0', pinDate: now.toISOString(), releasesBehind }, now).status, status);
  assert.equal(freshness({ pin: '1.0.0', pinDate: null, releasesBehind: 2 }, now).status, 'DUE');
});

test('unknown and future dates do not become a clean bill of health', () => {
  for (const pinDate of [null, 'invalid', '2027-01-01T00:00:00Z'])
    assert.equal(freshness({ pin: '1.0.0', pinDate, releasesBehind: 0 }, now).status, 'unknown');
  assert.equal(freshness({ pin: '1.0.0', pinDate: now.toISOString(), releasesBehind: null }, now).status, 'unknown');
  assert.equal(freshness({ pin: 'unrecorded', pinDate: null, releasesBehind: null }, now).status, 'DUE');
});

test('npm uses latest channel, exact pin date and distinct stable releases', async () => {
  const row = await lookup(arm('peekaboo'), sourceClient);
  assert.equal(row.latest, '4.9.8'); assert.equal(row.releasesBehind, 6);
  assert.equal(row.pinDate, fixture('npm').time['4.9.2']);
  assert.equal(row.latestDate, fixture('npm').time['4.9.8']);
});

test('PyPI excludes release candidates and uses first non-yanked upload date', async () => {
  const row = await lookup(arm('browser-use'), sourceClient);
  assert.equal(row.latest, '1.0.2'); assert.equal(row.releasesBehind, 3);
  assert.equal(row.pinDate, fixture('pypi').releases['0.13.11'][0].upload_time_iso_8601);
  const data = fixture('pypi'); data.releases['1.0.1'].forEach(file => { file.yanked = true; });
  assert.equal((await lookup(arm('browser-use'), { json: async () => data })).releasesBehind, 2);
});

test('Cua counts prereleases, filters unrelated packages, drafts and nightly variants', async () => {
  const data = fixture('cua');
  const baseline = await lookup(arm('cua'), sourceClient);
  assert.equal(baseline.latest, '0.47.13'); assert.equal(baseline.releasesBehind, 31);
  assert.equal(baseline.pinDate, '2026-10-05T22:30:08Z');
  const template = data[0];
  data.push({ ...template, tag_name: 'cua-driver-rs-v99.0.0-nightly.1' },
    { ...template, tag_name: 'cua-driver-rs-v99.0.0', draft: true },
    { ...template, tag_name: 'cua-spacesd-v99.0.0' });
  assert.deepEqual(await lookup(arm('cua'), { github: async () => data }), baseline);
});

test('ordinary GitHub arms exclude prereleases; Cua orders numeric prerelease identifiers', async () => {
  const data = fixture('lcu'), template = data[0];
  data.push({ ...template, tag_name: 'v99.0.0-beta.1', prerelease: true });
  const row = await lookup(arm('lcu'), { github: async () => data });
  assert.equal(row.latest, '0.13.6'); assert.equal(row.releasesBehind, 15);
  const variants = ['0.34.0', '0.35.0-beta.2', '0.35.0-beta.10', '0.35.0'].map(version =>
    ({ ...template, tag_name: `cua-driver-rs-v${version}`, prerelease: true }));
  assert.equal((await lookup(arm('cua'), { github: async () => variants })).latest, '0.35.0');
  variants.pop();
  assert.equal((await lookup(arm('cua'), { github: async () => variants })).latest, '0.35.0-beta.10');
});

test('GitHub pagination reaches the pin and never counts a missing pin as current', async () => {
  const entries = fixture('cua'), calls = [];
  const first = Array.from({ length: 100 }, () => entries[0]);
  const client = { github: async endpoint => { calls.push(endpoint); return calls.length === 1 ? first : entries; } };
  const row = await lookup(arm('cua'), client);
  assert.equal(calls.length, 2); assert.match(calls[1], /page=2$/); assert.equal(row.releasesBehind, 31);
  assert.equal((await lookup({ ...arm('cua'), pin: '0.1.0' }, sourceClient)).releasesBehind, null);
  await assert.rejects(lookup(arm('cua'), { github: async () => first }), /pagination limit/);
});

test('Fowl counts commits after the exact repository pin and uses commit dates', async () => {
  const data = fixture('fowl'), row = await lookup(arm('fowlbrowser'), sourceClient);
  assert.equal(row.latest, 'e51c52a');
  assert.equal(row.pinDate, '2026-10-23T16:55:49Z');
  assert.equal(row.releasesBehind, data.findIndex(item => item.sha.startsWith(arm('fowlbrowser').pin)));
  assert.equal((await lookup({ ...arm('fowlbrowser'), pin: 'abcdef0' }, sourceClient)).releasesBehind, null);
});

test('Cursor and Chrome report available versions and explicitly unknown dates/history', async () => {
  for (const [name, version] of [['cursor-cu', '3.29.15'], ['claude-in-chrome', '1.0.106']]) {
    const release = await lookup(arm(name), sourceClient);
    assert.equal(release.latest, version); assert.equal(release.latestDate, null);
    assert.equal(release.pinDate, null); assert.equal(release.releasesBehind, null);
    assert.equal(freshness({ ...arm(name), ...release }, now).status, 'unknown');
    assert.match(freshness({ ...arm(name), ...release }, now).reason, /behind, release count unknown/);
  }
});

test('real release client uses recorded transport responses, bounded gh and public fallback', async () => {
  const calls = [], requests = [];
  const client = createClient({ timeoutMs: 25, run: (command, args, options) => {
    calls.push({ command, args, options }); throw Error('gh absent');
  }, fetchImpl: async (url, options) => {
    requests.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(Object.keys(options.headers).some(key => /authorization/i.test(key)), false);
    return new Response(JSON.stringify(fixture(url.includes('github') ? 'lcu' : 'npm')));
  } });
  assert.equal((await lookup(arm('lcu'), client)).releasesBehind, 15);
  assert.equal((await lookup(arm('peekaboo'), client)).releasesBehind, 6);
  await lookup(arm('peekaboo'), client);
  assert.equal(requests.length, 2);
  assert.equal(calls[0].command, 'gh'); assert.deepEqual(calls[0].args.slice(0, 3), ['api', '--hostname', 'github.com']);
  assert.equal(calls[0].options.timeout, 25); assert.equal(calls[0].options.killSignal, 'SIGKILL');
  assert.ok(requests[0].url.startsWith('https://api.github.com/'));
});

test('available gh returns release JSON without using HTTP fallback', async () => {
  const client = createClient({ run: () => JSON.stringify(fixture('lcu')), fetchImpl: () => { throw Error('unexpected fetch'); } });
  assert.equal((await lookup(arm('lcu'), client)).latest, '0.13.6');
});

test('HTTP timeout stays active until the body finishes', async () => {
  const client = createClient({ timeoutMs: 5, fetchImpl: async (_url, { signal }) => ({ ok: true,
    json: () => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })) }) });
  await assert.rejects(client.json('https://example.invalid'), /aborted/);
  assert.throws(() => createClient({ timeoutMs: 0 }), /positive/);
});

test('a failed public source preserves other rows and an unrecorded pin stays DUE', async () => {
  const client = createClient({ fetchImpl: async () => new Response('', { status: 503 }) });
  const selected = [arm('peekaboo'), arm('cursor-cu'), arm('codex')];
  const rows = await collectRows({ arms: selected, now, client });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => row.latest), ['unknown', 'unknown', 'unknown']);
  assert.deepEqual(rows.map(row => row.status), ['unknown', 'unknown', 'DUE']);
  assert.ok(rows.every(row => row.reason.includes('HTTP 503')));
  const mixed = await collectRows({ arms: [arm('peekaboo'), arm('lcu')], now, client: {
    ...sourceClient, json: async () => { throw Error('secret child stderr'); },
  } });
  assert.equal(mixed[1].latest, '0.13.6'); assert.ok(!JSON.stringify(mixed).includes('secret'));
});

test('table and JSON share rows, source failure is a successful report', async () => {
  const options = { arms: [arm('cua'), arm('peekaboo'), arm('codex')], now, client: sourceClient };
  const rows = await collectRows(options), json = await main(['--json'], options);
  assert.deepEqual(JSON.parse(json), rows);
  const table = await main([], options);
  assert.equal(table, formatTable(rows)); assert.equal(table.split('\n').length, 4);
  assert.match(table, /latestDate/); assert.match(table, /unrecorded/); assert.match(table, /DUE/);
  const failed = await main([], { ...options, client: { json: async () => { throw Error('offline'); }, github: async () => { throw Error('offline'); } } });
  assert.match(failed, /source unavailable/);
  await assert.rejects(main(['--bad']), /usage/);
  await assert.rejects(collectRows({ now: new Date('bad') }), /invalid report date/);
});

test('CLI rejects an invalid option with exit 1 before contacting any source', () => {
  const result = spawnSync(process.execPath, ['bench/arms-freshness.mjs', '--bad'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
  });
  assert.equal(result.status, 1); assert.match(result.stderr, /usage/);
});

test('real CLI exits 0 when every source fails and emits all rows as JSON', () => {
  const result = spawnSync(process.execPath, ['--import', './tests/fixtures/arms-freshness/offline.mjs', 'bench/arms-freshness.mjs', '--json'], {
    cwd: new URL('..', import.meta.url), env: { ...process.env, PATH: '' }, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
  });
  assert.equal(result.status, 0, result.stderr);
  const rows = JSON.parse(result.stdout);
  assert.equal(rows.length, 13); assert.ok(rows.every(row => row.latest === 'unknown'));
  assert.equal(rows.find(row => row.arm === 'codex').status, 'DUE');
});
