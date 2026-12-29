// Read-only installed-bundle measurements and the explicitly authorized,
// windowless Security proof. No computer-use, capture or input APIs are used.
import { mkdtemp, writeFile, readFile, rm, readdir, lstat, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

const mode = process.argv[2];
if (!['--measure', '--live-proof', '--dry-run'].includes(mode)) throw Error('Choose --measure, --live-proof or --dry-run');
if (mode === '--dry-run') {
  console.log('Compiles in an owned temporary folder. --measure reads installed bundles. --live-proof reads Finder, launches one LSBackgroundOnly fixture without activation, replaces its executable, calls NSRunningApplication.terminate and removes its folder. No screen capture or app input.');
  process.exit(0);
}
const root = await mkdtemp(join(tmpdir(), 'sleight-gpmi3-proof-'));
let preserve = false;
function run(file, args, timeout = 240000) {
  const r = spawnSync(file, args, { timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 4 << 20 });
  if (args[0] === 'live-proof' && (r.status === 3 || r.status === null)) preserve = true;
  if (r.status !== 0) throw Error(`${file}: status=${r.status} signal=${r.signal}: ${r.stdout}\n${r.stderr}`);
  return r.stdout;
}
try {
  let source = macDriverSource();
  source = source.replaceAll('guard identity == expected else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged8) }',
    'FileHandle.standardError.write(Data("running measured=\\(identity.object)\\n".utf8)); guard identity == expected else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged8) }');
  const end = source.lastIndexOf('\ndriverMain()');
  const harness = await readFile(new URL('../tests/fixtures/gpmi3-security.swift', import.meta.url), 'utf8');
  const swift = join(root, 'proof.swift'), binary = join(root, 'proof');
  await writeFile(swift, source.slice(0, end) + '\n' + harness + '\ngpmi3ProofMain()\n');
  run('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), swift, '-o', binary]);
  if (mode === '--measure') {
    const census = [];
    async function count(path) {
      const s = await lstat(path);
      let n = 1, bytes = s.size;
      if (s.isDirectory()) for (const name of await readdir(path)) {
        const child = await count(join(path, name)); n += child.entries; bytes += child.bytes;
      }
      return { entries: n, bytes };
    }
    for (const folder of ['/Applications', '/System/Applications', '/System/Library/CoreServices', join(homedir(), 'Applications')]) {
      for (const name of await readdir(folder).catch(() => [])) {
        if (!name.endsWith('.app')) continue;
        const path = join(folder, name);
        try { census.push({ path, ...await count(path) }); } catch (error) { census.push({ path, error: error.code }); }
      }
    }
    census.sort((a, b) => (b.entries ?? 0) - (a.entries ?? 0));
    console.log(JSON.stringify({ census }, null, 2));
    console.log(run(binary, ['measure', census[0].path], 600000));
  } else {
    const app = join(root, 'SecurityFixture.app'), contents = join(app, 'Contents');
    await mkdir(join(contents, 'MacOS'), { recursive: true });
    await writeFile(join(contents, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>org.sleight.gpmi3.security-fixture</string><key>CFBundleExecutable</key><string>Fixture</string><key>LSBackgroundOnly</key><true/></dict></plist>');
    const fixture = join(root, 'fixture.swift');
    await writeFile(fixture, 'import AppKit\nlet app = NSApplication.shared\napp.setActivationPolicy(.prohibited)\napp.run()\n');
    run('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), fixture, '-o', join(contents, 'MacOS', 'Fixture')]);
    run('/usr/bin/codesign', ['--force', '--sign', '-', app]);
    // Sign within a matching bundle so the replacement also binds Info.plist.
    const replacementApp = join(root, 'Replacement.app'), replacementContents = join(replacementApp, 'Contents');
    await mkdir(join(replacementContents, 'MacOS'), { recursive: true });
    await copyFile(join(contents, 'Info.plist'), join(replacementContents, 'Info.plist'));
    await writeFile(fixture, 'import AppKit\nlet replacementMarker = Date()\nlet app = NSApplication.shared\napp.setActivationPolicy(.prohibited)\napp.run()\n');
    const replacement = join(replacementContents, 'MacOS', 'Fixture');
    run('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), fixture, '-o', replacement]);
    run('/usr/bin/codesign', ['--force', '--sign', '-', replacementApp]);
    console.log(run(binary, ['live-proof', app, replacement], 60000));
  }
} finally {
  if (preserve) console.error('Fixture cleanup unproved; preserved folder: ' + root);
  else await rm(root, { recursive: true, force: true });
}
