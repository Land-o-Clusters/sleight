#!/usr/bin/env node
// GLF2 read-only self-test: the helper's kernel process facts (DriverProcessFacts.swift)
// against the ps and lsof calls the parent used to make, for every running app
// and each ancestor in its chain. Prints mismatches and exits 1 when any exist.
// Usage: node scripts/glf2-process-facts-selftest.mjs [build-dir]
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.argv[2] ?? '/private/tmp/glf2/selftest';
mkdirSync(out, { recursive: true });
const binary = `${out}/process-facts`;
// swiftc allows top-level statements only in a file named main.swift.
copyFileSync(`${root}scripts/glf2-process-facts-main.swift`, `${out}/main.swift`);
execFileSync('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-O', '-module-cache-path', `${out}/modules`,
  `${root}plugins/sleight/lib/mac-driver/native/DriverProcessFacts.swift`, `${out}/main.swift`,
  '-o', binary], { stdio: ['ignore', 'inherit', 'inherit'] });

const run = (file, argv) => {
  try { return execFileSync(file, argv, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return undefined; }
};
// The exact former parent calls (mac-safety.mjs readParentPid, macOwnHostPid, systemExecutable).
const psPpid = pid => run('/bin/ps', ['-p', String(pid), '-o', 'ppid='])?.trim();
const psComm = pid => run('/bin/ps', ['-p', String(pid), '-o', 'comm='])?.trim();
const lsofPath = pid => /^n(.+)$/m.exec(run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'txt', '-Fn']) ?? '')?.[1];

const psUid = pid => run('/bin/ps', ['-p', String(pid), '-o', 'uid='])?.trim();

// Two children of this script whose argv[0] differs from the executable path:
// a spoofed name and a login-shell name. If ps printed the exec path, their
// command rows would mismatch; matching them proves ps reads argv[0].
const children = [spawn('/bin/sleep', ['30'], { argv0: '/private/tmp/glf2-spoofed-name', stdio: 'ignore' }),
  spawn('/bin/zsh', ['-f', '-c', 'sleep 30; :'], { argv0: '-zsh', stdio: 'ignore' })];
await new Promise(resolve => setTimeout(resolve, 300));
let apps;
try {
  apps = execFileSync(binary, children.map(child => String(child.pid)), { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
} catch (error) { for (const child of children) child.kill(); throw error; }
process.on('exit', () => { for (const child of children) child.kill(); }); // Alive through the ps and lsof comparison.
const mismatches = [];
let rows = 0, differing = 0;
const childRows = apps.filter(app => app.bundleId === 'child').map(app => app.chain?.[0] ?? null);
for (const app of apps) {
  if (!Array.isArray(app.chain)) {
    // ps reaching launchd means the old walk would have admitted this chain.
    if (psPpid(app.pid) !== undefined) mismatches.push({ pid: app.pid, app: app.bundleId, field: 'chain', kernel: null });
    continue;
  }
  const lsof = lsofPath(app.pid);
  if ((app.chain[0].path ?? undefined) !== lsof)
    mismatches.push({ pid: app.pid, app: app.bundleId, field: 'path', kernel: app.chain[0].path, lsof: lsof ?? null });
  for (const row of app.chain) {
    rows++;
    const ppid = psPpid(row.pid), comm = psComm(row.pid);
    if (String(row.ppid) !== ppid) mismatches.push({ pid: row.pid, app: app.bundleId, field: 'ppid', kernel: row.ppid, ps: ppid ?? null });
    if ((row.command ?? '').trim() !== (comm ?? '')) mismatches.push({ pid: row.pid, app: app.bundleId, field: 'command', kernel: row.command, ps: comm ?? null });
    if (String(row.uid) !== psUid(row.pid)) mismatches.push({ pid: row.pid, app: app.bundleId, field: 'uid', kernel: row.uid, ps: psUid(row.pid) ?? null });
    if (row.command !== row.path) differing++;
  }
}
const expected = ['/private/tmp/glf2-spoofed-name', '-zsh'];
childRows.forEach((row, at) => { if (row?.command !== expected[at] || row?.path !== ['/bin/sleep', '/bin/zsh'][at])
  mismatches.push({ child: expected[at], field: 'spoof', kernel: row }); });
console.log(JSON.stringify({ apps: apps.length - childRows.length, children: childRows.length, chainRows: rows,
  commandDiffersFromPath: differing, mismatches: mismatches.length }));
for (const row of childRows) console.log(JSON.stringify({ child: row }));
for (const mismatch of mismatches) console.log(JSON.stringify(mismatch));
process.exitCode = mismatches.length ? 1 : 0;
