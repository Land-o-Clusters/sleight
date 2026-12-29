import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// glaunch1 (2026-12-08): every real Glide launch trapped in swift_isEscapingClosureAtFileLocation, because the
// Objective-C entry point type declared NSWorkspace's completion block non-escaping while NSWorkspace keeps it and
// calls it after returning. This builds the declared type from the source and calls it the way NSWorkspace behaves.
const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverAppLaunch.swift', import.meta.url), 'utf8');

test('the NSWorkspace open entry type lets the completion block escape', { skip: process.platform !== 'darwin' }, () => {
  const declaration = source.split('\n').find(line => line.startsWith('typealias DriverWorkspaceOpen = '));
  assert.ok(declaration, 'DriverWorkspaceOpen declaration');
  const dir = mkdtempSync(join(tmpdir(), 'glaunch1-'));
  try {
    writeFileSync(join(dir, 'main.swift'), `import AppKit
${declaration}
let done = DispatchSemaphore(value: 0)
var kept: Any?
let retaining: @convention(c) (NSWorkspace, Selector, NSURL, NSWorkspace.OpenConfiguration,
  @escaping @convention(block) (NSRunningApplication?, NSError?) -> Void) -> Void = { _, _, _, _, block in
  kept = block
  DispatchQueue.global().async { block(nil, nil) }
}
let open = unsafeBitCast(unsafeBitCast(retaining, to: UnsafeRawPointer.self), to: DriverWorkspaceOpen.self)
open(NSWorkspace.shared, Selector(("probe")), NSURL(fileURLWithPath: "/"), NSWorkspace.OpenConfiguration()) { _, _ in done.signal() }
print(done.wait(timeout: .now() + 5) == .success ? "completed" : "timeout")
`);
    // -Onone keeps the runtime escape check that traps a non-escaping block.
    const build = spawnSync('swiftc', ['-Onone', '-o', join(dir, 'open'), join(dir, 'main.swift')], {
      encoding: 'utf8', timeout: 240_000, killSignal: 'SIGKILL',
    });
    assert.equal(build.status, 0, build.stderr);
    const run = spawnSync(join(dir, 'open'), { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /completed/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
