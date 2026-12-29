import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The first Swift start on a new cloud Mac took over 60 s (2026-12-24), later ones 1 to 13 s. A test file that runs host.swift
// makes that first start here, so its own 60 s limits measure the host and not the machine.
export function warmSwiftHost() {
  if (process.platform !== 'darwin') return;
  const host = fileURLToPath(new URL('../../bench/live-jobs/host.swift', import.meta.url));
  const { error, status, stderr } = spawnSync('/usr/bin/swift', [host, '--selftest'], { encoding: 'utf8', timeout: 300000, killSignal: 'SIGKILL' });
  if (error || status !== 0) throw error ?? Error('host.swift --selftest failed: ' + stderr);
}
