import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { nativeReadReceipt } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { surveyFixture, surveySourcePatches } from './fixtures/gwalk1b-survey.mjs';

// gwalk1b (geng2 item 4). The Firefox survey page on fake AX: a warm walk prints a cold walk's bytes, each page change
// the brief names shows in the next read, and the kept facts drop on a notification, a state change or a flood.
// Each mutant is compiled into the same private binary and enabled by GWALK1B_MUTANT.
const MUTANTS = {
  fingerprint: ['guard entry.fingerprint == fingerprint, !watch.named(key) else {',
    'guard gwalk1bMutant == "fingerprint" || entry.fingerprint == fingerprint, !watch.named(key) else {'],
  notified: ['else { window.entries = window.entries.filter { !named.contains($0.key) && at - $0.value.fetched <= Self.maxAge } }',
    'else { window.entries = window.entries.filter { (gwalk1bMutant == "notified" || !named.contains($0.key)) && (gwalk1bMutant == "age" || at - $0.value.fetched <= Self.maxAge) } }'],
  'kept-named': ['for (key, fingerprint) in rows where !named.contains(key) && next.count < DriverWalkStore.entryLimit {',
    'for (key, fingerprint) in rows where (gwalk1bMutant == "kept-named" || !named.contains(key)) && next.count < DriverWalkStore.entryLimit {'],
  flood: ['if named.count >= Self.limit { flooded = true } else { named.insert(DriverSettleNodeKey(node: node)) }',
    'if named.count >= Self.limit { flooded = gwalk1bMutant != "flood" } else { named.insert(DriverSettleNodeKey(node: node)) }'],
  scope: ['if let walk = walk, let cache = request.axCache, webContent, root === bound.root, menuInput == nil, !secure, role != "AXMenu" {',
    'if let walk = walk, let cache = request.axCache, webContent || gwalk1bMutant == "chrome", root === bound.root, menuInput == nil, !secure, role != "AXMenu" || gwalk1bMutant == "menu" {'],
  // live1 added its staged event view (stage != nil) to the same walk condition.
  bypass: ['let walk = fingerprinting || publishObservation != nil || stage != nil || request.isAction',
    'let walk = fingerprinting || (publishObservation != nil && gwalk1bMutant != "internal") || stage != nil || request.isAction'],
  'complete-builder': ['settleBuilder.finish().map { aliases.isEmpty ? $0 : $0.markedIncomplete() }',
    'settleBuilder.finish().map { aliases.isEmpty || gwalk1bMutant == "complete-builder" ? $0 : $0.markedIncomplete() }'],
  'opaque-alias': ['if root === bound.root && !settleBuilder.fed(key) { settleBuilder.invalidate() }',
    'if root === bound.root && !settleBuilder.fed(key) && gwalk1bMutant != "opaque-alias" { settleBuilder.invalidate() }'],
  labels: ['if let description = description, !description.isEmpty { printed = driverClean(description) }',
    'if gwalk1bMutant != "labels", let description = description, !description.isEmpty { printed = driverClean(description) }'],
  'native-walk': ['guard windows[id]?.web == true, let window = window(id, bound), window.web else { return nil }',
    'guard windows[id]?.web == true || gwalk1bMutant == "native-walk", let window = window(id, bound), window.web || gwalk1bMutant == "native-walk" else { return nil }'],
  url: ['url = (link as? URL)?.absoluteString ?? link.map { "\\($0)" }',
    'url = gwalk1bMutant == "url" ? nil : (link as? URL)?.absoluteString ?? link.map { "\\($0)" }'],
  proof: ['let skipProof = reuseEnabled && walks.uncertified(id, bound)',
    'let skipProof = reuseEnabled && gwalk1bMutant != "proof-kept" && (gwalk1bMutant == "proof-everywhere" || walks.uncertified(id, bound))'],
};
const EXPECTED_FAILURES = {
  fingerprint: ["an action list shows when the row's state changes", "an action list shows when the row's role changes",
    'a new URL drops the row\'s kept actions'],
  notified: ['an action list shows when the app names the element', "a new row with a removed row's identity prints its own actions",
    'a selectable state shows when the app names the element'],
  age: ['kept facts expire after 12 s'],
  'native-walk': ['a native window starts no walk observer'],
  url: ["a new URL drops the row's kept actions"],
  'kept-named': ['an element named during the walk is fetched live next time'],
  flood: ['a flood of notifications drops every entry'],
  chrome: ["a browser chrome row's action list shows unnotified"],
  menu: ["a page menu's action list shows unnotified"],
  internal: ['an internal re-read keeps every fact live'],
  'complete-builder': ["alias page keeps the rendered walk's settle tree"],
  'opaque-alias': ['an alias first listed under a scroll bar keeps the separate walk'],
  labels: ["action labels come from the app's descriptions", 'a read that proves reuse prints live actions',
    'an internal re-read keeps every fact live'],
  'proof-kept': ["a web page skips the reuse proof it can't complete"],
  'proof-everywhere': ['a native window keeps its reuse proof', "a web page skips the reuse proof it can't complete"],
};
// Test build only: the separate settle walk gets time to finish (as glf3 does), and rows marked gwalk1bNotify report
// to the window's watch while the walk reads their actions.
const TEST_PATCHES = [
  ['let slice = actionDeadline == nil ? 0.04 : 0.12', 'let slice = actionDeadline == nil ? 5.0 : 0.12'],
  ['names = fake["actions"] as? [String] ?? []; if capturePopupActions',
    'if fake["gwalk1bNotify"] != nil { gw1Watch?.receive(self) }; names = fake["actions"] as? [String] ?? []; if capturePopupActions'],
];

