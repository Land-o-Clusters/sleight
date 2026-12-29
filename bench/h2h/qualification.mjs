// Owner sitting only. No server starts here. A TCC preflight on the common
// executor cannot certify other signed apps, so require explicit testimony too.
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { release } from 'node:os';
import { terminalAncestor } from '../fowl/real-gate.mjs';
import { git, ROOT } from '../release-ab/v200/runner.mjs';
import { armPath, digest, pins } from './install.mjs';
import { executor } from './build.mjs';

export function setupChecks(name) {
  return ['accessibility', 'screen-recording', 'fixture-only', 'no-clipboard', 'no-prompts', 'clean-teardown',
    'safari-benchmark-no-autocomplete', 'native-firefox-safari-smokes',
    ...name === 'sleight' ? ['driver-warm'] : [],
    ...name === 'fmu' ? ['doctor-native', 'doctor-capture', 'preview-off'] : [],
    ...name === 'freefall' ? ['onboarding', 'autostart-off', 'loopback', 'observe-frame', 'unattended-close'] : []];
}
export const receipt = name => join(armPath(name), 'h2h-qualified.json');
export function identity(name) {
  const hash = file => digest(readFileSync(file));
  return { name, version: pins[name].version, os: release(), commit: git(ROOT, 'rev-parse', 'HEAD'),
    executor: hash(executor('claude-cu')),
    ...(name === 'fmu' && { helper: hash(executor(name)) }),
    ...(name === 'freefall' && { settings: hash(join(armPath(name), 'freefall-arm.json')) }),
    checks: setupChecks(name) };
}
export function verifySetup(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error('H2H_SETUP_STALE ' + expected.name);
}
export function requireSetup(name) {
  const file = receipt(name), info = lstatSync(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077 || !terminalAncestor())
    throw Error('H2H_SETUP_REQUIRED ' + name);
  verifySetup(JSON.parse(readFileSync(file)), identity(name));
}
