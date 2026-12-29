// gsaf2 (D45, owner 2026-12-08): "D45 (Q10, Q13): open_file may start an app that isn't running through Glide's launch
// path, in the background (open -g, as the engine does), with Stop bound once the process exists." gsaf1's launch
// started TextEdit with no document; it showed its open panel and took the front, and the launch guard stopped the
// turn (gsaf1 runs 3 and 4, KEY_FOCUS_UNAVAILABLE step=launch-focus). The launch now carries open_file's document,
// as the engine's open -g -b <app> <file>, through the same launch guard.
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// gsaf2 mutants (GSAF2_D45_MUTANT): each weakens one clause and must fail this test.
const mutants = {
  'skip-document-check': ['        if let document { try driverCheckOpenDocument(document.path, appID: approved.bundleId) }\n', ''],
  'app-launch-with-document': ['            launched = (try openDocument(approved, document, request), nil)', '            _ = openDocument; launched = try providers.launchApp(approved, request)'],
  'skip-guard': ['        guards[pid] = Guard(identity: approved, before: before, start: start, started: started)\n', ''],
};

test('D45 native launch with open_file\'s document', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gsaf2-d45-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  let source = macDriverReplaySource();
  const mutant = mutants[process.env.GSAF2_D45_MUTANT];
  if (mutant) {
    assert.equal(source.split(mutant[0]).length, 2, process.env.GSAF2_D45_MUTANT);
    source = source.replace(mutant[0], mutant[1]);
  }
  const end = source.lastIndexOf('\ndriverMain()'); assert.ok(end > 0);
  const selftest = await readFile(new URL('./fixtures/gsaf2-launch-document.swift', import.meta.url), 'utf8');
  const path = join(root, 'driver.swift'), binary = join(root, 'driver');
  await writeFile(path, source.slice(0, end) + '\n' + selftest +
    '\nif CommandLine.arguments.dropFirst().first == "--selftest-document" { gsaf2DocumentSelftest(CommandLine.arguments[2]) } else { driverMain() }\n');
  const compiled = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), path, '-o', binary], { timeout: 480000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compiled.status, 0, compiled.stderr);
  const dir = join(root, 'docs');
  await mkdir(join(dir, 'sub'), { recursive: true });
  await writeFile(join(dir, 'note.txt'), 'note\n', { mode: 0o600 });
  await writeFile(join(dir, 'run.sh'), 'true\n', { mode: 0o600 });
  await writeFile(join(dir, 'exec.txt'), 'x\n'); await chmod(join(dir, 'exec.txt'), 0o755);
  // A copy of sleight's settings path under this test's own folder (the check matches the path, not its root).
  const settings = join(dir, 'Library', 'Application ' + 'Support', 'sleight');
  await mkdir(settings, { recursive: true });
  await writeFile(join(settings, 'note.txt'), 'x\n', { mode: 0o600 });
  const run = spawnSync(binary, ['--selftest-document', dir], { timeout: 20000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const rows = JSON.parse(run.stdout);
  assert.deepEqual(rows.map(row => row.name), ['document launch', 'app launch', 'refused script',
    'refused executable', 'refused folder', 'refused missing', 'refused settings', 'refused launcher app', 'no provider refused']);
  for (const row of rows) assert.equal(row.ok, true, JSON.stringify(row));
});

test('D45 resolveApp takes openDocument only with an approved launch', async () => {
  const main = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverMain.swift', import.meta.url), 'utf8');
  assert.match(main, /guard launch, request\.params\["approvedIdentity"\] != nil, let path = raw as\? String, path\.hasPrefix\("\/"\)/);
  const launch = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverGate.swift', import.meta.url), 'utf8');
  // The document form keeps the background launch: activates false, and the escaping completion block (glaunch1).
  assert.match(launch, /typealias OpenDocuments = @convention\(c\) \(NSWorkspace, Selector, NSArray, NSURL, NSWorkspace\.OpenConfiguration, @escaping @convention\(block\)/);
  assert.match(launch, /config\.activates = false; config\.addsToRecentItems = false/);
  assert.doesNotMatch(launch, /options: \[\.(?:activateAllWindows|ignoringOtherApps)/);
});