function replaceOnce(source, [from, to]) {
  assert.equal(source.split(from).length, 2, `anchor: ${from}`);
  return source.replace(from, () => to);
}

test('gwalk1b keeps row facts between walks without hiding a page change', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gwalk1b-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  let source = macDriverSource().replace(/\ndriverMain\(\)\s*$/, '\n');
  for (const patch of [...surveySourcePatches, ...TEST_PATCHES, ...Object.values(MUTANTS)]) source = replaceOnce(source, patch);
  source += '\nlet gwalk1bMutant = ProcessInfo.processInfo.environment["GWALK1B_MUTANT"] ?? ""\n';
  const path = join(root, 'gwalk1b.swift'), binary = join(root, 'gwalk1b'), fixture = join(root, 'survey.json');
  await writeFile(fixture, JSON.stringify(surveyFixture()));
  await writeFile(path, source + await readFile(new URL('./fixtures/gwalk1b-walk-cache.swift', import.meta.url), 'utf8'));
  const compiled = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { timeout: 420000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 20 });
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = mutant => {
    const result = spawnSync(binary, [fixture], { env: { ...process.env, GWALK1B_MUTANT: mutant }, timeout: 120000,
      killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 24 });
    const rows = result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    return { status: result.status, stderr: result.stderr, rows };
  };
  const plain = run('');
  for (const row of plain.rows) t.diagnostic(JSON.stringify(row.name === 'counts' ? { mode: row.mode, receipt: row.receipt } : row));
  assert.equal(plain.status, 0, plain.stderr + JSON.stringify(plain.rows.filter(row => !row.pass)));
  // The JS receipt keeps the new fields.
  const warm = plain.rows.find(row => row.mode === 'warm').receipt;
  const parsed = nativeReadReceipt(warm);
  assert.ok(parsed.walkCacheHits >= 150 && Number.isSafeInteger(parsed.walkCacheMisses) && Number.isSafeInteger(parsed.walkCacheNotified));
  assert.equal(nativeReadReceipt(plain.rows.find(row => row.mode === 'reuse-second').receipt).reuseProofSkipped, true);
  for (const [mutant, expected] of Object.entries(EXPECTED_FAILURES)) {
    const result = run(mutant);
    const failed = result.rows.filter(row => !row.pass).map(row => row.name).sort();
    assert.deepEqual(failed, [...expected].sort(), `mutant ${mutant}: ${result.stderr}`);
  }
});
